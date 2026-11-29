import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { embedAssets, ingest, saveAnalyses } from './catalog.js';
import { loadEmbedder } from './embeddings.js';
import { UsageLimit, labeler } from './labelers.js';

const exec = promisify(execFile);
const gib = 1024 ** 3;
// The worker's exit code for a workspace it can't finish, such as a download whose editor was closed.
const startOver = 75;
// Bound to doneBy(analyzers): an asset any of them labeled is done.
const pending = "previewKey <> '' AND (analyzer IS NULL OR analyzer NOT IN (SELECT value FROM json_each(?)))";
// Normal, mask and other linear textures look alike to a vision model; Unreal's own settings say what they are.
const channelMap = 'local:channel-map';
const doneBy = analyzers => JSON.stringify([...analyzers, channelMap]);
function channelMapLabel({ kind, source }) {
  const { srgb, compression } = JSON.parse(source);
  if (kind !== 'texture' || srgb !== false) return null;
  if (compression === 'TC_NORMALMAP') return { caption: 'A normal map.', tags: ['normal map'] };
  if (compression === 'TC_MASKS') return { caption: 'A packed mask map, such as roughness, metallic and occlusion.', tags: ['mask map', 'packed channels'] };
  return { caption: 'A linear data map, such as roughness, height or opacity.', tags: ['data map'] };
}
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
  const known = db.prepare('SELECT engine FROM fab_queue WHERE id = ?');
  db.exec('BEGIN IMMEDIATE');
  try {
    // A pack whose Fab build changed is only reported; queue-restage exports it again.
    const updated = entries.flatMap(([id, title, , engine]) => {
      const row = known.get(id);
      return row && engine && row.engine !== engine ? [{ listingId: id, title, from: row.engine, to: engine }] : [];
    });
    const added = entries.reduce((n, entry) => n + add.run(...entry).changes, 0);
    db.exec('COMMIT');
    return { added, unchanged: entries.length - added, updated };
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
  const list = doneBy(analyzers);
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
  const stageable = packs.filter(pack => pack.state !== 'listing-only');
  const summary = { packs: stageable.length, indexed: stageable.filter(pack => pack.state === 'evicted').length,
    failed: stageable.filter(pack => pack.error).length, listingOnly: packs.length - stageable.length,
    assets: packs.reduce((n, pack) => n + pack.assets, 0),
    labeled: packs.reduce((n, pack) => n + pack.analyzed + pack.unusable, 0),
    toLabel: db.prepare(`SELECT count(*) AS n FROM assets a JOIN fab_queue q ON q.id = a.pack WHERE ${pending}`).get(list).n };
  return { summary, vision, packs };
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
      const worker = exec(options.worker, [JSON.stringify(request)], { cwd: workspace, signal: options.signal, timeout: 2 * 3600_000,
        env: { ...process.env, ASSET_BROWSER_UNREAL_PORT: String(options.port) } });
      // The worker's progress lines, such as download speed and export time, join the import's log.
      createInterface({ input: worker.child.stderr }).on('line', line => { if (line.startsWith('progress: ')) log(line.slice(10)); });
      try { await worker; }
      catch (error) {
        if (error.code !== startOver) throw error;
        rmSync(workspace, { recursive: true, force: true });
        db.prepare("UPDATE fab_queue SET state = 'listed', workspace = NULL WHERE id = ?").run(row.id);
        return stagePack(db, { ...row, state: 'listed', workspace: null }, options);
      }
    }
    await importStage(db, options.previewDir, row, workspace);
  }
  verifyRetained(db, options.previewDir, row.id);
  db.prepare("UPDATE fab_queue SET state = 'indexed', error = NULL WHERE id = ?").run(row.id);
  rmSync(workspace, { recursive: true, force: true });
  db.prepare("UPDATE fab_queue SET state = 'evicted', workspace = NULL, error = NULL WHERE id = ?").run(row.id);
}

// Picks up to six unclaimed previews for one lane. Previews another configured analyzer already labeled are copied, and
// channel maps are labeled locally, not sent again.
function claimBatch(db, analyzers, claimed) {
  const list = doneBy(analyzers);
  const assets = db.prepare(`SELECT a.* FROM assets a JOIN fab_queue q ON q.id = a.pack
    WHERE ${pending} AND q.state IN ('indexed','evicted') AND a.previewKey NOT IN (SELECT value FROM json_each(?))
    ORDER BY q.rowid, a.path LIMIT 6`).all(list, JSON.stringify([...claimed]));
  const cached = db.prepare(`SELECT analyzer, caption, tags FROM assets WHERE kind = ? AND previewKey = ?
    AND analyzer IN (SELECT value FROM json_each(?)) LIMIT 1`);
  const groups = new Map();
  for (const asset of assets) {
    const local = channelMapLabel(asset);
    if (local) { saveAnalyses(db, channelMap, [{ asset, ...local }]); continue; }
    const prior = cached.get(asset.kind, asset.previewKey, list);
    if (prior) saveAnalyses(db, prior.analyzer, [{ asset, caption: prior.caption, tags: JSON.parse(prior.tags) }]);
    else if (!groups.has(asset.previewKey)) groups.set(asset.previewKey, [asset]);
    else groups.get(asset.previewKey).push(asset);
  }
  for (const key of groups.keys()) claimed.add(key);
  return { reused: assets.length > 0 && !groups.size, groups: [...groups.values()] };
}

