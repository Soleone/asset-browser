import { spawn } from 'node:child_process';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { packs } from './catalog.js';
import { editorLock } from './queue.js';
import { fabId, folderBytes, removeRetainedPack, retainedEntries } from './retained-packs.js';

const preferences = ['favorite', 'hidden', 'keep'];
const previewName = /^[\da-f]{64}\.(?:png|jpe?g|webp|glb|ogg)$/;

export function packPreferences(db) {
  return Object.fromEntries(db.prepare('SELECT * FROM pack_preferences').all().map(({ pack, ...row }) =>
    [pack, Object.fromEntries(preferences.map(key => [key, !!row[key]]))]));
}

export function setPackPreference(db, { pack, key, value }) {
  if (!preferences.includes(key) || typeof value !== 'boolean') throw new Error('Expected a pack preference and a boolean value');
  if (typeof pack !== 'string' || !db.prepare('SELECT 1 FROM assets WHERE pack = ? LIMIT 1').get(pack)) throw new Error('Unknown pack ID');
  db.prepare(`INSERT INTO pack_preferences(pack, ${key}) VALUES (?, ?) ON CONFLICT(pack) DO UPDATE SET ${key} = excluded.${key}`)
    .run(pack, Number(value));
  const row = db.prepare('SELECT * FROM pack_preferences WHERE pack = ?').get(pack);
  return { pack, preferences: Object.fromEntries(preferences.map(key => [key, !!row[key]])) };
}

async function fileInfo(path) {
  try { return await lstat(path); }
  catch { return null; }
}

// This is evidence of files in the configured cache, not proof Fab can stage offline.
async function cacheEntries(cacheRoot) {
  if (!cacheRoot) return null;
  let entries;
  try { entries = await readdir(cacheRoot, { withFileTypes: true }); }
  catch { return null; }
  const dirs = entries.filter(entry => entry.isDirectory() && fabId.test(entry.name));
  const entriesByPack = new Map();
  for (let start = 0; start < dirs.length; start += 32) {
    await Promise.all(dirs.slice(start, start + 32).map(async entry => {
      const path = join(cacheRoot, entry.name);
      try {
        const files = await readdir(path, { withFileTypes: true });
        const archives = files.filter(file => file.isFile() && /\.zip$/i.test(file.name));
        const info = await Promise.all(archives.map(file => fileInfo(join(path, file.name))));
        entriesByPack.set(entry.name, info.some(file => file?.isFile() && file.size > 0) ? path : null);
      } catch { entriesByPack.set(entry.name, null); }
    }));
  }
  return entriesByPack;
}

export async function downloadedPackIds(db, cacheRoot, scratchRoot) {
  const [cache, retained] = await Promise.all([cacheEntries(cacheRoot), retainedEntries(db, scratchRoot)]);
  const cached = [...(cache ?? [])].filter(([, path]) => path).map(([id]) => id);
  return [...new Set([...cached, ...retained.keys()])];
}

export async function removeKeptCopy(db, { pack }, scratchRoot) {
  if (!scratchRoot) throw new Error('Configure a scratch directory to remove a kept copy');
  if (typeof pack !== 'string' || !fabId.test(pack) || !db.prepare('SELECT 1 FROM assets WHERE pack = ? LIMIT 1').get(pack)) throw new Error('Expected a cataloged Fab pack ID');
  const lock = editorLock(db.location());
  try {
    const freedBytes = await removeRetainedPack(db, scratchRoot, pack);
    const pinned = !!db.prepare('SELECT keep FROM pack_preferences WHERE pack = ?').get(pack)?.keep;
    return { pack, freedBytes, pinned };
  } finally { lock.close(); }
}

