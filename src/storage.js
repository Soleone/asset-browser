import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync } from 'node:fs';
import { readdir, statfs } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { projects } from './fetch.js';
import { isUncompressedMaster, recompressMasters } from './mesh-master.js';
import { migratePngPreviews } from './preview-migrate.js';
import { nativePath } from './windows.js';

const ACTIVE_AUDIO_REPOS = new Set([
  'models--nvidia--audio-flamingo-next-captioner-hf',
  'models--laion--clap2-large-audioxl-s1B',
]);
const KNOWN_UNUSED_HF_REPOS = new Set(['models--tencent--Hunyuan3D-2.1']);
const UUID = /^[a-f0-9-]{36}$/;

async function dirSize(root, { followSymlinks = false, signal } = {}) {
  if (!root || !existsSync(root)) return { files: 0, bytes: 0 };
  let files = 0;
  let bytes = 0;
  const queue = [root];
  const seen = new Set();
  while (queue.length) {
    signal?.throwIfAborted();
    const batch = queue.splice(0, 16);
    await Promise.all(batch.map(async dir => {
      let real;
      try { real = realpathSync(dir); } catch { return; }
      if (seen.has(real)) return;
      seen.add(real);
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); }
      catch { return; }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          if (!followSymlinks) continue;
          try {
            const st = statSync(full);
            if (st.isDirectory()) queue.push(full);
            else if (st.isFile()) { files++; bytes += st.size; }
          } catch { /* broken symlink */ }
        } else if (entry.isDirectory()) {
          queue.push(full);
        } else if (entry.isFile()) {
          try {
            files++;
            bytes += lstatSync(full).size;
          } catch { /* vanished during scan */ }
        }
      }
    }));
  }
  return { files, bytes };
}

function fileSize(file) {
  return lstatSync(file, { throwIfNoEntry: false })?.size ?? 0;
}

