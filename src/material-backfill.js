import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { store } from './catalog.js';
import { bakedMeshCoverage } from './material-audit.js';
import { checkSpace, contained, editorLock, runStageWorker, stagePaths } from './queue.js';

const actionable = new Set(['no-color-media', 'bake-without-color-evidence', 'unreadable-bake',
  'missing-base-color-file', 'no-slot-binding', 'material-not-in-pack', 'ambiguous-material-name']);

export function backfillPlan(db, report, { pack, paths = [], limit = Infinity }) {
  if (!Array.isArray(report?.findings)) throw new Error('Expected an audit-materials JSON report');
  const asset = db.prepare(`SELECT id, kind, source, media FROM assets WHERE pack = ? AND path = ?
    AND kind IN ('static-mesh', 'skeletal-mesh')`);
  const queue = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'fab_queue'").get()
    && db.prepare('SELECT * FROM fab_queue WHERE id = ?');
  const jobs = new Map(), review = [], skipped = [];
  for (const item of report.findings) {
    if (typeof item?.pack !== 'string' || typeof item.path !== 'string' || !Array.isArray(item.bindings)) {
      throw new Error('Malformed material audit finding');
    }
    if ((pack && item.pack !== pack) || (paths.length && !paths.includes(item.path))) continue;
    const { path } = item;
    const row = asset.get(item.pack, path);
    const listing = queue?.get(item.pack);
    const entry = { pack: item.pack, path };
    if (!row) skipped.push({ ...entry, reason: 'mesh no longer in catalog' });
    else if (!listing?.engine || ['listing-only', 'unavailable'].includes(listing.state)) {
      review.push({ ...entry, reason: 'no installable Fab listing' });
    } else if (!paths.length && (!item.bindings.some(binding => actionable.has(binding?.reason))
      || item.bindings.some(binding => binding?.reason === 'engine-material'))) {
      review.push({ ...entry, reason: 'needs manual review' });
    } else {
      const job = jobs.get(item.pack) ?? { listing, targets: new Map() };
      jobs.set(item.pack, job);
      job.targets.set(path, { ...row, done: Boolean(JSON.parse(row.source).embeddedMaterials
        && JSON.parse(row.media).some(entry => entry.role === 'model')) });
    }
  }
  for (const path of paths) if (!report.findings.some(row => row.path === path && (!pack || row.pack === pack))) {
    throw new Error(`Path is not in the audit report: ${path}; include it with audit-materials --path`);
  }
  const ready = [...jobs.values()].filter(job => [...job.targets.values()].some(row => !row.done));
  return { jobs: ready.slice(0, limit), remainingPacks: Math.max(0, ready.length - limit), review, skipped,
    alreadyApplied: [...jobs.values()].reduce((n, job) => n + [...job.targets.values()].filter(row => row.done).length, 0) };
}

