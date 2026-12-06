import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const fabId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const keptPath = (scratch, pack) => scratch && fabId.test(pack) ? join(scratch, 'fetch-cache', pack) : null;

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
    const marker = JSON.parse(readFileSync(join(path, 'asset-browser-retained.json'), 'utf8'));
    if (marker.catalog === db.location() && marker.pack === pack) return { path, revision: marker.revision };
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return null;
}

export function retainedPack(db, scratch, pack) {
  const entry = ownedEntry(db, scratch, pack);
  return entry && entry.revision === packRevision(db, pack) && lstatSync(join(entry.path, 'Content'), { throwIfNoEntry: false })?.isDirectory() ? entry.path : null;
}

export function discardRetainedPack(db, scratch, pack, { staleOnly = false } = {}) {
  const entry = ownedEntry(db, scratch, pack);
  if (entry && (!staleOnly || entry.revision !== packRevision(db, pack))) rmSync(entry.path, { recursive: true });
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
    writeFileSync(join(pending, 'asset-browser-retained.json'), JSON.stringify({ catalog: db.location(), pack, revision: packRevision(db, pack) }));
    renameSync(join(workspace, 'Content'), join(pending, 'Content'));
    try { renameSync(pending, path); }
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