function existingPath(path) {
  let current = resolve(path);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

async function driveSpace(paths) {
  const seen = new Set();
  const drives = [];
  for (const raw of paths) {
    if (!raw) continue;
    const target = existingPath(raw);
    let dev;
    try { dev = statSync(target).dev; } catch { continue; }
    if (seen.has(dev)) continue;
    seen.add(dev);
    try {
      const { bavail, blocks, bsize } = await statfs(target);
      const label = process.platform === 'win32'
        ? target.slice(0, 3)
        : target.match(/^\/mnt\/[a-z]/i)?.[0] ?? '/';
      drives.push({ path: label, freeBytes: bavail * bsize, totalBytes: blocks * bsize });
    } catch { /* ignore unsupported mount */ }
  }
  return drives;
}

/** Collects every filename referenced by assets.previews and assets.media in catalog.sqlite. */
export function referencedPreviewFiles(db) {
  const referenced = new Set();
  for (const row of db.prepare('SELECT previews, media FROM assets').all()) {
    for (const name of JSON.parse(row.previews || '[]')) {
      if (typeof name === 'string' && name) referenced.add(name);
    }
    for (const entry of JSON.parse(row.media || '[]')) {
      if (typeof entry?.file === 'string' && entry.file) referenced.add(entry.file);
    }
  }
  return referenced;
}

/** Scans catalog.sqlite.previews for unreferenced orphan files older than graceMs. */
export async function findPreviewOrphans(db, previewDir, { graceMs = 3_600_000, signal } = {}) {
  const result = { count: 0, bytes: 0, skippedRecent: 0, files: [], totalFiles: 0, totalBytes: 0, pngCount: 0, pngBytes: 0 };
  if (!previewDir || !lstatSync(previewDir, { throwIfNoEntry: false })?.isDirectory()) return result;
  const referenced = referencedPreviewFiles(db);
  const cutoff = Date.now() - graceMs;
  const entries = await readdir(previewDir, { withFileTypes: true });
  for (const entry of entries) {
    signal?.throwIfAborted();
    if (!entry.isFile()) continue;
    const full = join(previewDir, entry.name);
    let st;
    try { st = lstatSync(full); } catch { continue; }
    result.totalFiles++;
    result.totalBytes += st.size;
    if (referenced.has(entry.name)) {
      if (entry.name.endsWith('.png')) {
        result.pngCount++;
        result.pngBytes += st.size;
      }
      continue;
    }
    if (st.mtimeMs >= cutoff) {
      result.skippedRecent++;
      continue;
    }
    result.count++;
    result.bytes += st.size;
    result.files.push(entry.name);
  }
  return result;
}

/** Removes verified orphan files in catalog.sqlite.previews (dry-run by default). */
export async function cleanPreviewOrphans(db, previewDir, { dryRun = true, graceMs = 3_600_000, signal } = {}) {
  const found = await findPreviewOrphans(db, previewDir, { graceMs, signal });
  if (dryRun) {
    return { dryRun: true, count: found.count, freedBytes: found.bytes, skippedRecent: found.skippedRecent };
  }
  let removed = 0;
  let freedBytes = 0;
  for (const name of found.files) {
    signal?.throwIfAborted();
    const file = join(previewDir, name);
    try {
      const size = lstatSync(file).size;
      rmSync(file, { force: true });
      removed++;
      freedBytes += size;
    } catch { /* vanished */ }
  }
  return { dryRun: false, count: removed, freedBytes, skippedRecent: found.skippedRecent };
}

function queueRows(db) {
  const hasQueue = db?.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fab_queue'").get();
  if (!hasQueue) return [];
  return db.prepare('SELECT id, state, workspace FROM fab_queue').all();
}

/** Identifies active vs leaked workspaces in scratch / Unreal work. */
export async function findLeakedScratch(db, scratchRoot, { fetchMaxAgeMs = 24 * 3600_000, inventoryMaxAgeMs = 3600_000, includeCrashed = true, signal } = {}) {
  const result = { activeBytes: 0, leakCount: 0, leakBytes: 0, leaks: [], metahumanDdcBytes: 0, fetchCacheBytes: 0, totalBytes: 0 };
  if (!scratchRoot || !lstatSync(scratchRoot, { throwIfNoEntry: false })?.isDirectory()) return result;

  const byPath = new Map();
  const activePackIds = new Set();
  for (const row of queueRows(db)) {
    if (row.workspace) byPath.set(resolve(nativePath(row.workspace)), row);
    if (row.state === 'staging' || row.state === 'indexed') activePackIds.add(row.id);
  }

  const now = Date.now();
  for (const entry of await readdir(scratchRoot, { withFileTypes: true })) {
    signal?.throwIfAborted();
    if (!entry.isDirectory()) continue;
    const dir = resolve(scratchRoot, entry.name);
    const { bytes } = await dirSize(dir, { signal });
    result.totalBytes += bytes;

    if (entry.name === 'fetch-cache') {
      result.fetchCacheBytes += bytes;
      result.activeBytes += bytes;
      continue;
    }
    if (entry.name === 'metahuman-preview') {
      const ddc = await dirSize(join(dir, 'ddc'), { signal });
      result.metahumanDdcBytes += ddc.bytes;
      result.activeBytes += Math.max(0, bytes - ddc.bytes);
      continue;
    }

    const row = byPath.get(dir);
    if (entry.name.startsWith('pack-')) {
      const packId = row?.id ?? entry.name.slice(5);
      if (activePackIds.has(packId) || (row && ['staging', 'indexed'].includes(row.state))) {
        result.activeBytes += bytes;
        continue;
      }
      if (row?.state === 'crashed' && !includeCrashed) {
        result.activeBytes += bytes;
        continue;
      }
      result.leaks.push({ name: entry.name, path: dir, kind: row ? `pack-${row.state}` : 'pack-orphan', bytes, packId: row?.id ?? null });
      result.leakCount++;
      result.leakBytes += bytes;
      continue;
    }
    if (entry.name.startsWith('fetch-')) {
      const mtimeMs = lstatSync(dir).mtimeMs;
      if (now - mtimeMs >= fetchMaxAgeMs) {
        result.leaks.push({ name: entry.name, path: dir, kind: 'failed-fetch', bytes, packId: null });
        result.leakCount++;
        result.leakBytes += bytes;
      } else {
        result.activeBytes += bytes;
      }
      continue;
    }
    if (entry.name.startsWith('inventory-')) {
      const mtimeMs = lstatSync(dir).mtimeMs;
      if (now - mtimeMs >= inventoryMaxAgeMs) {
        result.leaks.push({ name: entry.name, path: dir, kind: 'inventory-leak', bytes, packId: null });
        result.leakCount++;
        result.leakBytes += bytes;
      } else {
        result.activeBytes += bytes;
      }
      continue;
    }
    result.activeBytes += bytes;
  }
  return result;
}

/** Removes verified leaked scratch workspaces (never touches active staging/indexed packs or fetch-cache). */
export async function cleanLeakedScratch(db, scratchRoot, { dryRun = true, includeCrashed = true, fetchMaxAgeMs = 24 * 3600_000, inventoryMaxAgeMs = 3600_000, signal } = {}) {
  const found = await findLeakedScratch(db, scratchRoot, { fetchMaxAgeMs, inventoryMaxAgeMs, includeCrashed, signal });
  if (dryRun) {
    return { dryRun: true, count: found.leakCount, freedBytes: found.leakBytes, leaks: found.leaks };
  }
  const clearWorkspace = db?.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fab_queue'").get()
    ? db.prepare('UPDATE fab_queue SET workspace = NULL WHERE id = ?')
    : null;
  let removed = 0;
  let freedBytes = 0;
  for (const leak of found.leaks) {
    signal?.throwIfAborted();
    rmSync(leak.path, { recursive: true, force: true });
    if (leak.packId && clearWorkspace) clearWorkspace.run(leak.packId);
    removed++;
    freedBytes += leak.bytes;
  }
  return { dryRun: false, count: removed, freedBytes, leaks: found.leaks };
}

/** Inspects audioModels/hf/hub for verified unused or duplicated HuggingFace repos. */
export async function inspectAudioModels(audioModelsRoot, meshModelsRoot, { signal } = {}) {
  const result = { bytes: 0, unusedRepos: [], unusedBytes: 0 };
  if (!audioModelsRoot || !lstatSync(audioModelsRoot, { throwIfNoEntry: false })?.isDirectory()) return result;
  result.bytes = (await dirSize(audioModelsRoot, { signal })).bytes;

  // Find repos already present inside meshModels/<model>/hf/hub (or downloads/<model>/hf/hub).
  const meshRepos = new Set();
  if (meshModelsRoot && existsSync(meshModelsRoot)) {
    const roots = [meshModelsRoot];
    const dl = join(meshModelsRoot, 'downloads');
    if (existsSync(dl)) roots.push(realpathSync(dl));
    for (const root of roots) {
      for (const folder of ['image', 'trellis2', 'pixal3d', 'kimodo', 'stable-audio']) {
        const hub = join(root, folder, 'hf', 'hub');
        if (!existsSync(hub)) continue;
        for (const entry of readdirSync(hub, { withFileTypes: true })) {
          if (entry.isDirectory() && entry.name.startsWith('models--')) meshRepos.add(entry.name);
        }
      }
    }
  }

  const audioHub = join(audioModelsRoot, 'hf', 'hub');
  if (lstatSync(audioHub, { throwIfNoEntry: false })?.isDirectory()) {
    for (const entry of await readdir(audioHub, { withFileTypes: true })) {
      signal?.throwIfAborted();
      if (!entry.isDirectory() || !entry.name.startsWith('models--')) continue;
      if (ACTIVE_AUDIO_REPOS.has(entry.name)) continue;
      const isUnused = KNOWN_UNUSED_HF_REPOS.has(entry.name);
      const isDuplicate = meshRepos.has(entry.name);
      if (!isUnused && !isDuplicate) continue;
      const path = join(audioHub, entry.name);
      const { bytes } = await dirSize(path, { signal });
      result.unusedRepos.push({ name: entry.name, path, reason: isUnused ? 'unused' : 'duplicate-in-models', bytes });
      result.unusedBytes += bytes;
    }
  }
  return result;
}

/** Removes verified unused/duplicate HF repos in audioModels/hf/hub (dry-run by default). */
export async function cleanUnusedAudioHf(audioModelsRoot, meshModelsRoot, { dryRun = true, signal } = {}) {
  const info = await inspectAudioModels(audioModelsRoot, meshModelsRoot, { signal });
  if (dryRun) return { dryRun: true, count: info.unusedRepos.length, freedBytes: info.unusedBytes, repos: info.unusedRepos };
  let removed = 0;
  let freedBytes = 0;
  for (const repo of info.unusedRepos) {
    signal?.throwIfAborted();
    rmSync(repo.path, { recursive: true, force: true });
    removed++;
    freedBytes += repo.bytes;
  }
  return { dryRun: false, count: removed, freedBytes, repos: info.unusedRepos };
}

/** Inspects project Saved/SupplydropRemoved undo backup directories. */
async function inspectProjectUndo(db, { signal } = {}) {
  const items = [];
  let bytes = 0;
  for (const project of projects(db)) {
    const undoDir = join(dirname(nativePath(project.file)), 'Saved', 'SupplydropRemoved');
    if (!lstatSync(undoDir, { throwIfNoEntry: false })?.isDirectory()) continue;
    const size = await dirSize(undoDir, { signal });
    if (!size.bytes) continue;
    items.push({ project: project.name, path: undoDir, bytes: size.bytes, files: size.files });
    bytes += size.bytes;
  }
  return { bytes, projects: items };
}

function catalogFreelistBytes(db) {
  const pageSize = Object.values(db.prepare('PRAGMA page_size').get() ?? {})[0] ?? 0;
  const freelist = Object.values(db.prepare('PRAGMA freelist_count').get() ?? {})[0] ?? 0;
  return pageSize * freelist;
}

/** Compacts catalog.sqlite WAL and freelist pages (dry-run by default). */
export function compactCatalogDb(db, dbPath, { dryRun = true } = {}) {
  const before = fileSize(dbPath) + fileSize(`${dbPath}-wal`);
  const freelistBytes = catalogFreelistBytes(db);
  if (dryRun) return { dryRun: true, bytesBefore: before, reclaimableBytes: freelistBytes };
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  if (freelistBytes > 0) db.exec('VACUUM');
  const after = fileSize(dbPath) + fileSize(`${dbPath}-wal`);
  return { dryRun: false, bytesBefore: before, bytesAfter: after, freedBytes: Math.max(0, before - after) };
}

async function inspectDrafts(draftRoot, { signal } = {}) {
  const result = { bytes: 0, totalCount: 0, savedCount: 0, savedBytes: 0, inProgressCount: 0 };
  if (!draftRoot || !lstatSync(draftRoot, { throwIfNoEntry: false })?.isDirectory()) return result;
  for (const entry of await readdir(draftRoot, { withFileTypes: true })) {
    signal?.throwIfAborted();
    if (!entry.isDirectory()) continue;
    const dir = join(draftRoot, entry.name);
    const { bytes } = await dirSize(dir, { signal });
    result.bytes += bytes;
    const metaFile = join(dir, 'draft.json');
    if (!existsSync(metaFile)) continue;
    result.totalCount++;
    try {
      const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
      const saved = Boolean(meta.saved) || Object.values(meta.takes ?? {}).flat().some(t => t?.saved);
      if (saved) {
        result.savedCount++;
        result.savedBytes += bytes;
      } else {
        result.inProgressCount++;
      }
    } catch {
      result.inProgressCount++;
    }
  }
  return result;
}

async function inspectMasters(masterRoot, { signal } = {}) {
  const result = { bytes: 0, count: 0, uncompressedCount: 0, uncompressedBytes: 0, estimatedSavingsBytes: 0 };
  if (!masterRoot || !lstatSync(masterRoot, { throwIfNoEntry: false })?.isDirectory()) return result;
  for (const entry of await readdir(masterRoot, { withFileTypes: true })) {
    signal?.throwIfAborted();
    if (!entry.isDirectory() || !UUID.test(entry.name)) continue;
    const dir = join(masterRoot, entry.name);
    const { bytes } = await dirSize(dir, { signal });
    result.bytes += bytes;
    result.count++;
    const inputs = join(dir, 'inputs');
    if (lstatSync(inputs, { throwIfNoEntry: false })?.isFile() && isUncompressedMaster(inputs)) {
      const inputSize = lstatSync(inputs).size;
      result.uncompressedCount++;
      result.uncompressedBytes += inputSize;
      result.estimatedSavingsBytes += Math.round(inputSize * 0.4);
    }
  }
  return result;
}

/** Returns a full 4-tier storage summary across all Supplydrop data buckets. */
export async function storageSummary(db, catalog, config = {}, { signal } = {}) {
  const dbPath = resolve(nativePath(catalog));
  const dataDir = dirname(dbPath);
  const previewDir = `${dbPath}.previews`;
  const generatedRoot = resolve(nativePath(config.generatedSounds ?? join(dataDir, 'generated')));
  const masterRoot = `${generatedRoot}.masters`;
  const draftRoot = `${generatedRoot}.drafts`;
  const motionRoot = `${generatedRoot}.motions`;
  const briefRoot = `${generatedRoot}.briefs`;
  const scratchRoot = config.scratch ? resolve(nativePath(config.scratch)) : null;
  const cacheRoot = config.cache ? resolve(nativePath(config.cache)) : null;
  const meshModelsRoot = config.meshModels ? resolve(nativePath(config.meshModels)) : null;
  const audioModelsRoot = config.audioModels ? resolve(nativePath(config.audioModels)) : null;

  const [
    generatedSize,
    motionsSize,
    briefsSize,
    librariesSize,
    agentSize,
    projectsSize,
    masters,
    drafts,
    previews,
    fabPacks,
    meshModelsSize,
    uvCacheSize,
    audioModels,
    scratch,
    projectUndo,
    drives,
  ] = await Promise.all([
    dirSize(generatedRoot, { signal }),
    dirSize(motionRoot, { signal }),
    dirSize(briefRoot, { signal }),
    dirSize(join(dataDir, 'libraries'), { signal }),
    dirSize(join(dataDir, 'agent'), { signal }),
    dirSize(`${dbPath}.projects`, { signal }),
    inspectMasters(masterRoot, { signal }),
    inspectDrafts(draftRoot, { signal }),
    findPreviewOrphans(db, previewDir, { signal }),
    dirSize(cacheRoot, { signal }),
    dirSize(meshModelsRoot, { followSymlinks: true, signal }),
    meshModelsRoot ? dirSize(join(meshModelsRoot, 'uv-cache'), { signal }) : { files: 0, bytes: 0 },
    inspectAudioModels(audioModelsRoot, meshModelsRoot, { signal }),
    findLeakedScratch(db, scratchRoot, { signal }),
    inspectProjectUndo(db, { signal }),
    driveSpace([dbPath, scratchRoot, cacheRoot, meshModelsRoot, audioModelsRoot]),
  ]);

  const dbBytes = fileSize(dbPath) + fileSize(`${dbPath}-wal`) + fileSize(`${dbPath}-shm`);
  const dbFreelistBytes = catalogFreelistBytes(db);
  const otherLibraryBytes = motionsSize.bytes + briefsSize.bytes + librariesSize.bytes + agentSize.bytes + projectsSize.bytes;
  const estimatedPngSavingsBytes = Math.round(previews.pngBytes * 0.85);

  const libraryBytes = dbBytes + generatedSize.bytes + masters.bytes + drafts.bytes + otherLibraryBytes;
  const cacheBytes = previews.totalBytes + fabPacks.bytes;
  const modelBytes = meshModelsSize.bytes + audioModels.bytes;
  const tempBytes = scratch.totalBytes + projectUndo.bytes;

  const safeReclaimableBytes = scratch.leakBytes + previews.bytes + scratch.metahumanDdcBytes + uvCacheSize.bytes + audioModels.unusedBytes;
  const optimizableBytes = masters.estimatedSavingsBytes + estimatedPngSavingsBytes + dbFreelistBytes;

  return {
    scannedAt: new Date().toISOString(),
    drives,
    totalBytes: libraryBytes + cacheBytes + modelBytes + tempBytes,
    safeReclaimableBytes,
    optimizableBytes,
    tiers: {
      library: {
        bytes: libraryBytes,
        catalog: { path: dbPath, bytes: dbBytes, freelistBytes: dbFreelistBytes },
        generated: { path: generatedRoot, bytes: generatedSize.bytes, files: generatedSize.files },
        masters: { path: masterRoot, ...masters },
        drafts: { path: draftRoot, ...drafts },
        other: { bytes: otherLibraryBytes },
      },
      caches: {
        bytes: cacheBytes,
        previews: {
          path: previewDir,
          bytes: previews.totalBytes,
          files: previews.totalFiles,
          pngCount: previews.pngCount,
          pngBytes: previews.pngBytes,
          estimatedPngSavingsBytes,
          orphanCount: previews.count,
          orphanBytes: previews.bytes,
        },
        fabPacks: { path: cacheRoot, bytes: fabPacks.bytes, files: fabPacks.files },
      },
      models: {
        bytes: modelBytes,
        meshModels: { path: meshModelsRoot, bytes: meshModelsSize.bytes, uvCacheBytes: uvCacheSize.bytes },
        audioModels: { path: audioModelsRoot, bytes: audioModels.bytes, unusedHfCount: audioModels.unusedRepos.length, unusedHfBytes: audioModels.unusedBytes },
      },
      temp: {
        bytes: tempBytes,
        scratch: { path: scratchRoot, bytes: scratch.totalBytes, activeBytes: scratch.activeBytes, leakCount: scratch.leakCount, leakBytes: scratch.leakBytes },
        metahumanDdc: { path: scratchRoot ? join(scratchRoot, 'metahuman-preview', 'ddc') : null, bytes: scratch.metahumanDdcBytes },
        projectUndo,
      },
    },
  };
}

function copyAndVerifyDir(source, dest) {
  const walk = (dir, prefix = '') => {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      const rel = prefix ? join(prefix, entry.name) : entry.name;
      if (entry.isDirectory()) out.push(...walk(full, rel));
      else if (entry.isFile()) out.push({ full, rel, size: lstatSync(full).size, mtimeMs: lstatSync(full).mtimeMs });
    }
    return out;
  };
  const files = walk(source);
  mkdirSync(dest, { recursive: true });
  let totalBytes = 0;
  for (const file of files) {
    const target = join(dest, file.rel);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file.full, target);
    const mtime = new Date(file.mtimeMs);
    utimesSync(target, mtime, mtime);
    totalBytes += file.size;
  }
  const copied = walk(dest);
  const copiedBytes = copied.reduce((sum, f) => sum + f.size, 0);
  if (copied.length !== files.length || copiedBytes !== totalBytes) {
    throw new Error(`Archive verification failed for ${source}`);
  }
  return { files: files.length, bytes: totalBytes };
}

