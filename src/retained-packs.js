import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { lstat, readdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const fabId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const idleLimit = 24 * 60 * 60_000;
const markerName = 'supplydrop-retained.json';
const keptPath = (scratch, pack) => scratch && fabId.test(pack) ? join(scratch, 'fetch-cache', pack) : null;

async function statOrNull(path) {
  try { return await lstat(path); }
  catch { return null; }
}

async function cachePacksAsync(scratch) {
  if (!scratch) return [];
  const parent = join(scratch, 'fetch-cache');
  if (!(await statOrNull(parent))?.isDirectory()) return [];
  return (await readdir(parent, { withFileTypes: true })).filter(entry => entry.isDirectory() && fabId.test(entry.name)).map(entry => entry.name);
}

export function packRevision(db, pack) {
  const revision = db.prepare('SELECT revision FROM pack_revisions WHERE pack = ?').get(pack)?.revision;
  const queued = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fab_queue'").get();
  const engine = queued ? db.prepare('SELECT engine FROM fab_queue WHERE id = ?').get(pack)?.engine : undefined;
  return `${revision ?? ''}:${engine ?? ''}`;
}

function ownedEntry(db, scratch, pack) {
  const path = keptPath(scratch, pack);
  if (!path || !lstatSync(dirname(path), { throwIfNoEntry: false })?.isDirectory() || !lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return null;
  try {
    const file = join(path, markerName);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info?.isFile()) return null;
    const marker = JSON.parse(readFileSync(file, 'utf8'));
    if (marker?.catalog === db.location() && marker.pack === pack) return { path, revision: marker.revision, lastUsed: info.mtimeMs };
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return null;
}

function expired(db, pack, entry) {
  return Date.now() - entry.lastUsed >= idleLimit && !db.prepare('SELECT keep FROM pack_preferences WHERE pack = ?').get(pack)?.keep;
}

export function retainedPack(db, scratch, pack) {
  const entry = ownedEntry(db, scratch, pack);
  return entry && !expired(db, pack, entry) && entry.revision === packRevision(db, pack)
    && lstatSync(join(entry.path, 'Content'), { throwIfNoEntry: false })?.isDirectory() ? entry.path : null;
}

async function ownedEntryAsync(db, scratch, pack) {
  const path = keptPath(scratch, pack);
  if (!path || !(await statOrNull(dirname(path)))?.isDirectory() || !(await statOrNull(path))?.isDirectory()) return null;
  try {
    const file = join(path, markerName);
    const info = await statOrNull(file);
    if (!info?.isFile()) return null;
    const marker = JSON.parse(await readFile(file, 'utf8'));
    if (marker?.catalog === db.location() && marker.pack === pack) return { path, revision: marker.revision, lastUsed: info.mtimeMs };
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return null;
}

export async function retainedEntries(db, scratch) {
  const packs = await cachePacksAsync(scratch);
  const found = await Promise.all(packs.map(async pack => {
    const entry = await ownedEntryAsync(db, scratch, pack);
    if (!entry || expired(db, pack, entry) || entry.revision !== packRevision(db, pack)) return null;
    return (await statOrNull(join(entry.path, 'Content')))?.isDirectory() ? [pack, entry.path] : null;
  }));
  return new Map(found.filter(Boolean));
}

// Call under the scratch editor lock so an in-flight fetch never loses its source files.
// With background: true, expired folders are renamed out of the way immediately and removed asynchronously so startup never stalls.
export async function pruneRetainedPacks(db, scratch, { background = false } = {}) {
  const parent = scratch && join(scratch, 'fetch-cache');
  const trash = [];
  for (const pack of await cachePacksAsync(scratch)) {
    const entry = await ownedEntryAsync(db, scratch, pack);
    if (!entry || !expired(db, pack, entry)) continue;
    if (background) {
      const moved = join(parent, `.pruning-${randomUUID()}`);
      await rename(entry.path, moved);
      trash.push(moved);
    } else {
      await rm(entry.path, { recursive: true, force: true });
    }
  }
  if (parent && (await statOrNull(parent))?.isDirectory()) {
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('.pruning-')) trash.push(join(parent, entry.name));
    }
  }
  if (!trash.length) return;
  const clean = Promise.all([...new Set(trash)].map(path => rm(path, { recursive: true, force: true }).catch(() => {})));
  if (!background) await clean;
}

export function touchRetainedPack(path) {
  const now = new Date();
  utimesSync(join(path, markerName), now, now);
}

export function discardRetainedPack(db, scratch, pack, { staleOnly = false } = {}) {
  const entry = ownedEntry(db, scratch, pack);
  if (entry && (!staleOnly || entry.revision !== packRevision(db, pack))) rmSync(entry.path, { recursive: true });
}

export async function folderBytes(path) {
  const entries = await readdir(path, { withFileTypes: true });
  const sizes = await Promise.all(entries.map(async entry => {
    const file = join(path, entry.name);
    if (entry.isDirectory()) return folderBytes(file);
    if (!entry.isFile()) return 0;
    const info = await lstat(file);
    return info.isFile() ? info.size : 0;
  }));
  let bytes = 0;
  for (const size of sizes) bytes += size;
  return bytes;
}

// Call under the scratch editor lock, matching the inventory's measurement of Content only.
export async function removeRetainedPack(db, scratch, pack) {
  const entry = await ownedEntryAsync(db, scratch, pack);
  if (!entry) {
    if (await statOrNull(keptPath(scratch, pack))) throw new Error('The kept folder is not owned by this catalog');
    return 0;
  }
  const content = join(entry.path, 'Content');
  const bytes = (await statOrNull(content))?.isDirectory() ? await folderBytes(content) : 0;
  if (!(await ownedEntryAsync(db, scratch, pack))) throw new Error('The kept folder changed during removal');
  await rm(entry.path, { recursive: true, force: true });
  return bytes;
}

// Store only the original, unrelocated Content and its dependency graph. Editors never open a retained directory.
export function retainPack(db, scratch, pack, workspace, packages) {
  const path = keptPath(scratch, pack);
  if (!path) return null;
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true });
  if (!lstatSync(parent).isDirectory()) throw new Error('Expected a real fetch-cache directory');
  discardRetainedPack(db, scratch, pack);
  if (existsSync(path)) throw new Error(`Refusing to replace a folder not owned by this catalog: ${path}`);
  const pending = mkdtempSync(join(parent, '.retaining-'));
  try {
    writeFileSync(join(pending, 'manifest.json'), JSON.stringify({ packages }));
    renameSync(join(workspace, 'Content'), join(pending, 'Content'));
    try {
      writeFileSync(join(pending, markerName), JSON.stringify({ catalog: db.location(), pack, revision: packRevision(db, pack) }));
      renameSync(pending, path);
    }
    catch (error) {
      try { renameSync(join(pending, 'Content'), join(workspace, 'Content')); }
      catch { throw new Error(`Could not publish retained files; Content is still at ${pending}`, { cause: error }); }
      throw error;
    }
    return path;
  } finally {
    if (existsSync(pending) && !existsSync(join(pending, 'Content'))) rmSync(pending, { recursive: true });
  }
}
