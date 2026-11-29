import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { embedAssets, ingest, saveAnalyses } from './catalog.js';
import { loadEmbedder } from './embeddings.js';
import { UsageLimit, labeler } from './labelers.js';

const exec = promisify(execFile);
const gib = 1024 ** 3;
// Bound to a JSON array of the configured analyzers: an asset any of them labeled is done.
const pending = "previewKey <> '' AND (analyzer IS NULL OR analyzer NOT IN (SELECT value FROM json_each(?)))";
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

// Puts finished packs back in line, so the next queue-run downloads and exports them again with the current exporter.
export function queueRestage(db, ids) {
  const relist = db.prepare("UPDATE fab_queue SET state = 'listed' WHERE id = ? AND state = 'evicted'");
  const restaged = ids.reduce((n, id) => n + relist.run(id.toLowerCase()).changes, 0);
  return { restaged, unchanged: ids.length - restaged };
}

export function queueStatus(db, analyzers) {
  const list = JSON.stringify(analyzers);
  const done = 'a.analyzer IN (SELECT value FROM json_each(?))';
  const packs = db.prepare(`SELECT q.id AS listingId, q.title, q.url AS fabUrl, q.engine AS engineVersion,
    q.state, q.workspace, q.error, count(a.id) AS assets,
    count(a.id) FILTER (WHERE a.previewKey <> '') AS withPreviews,
    coalesce(sum((SELECT sum(m.value ->> 'bytes') FROM json_each(a.media) m)), 0) AS mediaBytes,
    count(a.id) FILTER (WHERE ${done} AND a.caption <> '') AS analyzed,
    count(a.id) FILTER (WHERE ${done} AND a.caption = '') AS unusable
    FROM fab_queue q LEFT JOIN assets a ON a.pack = q.id GROUP BY q.id ORDER BY q.rowid`).all(list, list);
  const vision = analyzers.map(analyzer => ({ analyzer,
    analyzed: db.prepare("SELECT count(*) AS n FROM assets WHERE analyzer = ? AND caption <> ''").get(analyzer).n,
    pause: db.prepare('SELECT resetAt, reason FROM vision_pause WHERE analyzer = ?').get(analyzer) ?? null }));
  return { vision, packs };
}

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

async function importStage(db, previewDir, row, workspace) {
  const file = realpathSync(join(workspace, 'manifest.json'));
  if (!contained(workspace, file)) throw new Error('Stage manifest is outside its workspace');
  const { unrealVersion, fabNoAI, assets, packages } = JSON.parse(readFileSync(file, 'utf8'));
  if (!nonempty(unrealVersion) || !Array.isArray(assets) || !assets.length) throw new Error('Stage manifest needs unrealVersion and a nonempty asset inventory');
  for (const asset of assets) {
    if (!asset?.path?.startsWith('/Game/')) throw new Error('Expected an asset path under /Game/');
    for (const path of [...asset.previews ?? [], ...(asset.media ?? []).map(entry => entry.file)]) {
      if (!contained(workspace, realpathSync(resolve(dirname(file), path)))) throw new Error('Stage preview is outside its workspace');
    }
    asset.metadata = { ...asset.metadata, fabListingId: row.id, fabTitle: row.title, fabUrl: row.url,
      fabEngineVersion: row.engine, unrealVersion, ...(typeof fabNoAI === 'boolean' && { fabNoAI }) };
  }
  const staged = join(workspace, 'catalog-input.json');
  // Don't follow a worker-created file or symlink when writing the catalog input.
  rmSync(staged, { force: true });
  const normalized = assets.map(asset => ({ ...asset, previews: (asset.previews ?? []).map(path => resolve(dirname(file), path)),
    media: (asset.media ?? []).map(entry => ({ ...entry, file: resolve(dirname(file), entry.file) })) }));
  writeFileSync(staged, JSON.stringify({ pack: row.id, assets: normalized, packages }), { flag: 'wx' });
  const { indexed } = await ingest(db, staged, previewDir);
  if (indexed !== assets.length) throw new Error('Retained asset count differs from staged inventory');
}

function verifyRetained(db, previewDir, listingId) {
  const retained = db.prepare('SELECT previews, media FROM assets WHERE pack = ?').all(listingId);
  if (!retained.length) throw new Error('No retained asset inventory');
  for (const name of new Set(retained.flatMap(asset => [...JSON.parse(asset.previews), ...JSON.parse(asset.media).map(entry => entry.file)]))) {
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
      await exec(options.worker, [JSON.stringify(request)], { cwd: workspace, signal: options.signal, timeout: 2 * 3600_000 });
    }
    await importStage(db, options.previewDir, row, workspace);
  }
  verifyRetained(db, options.previewDir, row.id);
  db.prepare("UPDATE fab_queue SET state = 'indexed', error = NULL WHERE id = ?").run(row.id);
  rmSync(workspace, { recursive: true, force: true });
  db.prepare("UPDATE fab_queue SET state = 'evicted', workspace = NULL, error = NULL WHERE id = ?").run(row.id);
}