/** Moves saved drafts or old masters to an archive directory with full copy+size verification before freeing live space. */
export async function archiveGenerated(catalog, config = {}, { target, archiveDir, olderThanDays = 0, dryRun = true, signal } = {}) {
  if (!['saved-drafts', 'old-masters'].includes(target)) throw new Error('Choose saved-drafts or old-masters');
  if (typeof archiveDir !== 'string' || !archiveDir.trim()) throw new Error('Choose an archive folder');
  const dbPath = resolve(nativePath(catalog));
  const dataDir = dirname(dbPath);
  const destRoot = resolve(nativePath(archiveDir.trim()));
  const rel = relative(dataDir, destRoot);
  if (rel === '' || (!rel.startsWith('..') && !rel.startsWith('/') && !/^[A-Za-z]:/.test(rel))) {
    throw new Error('Choose an archive folder outside the Supplydrop data folder');
  }
  const generatedRoot = resolve(nativePath(config.generatedSounds ?? join(dataDir, 'generated')));
  const sourceRoot = target === 'saved-drafts' ? `${generatedRoot}.drafts` : `${generatedRoot}.masters`;
  const sub = target === 'saved-drafts' ? 'drafts' : 'masters';
  const cutoff = Date.now() - olderThanDays * 86_400_000;
  const candidates = [];

  if (lstatSync(sourceRoot, { throwIfNoEntry: false })?.isDirectory()) {
    for (const entry of await readdir(sourceRoot, { withFileTypes: true })) {
      signal?.throwIfAborted();
      if (!entry.isDirectory()) continue;
      const dir = join(sourceRoot, entry.name);
      if (lstatSync(dir).mtimeMs > cutoff) continue;
      if (target === 'saved-drafts') {
        const metaFile = join(dir, 'draft.json');
        if (!existsSync(metaFile)) continue;
        try {
          const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
          const saved = Boolean(meta.saved) || Object.values(meta.takes ?? {}).flat().some(t => t?.saved);
          if (!saved) continue;
        } catch { continue; }
      } else if (!UUID.test(entry.name)) {
        continue;
      }
      const { bytes } = await dirSize(dir, { signal });
      candidates.push({ id: entry.name, source: dir, dest: join(destRoot, sub, entry.name), bytes });
    }
  }

  const totalBytes = candidates.reduce((sum, c) => sum + c.bytes, 0);
  if (dryRun) return { dryRun: true, target, archiveDir: destRoot, count: candidates.length, bytes: totalBytes };

  let archived = 0;
  let freedBytes = 0;
  for (const item of candidates) {
    signal?.throwIfAborted();
    copyAndVerifyDir(item.source, item.dest);
    rmSync(item.source, { recursive: true, force: true });
    archived++;
    freedBytes += item.bytes;
  }
  return { dryRun: false, target, archiveDir: destRoot, count: archived, freedBytes };
}