// One scratch editor at a time: the import and adding to a project both hold this lock while they may start one.
// SQLite releases it even if the process is killed. Catalog reads remain available.
export function editorLock(file) {
  const lock = new DatabaseSync(`${realpathSync(file)}.queue-lock`);
  try { lock.exec('BEGIN IMMEDIATE'); }
  catch (error) {
    lock.close();
    if (error.errcode === 5) throw new Error('The import or an add to a project is already using the scratch editor');
    throw error;
  }
  return lock;
}

const minutes = ms => `${Math.floor(ms / 60_000)}m${String(Math.round(ms / 1000) % 60).padStart(2, '0')}s`;
// A run also appends its log next to the catalog, so a night's numbers can be read the next day.
let logFile = null;
const log = message => {
  const line = `asset-browser: ${new Date().toTimeString().slice(0, 5)} ${message}`;
  console.error(line);
  if (logFile) appendFileSync(logFile, `${new Date().toISOString().slice(0, 10)} ${line}\n`);
};

const errorRetryMs = Number(process.env.ASSET_BROWSER_ERROR_RETRY_MS || 600_000);

export async function runQueue(db, file, { visions, limits = {}, usage, stageWorker, scratchRoot, cacheRoot, minFreeGib,
  backlog, noWait, retryVision, sync, editors = 1, signal }) {
  const lock = editorLock(file);
  let pace;
  logFile = `${file}.queue.log`;
  try {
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
    let synced;
    if (sync) {
      // The worker's inventory opens a short editor window to list the Fab library; new packs join the queue as listed.
      const { stdout } = await exec(options.worker, ['inventory', options.scratch, options.cache], { signal, maxBuffer: 64 * 1024 * 1024 });
      const { added, updated } = queueAdd(db, JSON.parse(stdout));
      synced = { added, updated };
      log(`${added} new packs in the Fab library${updated.length ? `, ${updated.length} updated on Fab (queue-restage exports them again)` : ''}`);
    }
    const analyzers = visions.map(vision => vision.analyzer);
    const list = doneBy(analyzers);
    const getPause = db.prepare('SELECT * FROM vision_pause WHERE analyzer = ?');
    const clearPause = db.prepare('DELETE FROM vision_pause WHERE analyzer = ?');
    // A pause without a reset time stopped its lane for that run; a new run tries again.
    db.prepare('DELETE FROM vision_pause WHERE resetAt IS NULL').run();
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
    // Every 10 minutes the log shows the labeling pace, the number to compare with staging's.
    let labeled = 0;
    const toLabel = db.prepare(`SELECT count(*) AS n FROM assets a JOIN fab_queue q ON q.id = a.pack WHERE ${pending}`);
    const providers = [...new Set(visions.map(vision => vision.provider))];
    pace = setInterval(async () => {
      const count = labeled;
      labeled = 0;
      const quota = await Promise.all(providers.map(async provider => {
        const windows = await usage?.(provider);
        return windows && `${provider} ${windows.map(window => `${window.name} ${Math.round(window.used)}%`).join(', ')}`;
      }));
      log(`labeled ${count} assets in the last 10 minutes, ${toLabel.get(list).n} waiting${quota.filter(Boolean).map(text => `; ${text}`).join('')}`);
    }, 600_000);
    const stage = async () => {
      const next = db.prepare(`SELECT * FROM fab_queue WHERE state IN ('listed','staging','indexed') AND id NOT IN (SELECT value FROM json_each(?))
        ORDER BY CASE state WHEN 'indexed' THEN 0 WHEN 'staging' THEN 1 ELSE 2 END, rowid LIMIT 1`);
      const left = db.prepare("SELECT count(*) AS n FROM fab_queue WHERE state IN ('listed','staging','indexed')");
      // Packs that failed in this run wait for the next one, keeping their workspace so a finished download is reused.
      const failed = [];
      const inFlight = new Set();
      let failedInARow = 0;
      const queued = db.prepare(`SELECT count(DISTINCT a.pack) AS count FROM assets a JOIN fab_queue q ON q.id = a.pack
        WHERE ${pending} AND q.state IN ('indexed','evicted')`);
      // Each slot runs its own scratch editor on its own MCP port, one pack at a time.
      const slot = async port => {
        while (staging !== 'failed') {
          signal.throwIfAborted();
          const row = next.get(JSON.stringify([...failed, ...inFlight]));
          if (!row) return;
          if (row.state === 'listed' && queued.get(list).count >= backlog) {
            if (!lanesRunning) { staging = 'backlog-full'; return; }
            await sleep(200, undefined, { signal });
            continue;
          }
          inFlight.add(row.id);
          try {
            log(`staging ${row.title} (${left.get().n - failed.length} packs left)`);
            const started = Date.now();
            await stagePack(db, row, { ...options, port });
            log(`staged ${row.title} in ${minutes(Date.now() - started)}`);
            failedInARow = 0;
          } catch (error) {
            signal.throwIfAborted();
            const message = String(error.stderr || error.message).trim().slice(0, 500);
            db.prepare('UPDATE fab_queue SET error = ? WHERE id = ?').run(message, row.id);
            log(`${row.title} failed: ${message}`);
            failed.push(row.id);
            // Several in a row point at the editor, the disk or the login rather than one pack.
            if (++failedInARow === 3) staging = 'failed';
          } finally { inFlight.delete(row.id); }
        }
      };
      const firstPort = Number(process.env.ASSET_BROWSER_UNREAL_PORT || 8016);
      try { await Promise.all(Array.from({ length: editors }, (_, i) => slot(firstPort + i))); }
      finally { stagingDone = true; }
    };
    const lane = async spec => {
      const { analyzer, provider } = spec;
      const { windows = Infinity, reserve, parallel = 1 } = limits[provider] ?? {};
      const label = labeler(spec, signal);
      // Shared by the lane's parallel batches: the 5-hour windows used up in this run (each wait for a reset ends one),
      // the wait in progress and the errors in a row.
      let windowsUsed = 0;
      let waiting = null;
      let errorsInARow = 0;
      const batches = async () => {
        while (vision[analyzer] !== 'paused') {
          signal.throwIfAborted();
          if (reserve !== undefined) {
            // The reserve holds in the 5-hour and the weekly window; the later reset wins. The weekly part shrinks as its
            // reset nears, so with hours left in the week the quota is used rather than kept for apps that have no time to use it.
            const kept = window => window.name === 'weekly' ? reserve * Math.min(1, (window.resetAt - Date.now()) / (7 * 86400_000)) : reserve;
            const full = (await usage(provider) ?? []).filter(window => window.resetAt > Date.now() && window.used >= 100 - kept(window));
            const window = full.sort((a, b) => b.resetAt - a.resetAt)[0];
            if (window) {
              db.prepare('INSERT OR REPLACE INTO vision_pause VALUES (?,?,?)').run(analyzer, window.resetAt,
                `${provider} is at ${Math.round(window.used)}% of its ${window.name} window, keeping ${Math.round(kept(window))}% for other apps`);
            }
          }
          const pause = getPause.get(analyzer);
          if (pause) {
            const delay = pause.resetAt - Date.now();
            if (delay > 0 || pause.resetAt === null) {
              if (!waiting) {
                // A weekly reset is days away, so the lane stops rather than sleeping through the run.
                if (pause.resetAt === null || noWait || delay > 5 * 3600_000 || ++windowsUsed >= windows) {
                  log(`${analyzer} stopped: ${pause.reason}`);
                  vision[analyzer] = 'paused';
                  return;
                }
                log(`${analyzer} waits until ${new Date(pause.resetAt).toTimeString().slice(0, 5)}: ${pause.reason}`);
                waiting = sleep(delay, undefined, { signal }).finally(() => { waiting = null; });
              }
              await waiting;
            }
            clearPause.run(analyzer);
            continue;
          }
          const { reused, groups } = claimBatch(db, analyzers, claimed);
          if (!groups.length) {
            if (reused) continue;
            // Another batch may fail and return its previews to the backlog.
            if (stagingDone && !claimed.size) return;
            await sleep(200, undefined, { signal });
            continue;
          }
          let retryIn = 0;
          try {
            const labels = await label(groups.map(([asset]) => join(previewDir, JSON.parse(asset.previews)[0])), groups.map(([asset]) => asset.kind));
            labeled += saveAnalyses(db, analyzer, groups.flatMap((group, i) => group.map(asset => ({ asset, ...labels[i] }))));
            errorsInARow = 0;
          } catch (error) {
            signal.throwIfAborted();
            // Another failure may be a dropped connection, so it waits ten minutes; the third in a row stops the lane.
            if (!(error instanceof UsageLimit) && ++errorsInARow < 3) {
              log(`${analyzer} retries in 10 minutes: ${error.message}`);
              retryIn = errorRetryMs;
            } else {
              db.prepare('INSERT OR REPLACE INTO vision_pause VALUES (?,?,?)').run(analyzer,
                error instanceof UsageLimit ? error.resetAt : null, error.message);
            }
          } finally {
            for (const [asset] of groups) claimed.delete(asset.previewKey);
          }
          if (retryIn) { await sleep(retryIn, undefined, { signal }); continue; }
          await embedNew();
        }
      };
      try { await Promise.all(Array.from({ length: parallel }, batches)); }
      finally { lanesRunning--; }
    };
    const results = await Promise.allSettled([options ? stage() : Promise.resolve(), ...visions.map(lane)]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    await embedNew();
    return { ...(synced && { synced }), staging, lanes: vision, ...queueStatus(db, analyzers) };
  } finally { clearInterval(pace); logFile = null; lock.close(); }
}