// Picks up to six unclaimed previews for one lane. Previews another configured analyzer already labeled are copied, not sent again.
function claimBatch(db, analyzers, claimed) {
  const list = JSON.stringify(analyzers);
  const assets = db.prepare(`SELECT a.* FROM assets a JOIN fab_queue q ON q.id = a.pack
    WHERE ${pending} AND q.state IN ('indexed','evicted') AND a.previewKey NOT IN (SELECT value FROM json_each(?))
    ORDER BY q.rowid, a.path LIMIT 6`).all(list, JSON.stringify([...claimed]));
  const cached = db.prepare(`SELECT analyzer, caption, tags FROM assets WHERE kind = ? AND previewKey = ?
    AND analyzer IN (SELECT value FROM json_each(?)) LIMIT 1`);
  const groups = new Map();
  for (const asset of assets) {
    const prior = cached.get(asset.kind, asset.previewKey, list);
    if (prior) saveAnalyses(db, prior.analyzer, [{ asset, caption: prior.caption, tags: JSON.parse(prior.tags) }]);
    else if (!groups.has(asset.previewKey)) groups.set(asset.previewKey, [asset]);
    else groups.get(asset.previewKey).push(asset);
  }
  for (const key of groups.keys()) claimed.add(key);
  return { reused: assets.length > 0 && !groups.size, groups: [...groups.values()] };
}

export async function runQueue(db, file, { visions, stageWorker, scratchRoot, cacheRoot, minFreeGib,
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
    const analyzers = visions.map(vision => vision.analyzer);
    const list = JSON.stringify(analyzers);
    const getPause = db.prepare('SELECT * FROM vision_pause WHERE analyzer = ?');
    const clearPause = db.prepare('DELETE FROM vision_pause WHERE analyzer = ?');
    if (retryVision) for (const analyzer of analyzers) clearPause.run(analyzer);
    const embedder = await loadEmbedder();
    let embedding = null;
    // Lanes share one embedding pass at a time, so new labels become searchable by meaning during long runs.
    const embedNew = () => embedding ??= embedAssets(db, embedder).finally(() => { embedding = null; });
    // Previews a lane is labeling right now; lanes run in this process, so a restart releases them.
    const claimed = new Set();
    let stagingDone = !options;
    let lanesRunning = visions.length;
    let staging = options ? 'finished' : 'worker-not-configured';
    const vision = Object.fromEntries(analyzers.map(analyzer => [analyzer, 'finished']));
    const stage = async () => {
      try {
        const next = db.prepare("SELECT * FROM fab_queue WHERE state IN ('listed','staging','indexed') ORDER BY CASE state WHEN 'indexed' THEN 0 WHEN 'staging' THEN 1 ELSE 2 END, rowid LIMIT 1");
        const queued = db.prepare(`SELECT count(DISTINCT a.pack) AS count FROM assets a JOIN fab_queue q ON q.id = a.pack
          WHERE ${pending} AND q.state IN ('indexed','evicted')`);
        while (true) {
          signal.throwIfAborted();
          const row = next.get();
          if (!row) return;
          if (row.state === 'listed' && queued.get(list).count >= backlog) {
            if (!lanesRunning) { staging = 'backlog-full'; return; }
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
    const lane = async spec => {
      const { analyzer } = spec;
      const label = labeler(spec, signal);
      try {
        while (true) {
          signal.throwIfAborted();
          const pause = getPause.get(analyzer);
          if (pause) {
            if (pause.resetAt === null || (noWait && pause.resetAt > Date.now())) { vision[analyzer] = 'paused'; return; }
            const delay = pause.resetAt - Date.now();
            if (delay > 0) { await sleep(delay, undefined, { signal }); continue; }
            clearPause.run(analyzer);
          }
          const { reused, groups } = claimBatch(db, analyzers, claimed);
          if (!groups.length) {
            if (reused) continue;
            // Another lane's batch may fail and return its previews to the backlog.
            if (stagingDone && !claimed.size) return;
            await sleep(200, undefined, { signal });
            continue;
          }
          try {
            const labels = await label(groups.map(([asset]) => join(previewDir, JSON.parse(asset.previews)[0])), groups.map(([asset]) => asset.kind));
            saveAnalyses(db, analyzer, groups.flatMap((group, i) => group.map(asset => ({ asset, ...labels[i] }))));
          } catch (error) {
            signal.throwIfAborted();
            db.prepare('INSERT OR REPLACE INTO vision_pause VALUES (?,?,?)').run(analyzer,
              error instanceof UsageLimit ? error.resetAt : null, error.message);
          } finally {
            for (const [asset] of groups) claimed.delete(asset.previewKey);
          }
          await embedNew();
        }
      } finally { lanesRunning--; }
    };
    const results = await Promise.allSettled([options ? stage() : Promise.resolve(), ...visions.map(lane)]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    await embedNew();
    return { staging, lanes: vision, ...queueStatus(db, analyzers) };
  } finally { lock.close(); }
}