/** Runs a named safe cleanup action (never deletes irreplaceable library data). */
export async function cleanStorage(db, catalog, config = {}, { target, dryRun = true, signal } = {}) {
  const dbPath = resolve(nativePath(catalog));
  const previewDir = `${dbPath}.previews`;
  const scratchRoot = config.scratch ? resolve(nativePath(config.scratch)) : null;
  const meshModelsRoot = config.meshModels ? resolve(nativePath(config.meshModels)) : null;
  const audioModelsRoot = config.audioModels ? resolve(nativePath(config.audioModels)) : null;

  if (target === 'scratch') return cleanLeakedScratch(db, scratchRoot, { dryRun, signal });
  if (target === 'orphans') return cleanPreviewOrphans(db, previewDir, { dryRun, signal });
  if (target === 'ddc') {
    const ddc = scratchRoot && join(scratchRoot, 'metahuman-preview', 'ddc');
    const size = await dirSize(ddc, { signal });
    if (!dryRun && ddc && existsSync(ddc)) rmSync(ddc, { recursive: true, force: true });
    return { dryRun, count: size.bytes ? 1 : 0, freedBytes: size.bytes };
  }
  if (target === 'uv-cache') {
    const uvCache = meshModelsRoot && join(meshModelsRoot, 'uv-cache');
    const size = await dirSize(uvCache, { signal });
    if (!dryRun && uvCache && existsSync(uvCache)) rmSync(uvCache, { recursive: true, force: true });
    return { dryRun, count: size.bytes ? 1 : 0, freedBytes: size.bytes };
  }
  if (target === 'unused-hf') return cleanUnusedAudioHf(audioModelsRoot, meshModelsRoot, { dryRun, signal });
  if (target === 'project-undo') {
    const undo = await inspectProjectUndo(db, { signal });
    if (!dryRun) {
      for (const item of undo.projects) rmSync(item.path, { recursive: true, force: true });
    }
    return { dryRun, count: undo.projects.length, freedBytes: undo.bytes };
  }
  if (target === 'all') {
    const scratch = await cleanStorage(db, catalog, config, { target: 'scratch', dryRun, signal });
    const orphans = await cleanStorage(db, catalog, config, { target: 'orphans', dryRun, signal });
    const ddc = await cleanStorage(db, catalog, config, { target: 'ddc', dryRun, signal });
    const uvCache = await cleanStorage(db, catalog, config, { target: 'uv-cache', dryRun, signal });
    const unusedHf = await cleanStorage(db, catalog, config, { target: 'unused-hf', dryRun, signal });
    return {
      dryRun,
      freedBytes: scratch.freedBytes + orphans.freedBytes + ddc.freedBytes + uvCache.freedBytes + unusedHf.freedBytes,
      scratch,
      orphans,
      ddc,
      uvCache,
      unusedHf,
    };
  }
  throw new Error('Choose what to clean: scratch, orphans, ddc, uv-cache, unused-hf, project-undo or all');
}

