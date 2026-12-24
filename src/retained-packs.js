import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { preferPath } from './paths.js';

export const fabId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const idleLimit = 24 * 60 * 60_000;
const markerName = 'supplydrop-retained.json';
const legacyMarkerName = 'asset-browser-retained.json';
const markerPath = path => preferPath(join(path, markerName), join(path, legacyMarkerName));
const keptPath = (scratch, pack) => scratch && fabId.test(pack) ? join(scratch, 'fetch-cache', pack) : null;

function cachePacks(scratch) {
  if (!scratch) return [];
  const parent = join(scratch, 'fetch-cache');
  if (!lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(parent, { withFileTypes: true }).filter(entry => entry.isDirectory() && fabId.test(entry.name)).map(entry => entry.name);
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
    const file = markerPath(path);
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

export function retainedEntries(db, scratch) {
  return new Map(cachePacks(scratch).flatMap(pack => {
    const path = retainedPack(db, scratch, pack);
    return path ? [[pack, path]] : [];
  }));
}

// Call under the scratch editor lock so an in-flight fetch never loses its source files.
export function pruneRetainedPacks(db, scratch) {
  for (const pack of cachePacks(scratch)) {
    const entry = ownedEntry(db, scratch, pack);
    if (entry && expired(db, pack, entry)) rmSync(entry.path, { recursive: true });
  }
}

export function touchRetainedPack(path) {
  const now = new Date();
  utimesSync(markerPath(path), now, now);
}

export function discardRetainedPack(db, scratch, pack, { staleOnly = false } = {}) {
  const entry = ownedEntry(db, scratch, pack);
  if (entry && (!staleOnly || entry.revision !== packRevision(db, pack))) rmSync(entry.path, { recursive: true });
}

export async function folderBytes(path) {
  let bytes = 0;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) bytes += await folderBytes(file);
    else if (entry.isFile()) {
      const info = await lstat(file);
      if (info.isFile()) bytes += info.size;
    }
  }
  return bytes;
}

// Call under the scratch editor lock, matching the inventory's measurement of Content only.
export async function removeRetainedPack(db, scratch, pack) {
  const entry = ownedEntry(db, scratch, pack);
  if (!entry) {
    if (lstatSync(keptPath(scratch, pack), { throwIfNoEntry: false })) throw new Error('The kept folder is not owned by this catalog');
    return 0;
  }
  const content = join(entry.path, 'Content');
  const bytes = lstatSync(content, { throwIfNoEntry: false })?.isDirectory() ? await folderBytes(content) : 0;
  if (!ownedEntry(db, scratch, pack)) throw new Error('The kept folder changed during removal');
  rmSync(entry.path, { recursive: true });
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