// A single referenced file may belong to several packs. Count it once in the list total,
// but include it in each pack's own footprint. Unreferenced files are not assigned to packs.
async function extractedSizes(db, previewDir, ids, signal) {
  signal?.throwIfAborted();
  const rows = db.prepare(`WITH wanted AS (SELECT value FROM json_each(?))
    SELECT pack, j.value AS file FROM assets JOIN wanted ON pack = wanted.value, json_each(previews) j
    UNION
    SELECT pack, json_extract(j.value, '$.file') AS file FROM assets JOIN wanted ON pack = wanted.value, json_each(media) j`)
    .all(JSON.stringify(ids));
  const byFile = new Map();
  const byPack = new Map(ids.map(id => [id, { bytes: 0, missingFiles: 0 }]));
  for (const { pack, file } of rows) {
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(pack);
  }
  let bytes = 0;
  const files = [...byFile];
  for (let start = 0; start < files.length; start += 128) {
    signal?.throwIfAborted();
    await Promise.all(files.slice(start, start + 128).map(async ([file, owners]) => {
      const info = typeof file === 'string' && previewName.test(file) && await fileInfo(join(previewDir, file));
      if (info && info.isFile()) {
        bytes += info.size;
        for (const pack of owners) byPack.get(pack).bytes += info.size;
      } else {
        for (const pack of owners) byPack.get(pack).missingFiles++;
      }
    }));
  }
  return { bytes, byPack };
}

export async function packInventory(db, previewDir, cacheRoot, { scope = 'all', pack, q = '', signal, scratchRoot } = {}) {
  const [cache, retained] = await Promise.all([cacheEntries(cacheRoot), retainedEntries(db, scratchRoot)]);
  const available = [...(cache ?? [])].filter(([, path]) => path).map(([id]) => id).concat([...retained.keys()]);
  const found = packs(db, scope, available).filter(item => (!pack || item.pack === pack)
    && item.title.toLowerCase().includes(q.trim().toLowerCase()));
  const prefs = packPreferences(db);
  const downloadable = scratchRoot && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fab_queue'").get()
    ? new Set(db.prepare("SELECT id FROM fab_queue WHERE engine <> '' AND url <> ''").all().map(row => row.id)) : null;
  const extracted = await extractedSizes(db, previewDir, found.map(item => item.pack), signal);
  const rows = await Promise.all(found.map(async item => {
    const path = cache?.get(item.pack);
    let bytes = null;
    if (path) {
      try { bytes = await folderBytes(path); } catch { /* An incomplete scan isn't a zero-byte download. */ }
    }
    const status = path ? 'cached' : !cache || !fabId.test(item.pack) || cache.has(item.pack) ? 'unknown' : 'not-in-cache';
    const kept = retained.get(item.pack);
    let retainedBytes = scratchRoot ? 0 : null;
    if (kept) {
      try { retainedBytes = await folderBytes(join(kept, 'Content')); } catch { retainedBytes = null; }
    }
    return { ...item, canDownload: downloadable?.has(item.pack) ?? false, preferences: prefs[item.pack] ?? { favorite: false, hidden: false, keep: false },
      download: { status, path: path ?? null, bytes: status === 'not-in-cache' ? 0 : bytes },
      retained: { path: kept ?? null, bytes: retainedBytes },
      extracted: { path: previewDir, ...extracted.byPack.get(item.pack) } };
  }));
  return { packs: rows, canOpenFolders: process.platform === 'win32', totals: {
    packs: rows.length,
    downloadBytes: rows.reduce((sum, row) => sum + (row.download.bytes ?? 0), 0),
    downloadMeasured: rows.filter(row => row.download.bytes !== null).length,
    retainedBytes: rows.reduce((sum, row) => sum + (row.retained.bytes ?? 0), 0),
    retainedMeasured: rows.filter(row => row.retained.bytes !== null).length,
    extractedBytes: extracted.bytes,
    extractedMeasured: rows.filter(row => row.extracted.missingFiles === 0).length,
  } };
}

export async function openPackFolder(db, previewDir, cacheRoot, { pack, kind }, scratchRoot) {
  if (process.platform !== 'win32') throw new Error('Opening folders is only supported by the Windows server');
  if (typeof pack !== 'string' || !db.prepare('SELECT 1 FROM assets WHERE pack = ? LIMIT 1').get(pack)) throw new Error('Unknown pack ID');
  const path = kind === 'extracted' ? previewDir : kind === 'download' ? (await cacheEntries(cacheRoot))?.get(pack)
    : kind === 'retained' ? (await retainedEntries(db, scratchRoot)).get(pack) : null;
  if (!path || !(await fileInfo(path))?.isDirectory()) throw new Error('Pack folder is unavailable');
  return new Promise((resolve, reject) => {
    const explorer = spawn('explorer.exe', [path], { detached: true, stdio: 'ignore' });
    explorer.once('error', reject);
    explorer.once('spawn', () => { explorer.unref(); resolve({ opened: true }); });
  });
}