/** Runs a named optimization / compaction action (masters deflate, PNG->WebP previews, SQLite VACUUM). */
export async function compactStorage(db, catalog, config = {}, { target, dryRun = true, python, signal } = {}) {
  const dbPath = resolve(nativePath(catalog));
  const dataDir = dirname(dbPath);
  const previewDir = `${dbPath}.previews`;
  const generatedRoot = resolve(nativePath(config.generatedSounds ?? join(dataDir, 'generated')));
  const masterRoot = `${generatedRoot}.masters`;

  if (target === 'masters') return recompressMasters(db, masterRoot, { dryRun, python, signal });
  if (target === 'previews') return migratePngPreviews(db, previewDir, { dryRun, signal });
  if (target === 'db') return compactCatalogDb(db, dbPath, { dryRun });
  if (target === 'all') {
    const masters = await recompressMasters(db, masterRoot, { dryRun, python, signal });
    const previews = await migratePngPreviews(db, previewDir, { dryRun, signal });
    const dbRes = compactCatalogDb(db, dbPath, { dryRun });
    return {
      dryRun,
      savedBytes: masters.savedBytes + previews.savedBytes + (dryRun ? dbRes.reclaimableBytes : dbRes.freedBytes),
      masters,
      previews,
      db: dbRes,
    };
  }
  throw new Error('Choose what to compact: masters, previews, db or all');
}
