import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { embedAssets, ingest, saveAnalyses } from './catalog.js';
import { loadEmbedder } from './embeddings.js';
import { CodexLimit, codexLabeler } from './codex.js';

const exec = promisify(execFile);
const gib = 1024 ** 3;
const pending = "kind = 'static-mesh' AND previewKey <> '' AND analyzer IS NOT ?";
const nonempty = value => typeof value === 'string' && value.trim() !== '';

export function initQueue(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS fab_queue (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL, engine TEXT NOT NULL,
    estimatedBytes INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'listed', workspace TEXT, error TEXT
  );
  CREATE TABLE IF NOT EXISTS vision_pause (analyzer TEXT PRIMARY KEY, resetAt INTEGER, reason TEXT NOT NULL);`);
}

export function queueAdd(db, inventory) {
  if (!Array.isArray(inventory)) throw new Error('Inventory must be an array of Fab listings');
  const entries = inventory.map(({ listingId, title, fabUrl, engineVersion = '', estimatedBytes = 0, reason = '' } = {}) => {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(listingId ?? '') || !nonempty(title)
      || fabUrl !== `https://www.fab.com/listings/${listingId}` || (engineVersion !== '' && !/^UE_\d+\.\d+$/.test(engineVersion))
      || !Number.isSafeInteger(estimatedBytes) || estimatedBytes < 0 || typeof reason !== 'string') throw new Error('Invalid Fab inventory entry');
    return [listingId.toLowerCase(), title, fabUrl, engineVersion, estimatedBytes,
      engineVersion ? 'listed' : 'listing-only', engineVersion ? null : (reason || 'No supported Unreal asset-pack option')];
  });
  const add = db.prepare(`INSERT INTO fab_queue(id,title,url,engine,estimatedBytes,state,error) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(id) DO NOTHING`);
  db.exec('BEGIN IMMEDIATE');
  try {
    const added = entries.reduce((n, entry) => n + add.run(...entry).changes, 0);
    db.exec('COMMIT');
    return { added, unchanged: entries.length - added };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function queueStatus(db, analyzer) {
  const packs = db.prepare(`SELECT q.id AS listingId, q.title, q.url AS fabUrl, q.engine AS engineVersion,
    q.state, q.workspace, q.error, count(a.id) AS assets,
    count(a.id) FILTER (WHERE a.kind = 'static-mesh') AS meshes,
    count(a.id) FILTER (WHERE a.kind = 'static-mesh' AND a.previewKey <> '') AS withPreviews,
    count(a.id) FILTER (WHERE a.kind = 'static-mesh' AND a.analyzer = ? AND a.caption <> '') AS analyzed,
    count(a.id) FILTER (WHERE a.kind = 'static-mesh' AND a.analyzer = ? AND a.caption = '') AS unusable
    FROM fab_queue q LEFT JOIN assets a ON a.pack = q.id GROUP BY q.id ORDER BY q.rowid`).all(analyzer, analyzer);
  const pause = db.prepare('SELECT resetAt, reason FROM vision_pause WHERE analyzer = ?').get(analyzer) ?? null;
  return { analyzer, pause, packs };
}

export const queueAnalyzer = (model, effort) => `codex:${model}:${effort}:thumbnail-v1`;

function contained(root, path) {
  const part = relative(root, path);
  return part !== '..' && !part.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(part);
}

function checkSpace({ scratch, cache, minFree }, estimatedBytes) {
  const required = Math.max(minFree, estimatedBytes);
  const shared = statSync(scratch).dev === statSync(cache).dev;
  for (const path of shared ? [scratch] : [scratch, cache]) {
    const { bavail, bsize } = statfsSync(path, { bigint: true });
    const budget = BigInt(required) * (shared ? 2n : 1n);
    if (bavail * bsize < budget) throw new Error(`Not enough free space at ${path}; need ${Number(budget) / gib} GiB`);
  }
}

function importStage(db, previewDir, row, workspace) {
  const file = realpathSync(join(workspace, 'manifest.json'));
  if (!contained(workspace, file)) throw new Error('Stage manifest is outside its workspace');
  const { unrealVersion, assets } = JSON.parse(readFileSync(file, 'utf8'));
  if (!nonempty(unrealVersion) || !Array.isArray(assets) || !assets.length) throw new Error('Stage manifest needs unrealVersion and a nonempty asset inventory');
  for (const asset of assets) {
    if (!asset?.path?.startsWith('/Game/')) throw new Error('Expected an asset path under /Game/');
    for (const path of asset.previews ?? []) {
      if (!contained(workspace, realpathSync(resolve(dirname(file), path)))) throw new Error('Stage preview is outside its workspace');
    }
    asset.metadata = { ...asset.metadata, fabListingId: row.id, fabTitle: row.title, fabUrl: row.url,
      fabEngineVersion: row.engine, unrealVersion };
  }
  const staged = join(workspace, 'catalog-input.json');
  // Don't follow a worker-created file or symlink when writing the catalog input.
  rmSync(staged, { force: true });
  const normalized = assets.map(asset => ({ ...asset, previews: (asset.previews ?? []).map(path => resolve(dirname(file), path)) }));
  writeFileSync(staged, JSON.stringify({ pack: row.id, assets: normalized }), { flag: 'wx' });
  const { indexed } = ingest(db, staged, previewDir);
  if (indexed !== assets.length) throw new Error('Retained asset count differs from staged inventory');
}

function verifyRetained(db, previewDir, listingId) {
  const retained = db.prepare('SELECT previews FROM assets WHERE pack = ?').all(listingId);
  if (!retained.length) throw new Error('No retained asset inventory');
  for (const name of new Set(retained.flatMap(asset => JSON.parse(asset.previews)))) {
    const hash = createHash('sha256').update(readFileSync(join(previewDir, name))).digest('hex');
    if (hash !== name.split('.')[0]) throw new Error(`Retained preview failed verification: ${name}`);
  }
}

async function stagePack(db, row, options) {
  let workspace = row.workspace;
  if (!workspace) {
    checkSpace(options, row.estimatedBytes);
    workspace = mkdtempSync(join(options.scratch, `pack-${row.id}-`));
    db.prepare("UPDATE fab_queue SET state = 'staging', workspace = ?, error = NULL WHERE id = ?").run(workspace, row.id);
  }
  if (dirname(workspace) !== options.scratch || !basename(workspace).startsWith(`pack-${row.id}-`)
    || (existsSync(workspace) && realpathSync(workspace) !== workspace)) throw new Error(`Unsafe or changed workspace: ${workspace}`);
  if (row.state !== 'indexed') {
    if (!existsSync(join(workspace, 'manifest.json'))) {
      checkSpace(options, 0);
      const request = { listingId: row.id, title: row.title, fabUrl: row.url, engineVersion: row.engine,
        workspace, cacheRoot: options.cache, manifest: join(workspace, 'manifest.json') };
      try {
        await exec(options.worker, [JSON.stringify(request)], { cwd: workspace, signal: options.signal, timeout: 2 * 3600_000 });
      } catch (error) {
        if (error.code !== 3 || existsSync(request.manifest)) throw error;
        rmSync(workspace, { recursive: true, force: true });
        db.prepare("UPDATE fab_queue SET state = 'listing-only', workspace = NULL, error = ? WHERE id = ?")
          .run(error.stderr.trim().slice(0, 500) || 'Staging worker skipped this listing', row.id);
        return;
      }
    }
    importStage(db, options.previewDir, row, workspace);
  }
  verifyRetained(db, options.previewDir, row.id);
  db.prepare("UPDATE fab_queue SET state = 'indexed', error = NULL WHERE id = ?").run(row.id);
  rmSync(workspace, { recursive: true, force: true });
  db.prepare("UPDATE fab_queue SET state = 'evicted', workspace = NULL, error = NULL WHERE id = ?").run(row.id);
}

function visionBatch(db, analyzer) {
  const assets = db.prepare(`SELECT a.* FROM assets a JOIN fab_queue q ON q.id = a.pack
    WHERE ${pending} AND q.state IN ('indexed','evicted') ORDER BY q.rowid, a.path LIMIT 6`).all(analyzer);
  const groups = new Map();
  const cached = db.prepare('SELECT caption, tags FROM assets WHERE kind = ? AND previewKey = ? AND analyzer = ? LIMIT 1');
  const reused = [];
  for (const asset of assets) {
    const prior = cached.get(asset.kind, asset.previewKey, analyzer);
    if (prior) reused.push({ asset, caption: prior.caption, tags: JSON.parse(prior.tags) });
    else if (!groups.has(asset.previewKey)) groups.set(asset.previewKey, [asset]);
    else groups.get(asset.previewKey).push(asset);
  }
  if (reused.length) saveAnalyses(db, analyzer, reused);
  return [...groups.values()];
}

export async function runQueue(db, file, { analyzer, model, effort, stageWorker, scratchRoot, cacheRoot, minFreeGib,
  backlog, noWait, retryVision, signal }) {
  // SQLite releases this separate writer lock even if the process is killed. Catalog reads remain available.
  const lock = new DatabaseSync(`${realpathSync(file)}.queue-lock`);
  try {
    try { lock.exec('BEGIN IMMEDIATE'); }
    catch (error) {
      if (error.errcode === 5) throw new Error('A queue runner is already active for this catalog');
      throw error;
    }
    const previewDir = `${file}.previews`;
    let options;
    if (stageWorker) {
      if (!scratchRoot || !cacheRoot) throw new Error('Staging requires --scratch and --cache');
      const worker = realpathSync(resolve(stageWorker));
      mkdirSync(scratchRoot, { recursive: true });
      const scratch = realpathSync(scratchRoot);
      const cache = realpathSync(cacheRoot);
      if ([realpathSync(file), previewDir, ...(existsSync(previewDir) ? [realpathSync(previewDir)] : []), cache, worker]
        .some(path => contained(scratch, path))) throw new Error('Catalog, previews, cache and worker must be outside scratch');
      options = { worker, scratch, cache, previewDir, minFree: minFreeGib * gib, signal };
    }
    const label = codexLabeler({ model, effort, signal });
    const getPause = db.prepare('SELECT * FROM vision_pause WHERE analyzer = ?');
    const clearPause = db.prepare('DELETE FROM vision_pause WHERE analyzer = ?');
    if (retryVision) clearPause.run(analyzer);
    let stagingDone = !options;
    let visionDone = false;
    let staging = options ? 'finished' : 'worker-not-configured';
    let vision = 'finished';
    const stage = async () => {
      try {
        const next = db.prepare("SELECT * FROM fab_queue WHERE state IN ('listed','staging','indexed') ORDER BY CASE state WHEN 'indexed' THEN 0 WHEN 'staging' THEN 1 ELSE 2 END, rowid LIMIT 1");
        const queued = db.prepare(`SELECT count(DISTINCT a.pack) AS count FROM assets a JOIN fab_queue q ON q.id = a.pack
          WHERE ${pending} AND q.state IN ('indexed','evicted')`);
        while (true) {
          signal.throwIfAborted();
          const row = next.get();
          if (!row) return;
          if (row.state === 'listed' && queued.get(analyzer).count >= backlog) {
            if (visionDone) { staging = 'backlog-full'; return; }
            await sleep(200, undefined, { signal });
            continue;
          }
          try { await stagePack(db, row, options); }
          catch (error) {
            signal.throwIfAborted();
            const message = String(error.stderr || error.message).trim().slice(0, 500);
            db.prepare('UPDATE fab_queue SET error = ? WHERE id = ?').run(message, row.id);
            staging = 'failed';
            return;
          }
        }
      } finally { stagingDone = true; }
    };
    const analyze = async () => {
      try {
        while (true) {
          signal.throwIfAborted();
          const pause = getPause.get(analyzer);
          if (pause) {
            if (pause.resetAt === null || (noWait && pause.resetAt > Date.now())) { vision = 'paused'; return; }
            const delay = pause.resetAt - Date.now();
            if (delay > 0) { await sleep(delay, undefined, { signal }); continue; }
            clearPause.run(analyzer);
          }
          const groups = visionBatch(db, analyzer);
          if (!groups.length) {
            const remainder = db.prepare(`SELECT 1 FROM assets a JOIN fab_queue q ON q.id = a.pack
              WHERE ${pending} AND q.state IN ('indexed','evicted') LIMIT 1`).get(analyzer);
            if (remainder) continue;
            if (stagingDone) return;
            await sleep(200, undefined, { signal });
            continue;
          }
          try {
            const labels = await label(groups.map(([asset]) => join(previewDir, JSON.parse(asset.previews)[0])));
            saveAnalyses(db, analyzer, groups.flatMap((group, i) => group.map(asset => ({ asset, ...labels[i] }))));
          } catch (error) {
            signal.throwIfAborted();
            db.prepare('INSERT OR REPLACE INTO vision_pause VALUES (?,?,?)').run(analyzer,
              error instanceof CodexLimit ? error.resetAt : null, error.message);
          }
        }
      } finally { visionDone = true; }
    };
    const results = await Promise.allSettled([options ? stage() : Promise.resolve(), analyze()]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    await embedAssets(db, await loadEmbedder());
    return { staging, vision, ...queueStatus(db, analyzer) };
  } finally { lock.close(); }
}