async function applyMesh(db, previewDir, pack, workspace, path, current, exported) {
  const model = exported?.media?.find(entry => entry.role === 'model');
  if (!model || exported.kind !== current.kind || exported.metadata?.exportError) {
    throw new Error(exported?.metadata?.exportError || 'Unreal did not export the selected mesh');
  }
  const file = realpathSync(resolve(workspace, model.file));
  if (!contained(workspace, file)) throw new Error('Exported model is outside its workspace');
  const bake = bakedMeshCoverage(file);
  // Do not replace working shared bindings with a bake that drops color from some primitives.
  if (!bake.total || bake.covered !== bake.total) {
    throw new Error(`Bake has color evidence on ${bake.covered}/${bake.total} primitives; kept the previous model`);
  }
  const { convertMedia } = await import('./media.js');
  const { bytes, extension } = await convertMedia('model', file, { keepMaterials: true });
  const stored = store(previewDir, bytes, extension);
  const converted = bakedMeshCoverage(join(previewDir, stored));
  if (!converted.total || converted.covered !== converted.total) throw new Error('Conversion lost baked color evidence');
  const media = JSON.parse(current.media).filter(entry => !['model', 'render'].includes(entry.role));
  media.push({ role: 'model', file: stored, bytes: bytes.length });
  const source = { ...JSON.parse(current.source), embeddedMaterials: true };
  db.exec('BEGIN IMMEDIATE');
  try {
    const changed = db.prepare('UPDATE assets SET source = ?, media = ? WHERE id = ? AND pack = ? AND path = ? AND media = ? AND source = ?')
      .run(JSON.stringify(source), JSON.stringify(media), current.id, pack, path, current.media, current.source).changes;
    if (!changed) throw new Error('Mesh changed during backfill; rerun the command');
    db.prepare(`DELETE FROM asset_steps WHERE step = 'render' AND (asset = ? OR asset IN (
      SELECT id FROM assets WHERE pack = ? AND kind = 'animation' AND json_extract(source, '$.Skeleton') = ?))`)
      .run(current.id, pack, source.Skeleton ?? null);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function runMaterialBackfill(db, file, jobs, settings) {
  const lock = editorLock(file);
  try {
    const options = stagePaths(file, settings);
    const { signal, log } = settings;
    const result = { applied: [], failed: [] };
    for (const { listing, targets } of jobs) {
      signal.throwIfAborted();
      const { id: pack, title } = listing;
      const paths = [...targets.keys()].sort();
      const pending = paths.filter(path => !targets.get(path).done);
      // The workspace key stays stable even if an interrupted run applied some paths before stopping.
      const key = createHash('sha256').update(JSON.stringify([file, pack, paths])).digest('hex').slice(0, 20);
      const workspace = join(options.scratch, `materials-${key}`);
      try {
        const manifest = join(workspace, 'manifest.json');
        log(`${title}: ${pending.length} meshes need a bake`);
        for (let attempt = 0; ; attempt++) {
          if (!existsSync(workspace)) {
            checkSpace(options, listing.estimatedBytes);
            mkdirSync(workspace);
            writeFileSync(join(workspace, 'material-paths.json'), JSON.stringify(pending), { flag: 'wx' });
          }
          if (realpathSync(workspace) !== workspace) throw new Error('Backfill workspace is not a real directory');
          if (existsSync(manifest)) break;
          try {
            await runStageWorker(listing, workspace, { ...options, port: process.env.ASSET_BROWSER_UNREAL_PORT || 8016,
              log, onStatus: (...status) => log(`${title}: ${status.join(', ')}`) }, { materialBackfill: true });
            break;
          } catch (error) {
            if (error.code !== 75) throw error;
            rmSync(workspace, { recursive: true, force: true });
            if (attempt) throw error;
            log(`${title}: restarting the interrupted download`);
          }
        }
        if (!contained(workspace, realpathSync(manifest))) throw new Error('Backfill manifest is outside its workspace');
        const data = JSON.parse(readFileSync(manifest, 'utf8'));
        if (data.pack !== pack || data.materialBackfill !== true || !Array.isArray(data.assets)) {
          throw new Error('Worker did not return a targeted material export; use the updated Fab worker');
        }
        const exports = new Map(data.assets.map(row => [row.path, row]));
        if (exports.size !== data.assets.length || [...exports.keys()].some(path => !targets.has(path))) {
          throw new Error('Worker returned unrequested or duplicate assets');
        }
        for (const [path, row] of targets) {
          signal.throwIfAborted();
          if (row.done) continue;
          try {
            await applyMesh(db, options.previewDir, pack, workspace, path, row, exports.get(path));
            result.applied.push({ pack, path });
          } catch (error) {
            log(`${path}: ${error.message}`);
            result.failed.push({ pack, path, error: error.message });
          }
        }
        rmSync(workspace, { recursive: true, force: true });
      } catch (error) {
        signal.throwIfAborted();
        log(`${title}: ${error.message}`);
        result.failed.push({ pack, error: error.message });
      }
    }
    return result;
  } finally {
    lock.close();
  }
}
