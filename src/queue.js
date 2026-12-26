import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { embedAssets, ingest, saveAnalyses, workRevision } from './catalog.js';
import { hearSounds } from './sounds.js';
import { folders, scanFolders } from './folders.js';
import { pending, redo, redoneFirst, scanStepStates, stateOf, steps as allSteps } from './steps.js';
import { loadEmbedder } from './embeddings.js';
import { UsageLimit, labelInput, labeler } from './labelers.js';
import { nativePath, workerCommand } from './windows.js';
import { discardRetainedPack } from './retained-packs.js';
import { followPack, packLeft, packsLeft, stepLeft } from './import-time.js';
import { contentsOf, initPackTimes, logPackTime, packEstimates } from './pack-times.js';

const exec = promisify(execFile);
const bundledWorker = fileURLToPath(new URL('../unreal/fab-windows.mjs', import.meta.url));
const gib = 1024 ** 3;
// The worker's exit code for a workspace it can't finish, such as a download whose editor was closed.
const startOver = 75;
const toLabel = pending('label');
// A Fab pack's assets are labeled once it is in the catalog; assets from a folder source have no queue entry.
const labelable = `LEFT JOIN fab_queue q ON q.id = a.pack WHERE (q.id IS NULL OR q.state IN ('indexed','imported')) AND ${toLabel}`;
// Normal, mask and other linear textures look alike to a vision model; Unreal's own settings say what they are.
const channelMap = 'local:channel-map';
function channelMapLabel({ kind, source }) {
  const { srgb, compression } = JSON.parse(source);
  if (kind !== 'texture' || srgb !== false) return null;
  if (compression === 'TC_NORMALMAP') return { caption: 'A normal map.', tags: ['normal map'] };
  if (compression === 'TC_MASKS') return { caption: 'A packed mask map, such as roughness, metallic and occlusion.', tags: ['mask map', 'packed channels'] };
  return { caption: 'A linear data map, such as roughness, height or opacity.', tags: ['data map'] };
}
const nonempty = value => typeof value === 'string' && value.trim() !== '';

// Fab says nothing about a pack's contents before a download, so the next one goes by the size of its files and its
// assets of each kind in the last import.
const packSize = 'estimatedBytes = coalesce((SELECT sum(bytes) FROM packages WHERE pack = fab_queue.id), 0)';
const packKinds = `kinds = (SELECT json_group_object(kind, n) FROM
  (SELECT kind, count(*) AS n FROM assets WHERE pack = fab_queue.id GROUP BY kind))`;

export function initQueue(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS fab_queue (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL, engine TEXT NOT NULL,
    estimatedBytes INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'listed', workspace TEXT, error TEXT, kinds TEXT
  );
  CREATE TABLE IF NOT EXISTS vision_pause (analyzer TEXT PRIMARY KEY, resetAt INTEGER, reason TEXT NOT NULL);
  -- engine is the Unreal build a pack installs, such as UE_5.7, or the model format of a pack without one, such as fbx.
  -- A pack's states: listing-only (not an Unreal asset pack), listed, staging (downloading and exporting into a workspace),
  -- indexed (in the catalog, workspace still on disk), imported (workspace removed), unavailable (Fab no longer has it),
  -- crashed (crashed Unreal on export) and skipped (left out from the page). packPhase names them for the page.
  -- Catalogs before imported said evicted.
  UPDATE fab_queue SET state = 'imported' WHERE state = 'evicted';
  -- Catalogs before kept no size of an imported pack.
  UPDATE fab_queue SET ${packSize} WHERE estimatedBytes = 0 AND state = 'imported';`);
  // The lock keeps two processes opening an older catalog at once from both adding the column.
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('PRAGMA table_info(fab_queue)').all().some(column => column.name === 'kinds')) {
      db.exec(`ALTER TABLE fab_queue ADD COLUMN kinds TEXT; UPDATE fab_queue SET ${packKinds} WHERE state = 'imported'`);
    }
    initPackTimes(db);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function queueAdd(db, inventory) {
  if (!Array.isArray(inventory)) throw new Error('Inventory must be an array of Fab listings');
  const entries = inventory.map(({ listingId, title, fabUrl, engineVersion = '', estimatedBytes = 0, reason = '' } = {}) => {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(listingId ?? '') || !nonempty(title)
      || fabUrl !== `https://www.fab.com/listings/${listingId}` || (engineVersion !== '' && !/^(UE_\d+\.\d+|fbx|glb|gltf|converted-files)$/.test(engineVersion))
      || !Number.isSafeInteger(estimatedBytes) || estimatedBytes < 0 || typeof reason !== 'string') throw new Error('Invalid Fab inventory entry');
    return [listingId.toLowerCase(), title, fabUrl, engineVersion, estimatedBytes,
      engineVersion ? 'listed' : 'listing-only', engineVersion ? null : (reason || 'No supported Unreal asset-pack option')];
  });
  const add = db.prepare(`INSERT INTO fab_queue(id,title,url,engine,estimatedBytes,state,error) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(id) DO NOTHING`);
  const known = db.prepare('SELECT engine, state FROM fab_queue WHERE id = ?');
  // A pack that was waiting or already imported is exported again from the new build, and one that had no build it could
  // use joins the queue; one staging now finishes the old one.
  const restage = db.prepare(`UPDATE fab_queue SET engine = ?, state = 'listed', error = CASE state WHEN 'listing-only' THEN NULL ELSE error END
    WHERE id = ? AND state IN ('listed', 'imported', 'listing-only')`);
  db.exec('BEGIN IMMEDIATE');
  try {
    const updated = entries.flatMap(([id, title, , engine]) => {
      const row = known.get(id);
      if (!row || !engine || row.engine === engine) return [];
      return [{ listingId: id, title, from: row.engine, to: engine, restaged: restage.run(engine, id).changes > 0 }];
    });
    const added = entries.reduce((n, entry) => n + add.run(...entry).changes, 0);
    db.exec('COMMIT');
    return { added, unchanged: entries.length - added, updated };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Does a step again for every asset, or one pack's; stage downloads and exports imported packs again.
export function redoStep(db, step, pack = null) {
  if (pack) db.prepare('INSERT OR REPLACE INTO redone_packs VALUES (?, ?)').run(pack, Date.now());
  if (step !== 'stage') return redo(db, step, pack);
  const ids = pack ? [pack] : db.prepare("SELECT id FROM fab_queue WHERE state = 'imported'").all().map(row => row.id);
  return queueRestage(db, ids).restaged;
}

// Puts imported packs back in line, so import downloads and exports them again with the current exporter. A pack that
// crashed Unreal tries its export again, from the download it kept.
export function queueRestage(db, ids) {
  const relist = db.prepare(`UPDATE fab_queue SET state = CASE state WHEN 'crashed' THEN 'staging' ELSE 'listed' END, error = NULL
    WHERE id = ? AND state IN ('imported', 'crashed')`);
  const restaged = ids.reduce((n, id) => n + relist.run(id.toLowerCase()).changes, 0);
  return { restaged, unchanged: ids.length - restaged };
}

// The state the page shows. The database keeps a pack's error and workspace apart from its state, so a failed pack is
// still listed or staging, and one staging may be interrupted; which ones an editor works on now only the run knows.
const phases = { imported: 'imported', 'listing-only': 'unsupported', unavailable: 'left-out', crashed: 'left-out', skipped: 'left-out' };
export const packPhase = ({ state, error }) => phases[state] ?? (error ? 'retry' : state === 'listed' ? 'waiting' : 'interrupted');

const queued = "state IN ('listed','staging','indexed')";
// The order import takes packs in: failed ones last, a pack put first from the page before the rest, then the ones it was
// in the middle of, then the library's order.
const queueOrder = `error IS NOT NULL, ${redoneFirst('fab_queue.id')}, CASE state WHEN 'indexed' THEN 0 WHEN 'staging' THEN 1 ELSE 2 END, rowid`;

// Every Fab pack and its phase, those in line first and in the order import takes them.
export function packQueue(db) {
  const estimate = packEstimates(db);
  return db.prepare(`SELECT id, title, url, state, error, workspace, estimatedBytes, kinds FROM fab_queue ORDER BY ${queued} DESC, ${queueOrder}`).all()
    .map(row => ({ id: row.id, title: row.title, fabUrl: row.url, phase: packPhase(row), error: row.error, bytes: row.estimatedBytes || null, kept: Boolean(row.workspace),
      ...(!['imported', 'listing-only'].includes(row.state) && { stage: stageOf(row) }),
      ...(packPhase(row) === 'waiting' && { usual: estimate('seconds', contentsOf(row)) }) }));
}

// Puts a pack first in line. One that failed or was left out tries again, from the files it kept.
export function queueFirst(db, id) {
  const moved = db.prepare(`UPDATE fab_queue SET error = NULL, state = CASE WHEN ${queued} THEN state
    WHEN workspace IS NULL THEN 'listed' ELSE 'staging' END WHERE id = ? AND state NOT IN ('imported', 'listing-only')`).run(id).changes;
  if (!moved) throw new Error('That pack is not waiting to import');
  db.prepare('INSERT OR REPLACE INTO redone_packs VALUES (?, ?)').run(id, Date.now());
}

// Puts a waiting pack at index among the waiting packs no editor has, pinning it and those before it in that order.
export function queueMove(db, id, index, busy) {
  const line = db.prepare(`SELECT id FROM fab_queue WHERE ${queued} AND error IS NULL ORDER BY ${queueOrder}`).all()
    .map(row => row.id).filter(each => !busy.has(each));
  const from = line.indexOf(id);
  if (from < 0) throw new Error('That pack is not waiting to import');
  line.splice(from, 1);
  line.splice(index, 0, id);
  const pin = db.prepare('INSERT OR REPLACE INTO redone_packs VALUES (?, ?)');
  const now = Date.now();
  line.slice(0, index + 1).forEach((each, i) => pin.run(each, now - i));
}

// Takes a pack out of line until it is put first again. Its error and the files it kept stay.
export function queueSkip(db, id) {
  if (!db.prepare("UPDATE fab_queue SET state = 'skipped' WHERE id = ? AND state IN ('listed', 'staging')").run(id).changes) {
    throw new Error('Only a pack waiting to import can be left out');
  }
}

// Deletes the download and export a pack kept in scratch, so its next try starts over.
export function queueDiscard(db, id, scratchRoot) {
  const row = db.prepare("SELECT workspace FROM fab_queue WHERE id = ? AND workspace IS NOT NULL AND state <> 'indexed'").get(id);
  if (!row) throw new Error('That pack keeps no files in scratch');
  const workspace = nativePath(row.workspace);
  checkWorkspace(realpathSync(scratchRoot), id, workspace);
  rmSync(workspace, { recursive: true, force: true });
  db.prepare("UPDATE fab_queue SET workspace = NULL, state = CASE state WHEN 'staging' THEN 'listed' ELSE state END WHERE id = ?").run(id);
}

// The step a pack not yet imported is at: a pack in the catalog's hands, or else what its workspace shows.
const stageOf = row => row.state === 'indexed' ? { step: 'importing' }
  : row.workspace ? stageProgress(row.workspace) : { step: 'downloading' };

// How far a pack being staged has come, from the files the worker leaves in its workspace as it goes.
function stageProgress(workspace) {
  const at = name => join(nativePath(workspace), name);
  if (existsSync(at('manifest.json'))) return { step: 'importing' };
  if (!existsSync(at('download-complete'))) return { step: 'downloading' };
  // export_catalog's journal: a line per finished asset, each with the pack's total; the last may be cut off mid-write.
  let journal;
  try { journal = readFileSync(at('exported-done.jsonl'), 'utf8'); }
  catch (error) {
    // The importer may publish a manifest or remove the workspace while a report is reading it.
    if (error.code !== 'ENOENT') throw error;
    return { step: existsSync(at('manifest.json')) ? 'importing' : 'exporting' };
  }
  const total = Number(/"total": (\d+)/.exec(journal)?.[1]);
  return total ? { step: 'exporting', exported: journal.split('\n').length - 1, total } : { step: 'exporting' };
}

export function queueStatus(db, analyzers, embedder) {
  const stepNames = Object.keys(allSteps);
  const packs = db.prepare(`SELECT id AS listingId, title, url AS fabUrl, engine AS engineVersion,
    state, workspace, error, nullif(estimatedBytes, 0) AS bytes FROM fab_queue ORDER BY rowid`).all()
    .map(row => ({ ...row, assets: 0, withPreviews: 0, mediaBytes: 0, analyzed: 0, unusable: 0 }));
  const packById = new Map(packs.map(pack => [pack.listingId, pack]));
  const analyzedBy = new Map();
  const byPack = {};
  let toLabelCount = 0;
  scanStepStates(db, embedder, (row, states, mediaBytes) => {
    const counts = byPack[row.pack] ??= Object.fromEntries(stepNames.map(step => [step, {}]));
    for (const step of stepNames) counts[step][states[step]] = (counts[step][states[step]] ?? 0) + 1;
    const pack = packById.get(row.pack);
    if (pack) {
      pack.assets++;
      if (row.previewKey !== '') pack.withPreviews++;
      pack.mediaBytes += mediaBytes;
      if (states.label === 'done') {
        if (row.caption !== '') pack.analyzed++;
        else pack.unusable++;
      }
    }
    if (row.analyzer && row.caption !== '') analyzedBy.set(row.analyzer, (analyzedBy.get(row.analyzer) ?? 0) + 1);
    if ((!pack || pack.state === 'indexed' || pack.state === 'imported')
      && (states.label === 'missing' || states.label === 'stale')) toLabelCount++;
  });
  const pauseStmt = db.prepare('SELECT resetAt, reason FROM vision_pause WHERE analyzer = ?');
  const vision = analyzers.map(analyzer => ({ analyzer,
    analyzed: analyzedBy.get(analyzer) ?? 0,
    pause: pauseStmt.get(analyzer) ?? null }));
  for (const pack of packs) {
    pack.phase = packPhase(pack);
    pack.steps = byPack[pack.listingId] ?? {};
    if (pack.state === 'staging' && pack.workspace) pack.stage = stageProgress(pack.workspace);
  }
  const steps = {};
  for (const counts of Object.values(byPack)) {
    for (const [step, states] of Object.entries(counts)) {
      for (const [state, n] of Object.entries(states)) (steps[step] ??= {})[state] = (steps[step][state] ?? 0) + n;
    }
  }
  // A folder's packs are the folder itself, for its loose files, and its subfolders.
  const sources = folders(db).map(folder => ({ ...folder, packs: Object.keys(byPack)
    .filter(pack => pack === folder.path || pack.startsWith(`${folder.path}/`)).sort()
    .map(pack => ({ pack, title: pack === folder.path ? pack.split(/[\\/]/).at(-1) : pack.slice(folder.path.length + 1),
      assets: Object.values(byPack[pack].render).reduce((n, count) => n + count, 0), steps: byPack[pack] })) }));
  const stageable = packs.filter(pack => pack.state !== 'listing-only');
  const summary = { packs: stageable.length, imported: stageable.filter(pack => pack.state === 'imported').length,
    failed: stageable.filter(pack => pack.phase === 'retry').length, listingOnly: packs.length - stageable.length,
    assets: packs.reduce((n, pack) => n + pack.assets, 0),
    labeled: packs.reduce((n, pack) => n + pack.analyzed + pack.unusable, 0),
    toLabel: toLabelCount };
  return { summary, steps, vision, packs, folders: sources };
}

export function contained(root, path) {
  const part = relative(root, path);
  return part !== '..' && !part.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(part);
}

// A full disk isn't the pack's or the editor's fault, so the editor waits for space instead of failing packs.
class NoSpace extends Error {}

export function checkSpace({ scratch, cache, minFree }, estimatedBytes) {
  const required = Math.max(minFree, estimatedBytes);
  const shared = statSync(scratch).dev === statSync(cache).dev;
  for (const path of shared ? [scratch] : [scratch, cache]) {
    const { bavail, bsize } = statfsSync(path, { bigint: true });
    const budget = BigInt(required) * (shared ? 2n : 1n);
    if (bavail * bsize < budget) throw new NoSpace(`Not enough free space at ${path}; need ${Number(budget) / gib} GiB`);
  }
}

async function importStage(db, previewDir, row, workspace, onStatus) {
  onStatus('checking export');
  const file = realpathSync(join(workspace, 'manifest.json'));
  if (!contained(workspace, file)) throw new Error('Stage manifest is outside its workspace');
  const { unrealVersion, fabNoAI, assets, packages } = JSON.parse(readFileSync(file, 'utf8'));
  if (!nonempty(unrealVersion) || !Array.isArray(assets) || !assets.length) throw new Error('Stage manifest needs unrealVersion and a nonempty asset inventory');
  let missing = 0;
  for (const asset of assets) {
    if (!asset?.path?.startsWith('/Game/')) throw new Error('Expected an asset path under /Game/');
    // Unreal can report an export as done and write no file; the asset stays, without that full preview.
    const media = (asset.media ?? []).filter(entry => existsSync(resolve(dirname(file), entry.file)));
    missing += (asset.media ?? []).length - media.length;
    asset.media = media;
    for (const path of [...asset.previews ?? [], ...(asset.media ?? []).map(entry => entry.file)]) {
      if (!contained(workspace, realpathSync(resolve(dirname(file), path)))) throw new Error('Stage preview is outside its workspace');
    }
    asset.metadata = { ...asset.metadata, fabListingId: row.id, fabTitle: row.title, fabUrl: row.url,
      fabEngineVersion: row.engine, unrealVersion, ...(typeof fabNoAI === 'boolean' && { fabNoAI }) };
  }
  onStatus('copying previews', `${assets.length} assets`);
  if (missing) log(`${row.title}: ${missing} exported files are missing, those assets have no full preview`);
  const staged = join(workspace, 'catalog-input.json');
  // Don't follow a worker-created file or symlink when writing the catalog input.
  rmSync(staged, { force: true });
  const normalized = assets.map(asset => ({ ...asset, previews: (asset.previews ?? []).map(path => resolve(dirname(file), path)),
    media: (asset.media ?? []).map(entry => ({ ...entry, file: resolve(dirname(file), entry.file) })) }));
  writeFileSync(staged, JSON.stringify({ pack: row.id, assets: normalized, packages }), { flag: 'wx' });
  const { indexed } = await ingest(db, staged, previewDir, onStatus);
  if (indexed !== assets.length) throw new Error('Retained asset count differs from staged inventory');
}

async function verifyRetained(db, previewDir, listingId) {
  const retained = db.prepare('SELECT previews, media FROM assets WHERE pack = ?').all(listingId);
  if (!retained.length) throw new Error('No retained asset inventory');
  const names = [...new Set(retained.flatMap(asset => [...JSON.parse(asset.previews), ...JSON.parse(asset.media).map(entry => entry.file)]))];
  const queue = names.values();
  await Promise.all(Array.from({ length: Math.min(16, names.length) }, async () => {
    for (const name of queue) {
      const hash = createHash('sha256').update(await readFile(join(previewDir, name))).digest('hex');
      if (hash !== name.split('.')[0]) throw new Error(`Retained preview failed verification: ${name}`);
    }
  }));
}

// What a worker said when it failed, without its progress.
const messageOf = error => String(error.stderr || error.message).split('\n').filter(line => !/^(status|progress): /.test(line))
  .join('\n').trim().slice(0, 500);

// Runs the stage worker until it ends or signal stops it. Ours closes its editor first when its input ends, which also
// works on Windows, where a signal would kill it and leave Unreal open.
function startWorker(worker, args, { signal, env, ...options }) {
  signal?.throwIfAborted();
  const bundled = realpathSync(worker) === realpathSync(bundledWorker);
  const running = exec(...workerCommand(worker, args), { ...options, env: { ...process.env, ...env, ...(bundled && { SUPPLYDROP_FETCH_PARENT: '1' }) } });
  let kill;
  const stop = () => {
    if (!bundled) return running.child.kill();
    running.child.stdin.on('error', () => {}).end();
    kill = setTimeout(() => running.child.kill('SIGKILL'), 60_000).unref();
  };
  signal?.addEventListener('abort', stop, { once: true });
  const over = () => { signal?.removeEventListener('abort', stop); clearTimeout(kill); };
  running.then(over, over);
  return running;
}

export async function runStageWorker(row, workspace, options, extra = {}) {
  checkSpace(options, 0);
  const request = { listingId: row.id, title: row.title, fabUrl: row.url, engineVersion: row.engine,
    workspace, cacheRoot: options.cache, manifest: join(workspace, 'manifest.json'), ...extra };
  // Room for the worker's 90 minute download and 90 minute export.
  const worker = startWorker(options.worker, [JSON.stringify(request)], { cwd: workspace, signal: options.signal, timeout: 4 * 3600_000,
    env: { SUPPLYDROP_UNREAL_PORT: String(options.port) } });
  createInterface({ input: worker.child.stderr }).on('line', line => {
    if (line.startsWith('progress: ')) (options.log ?? log)(line.slice(10));
    else if (line.startsWith('status: ')) {
      const text = line.slice(8);
      const comma = text.indexOf(', ');
      options.onStatus(...(comma === -1 ? [text] : [text.slice(0, comma), text.slice(comma + 2)]));
    }
  });
  await worker;
}

// Downloads and exports a pack in a scratch editor, unless an earlier run did; resolves the workspace to import from.
async function exportPack(db, row, options) {
  let workspace = row.workspace && nativePath(row.workspace);
  if (!workspace) {
    checkSpace(options, row.estimatedBytes);
    workspace = mkdtempSync(join(options.scratch, `pack-${row.id}-`));
    db.prepare("UPDATE fab_queue SET state = 'staging', workspace = ?, error = NULL WHERE id = ?").run(workspace, row.id);
  }
  checkWorkspace(options.scratch, row.id, workspace);
  if (row.state !== 'indexed') {
    if (!existsSync(join(workspace, 'manifest.json'))) {
      try { await runStageWorker(row, workspace, options); }
      catch (error) {
        if (error.code !== startOver) throw error;
        rmSync(workspace, { recursive: true, force: true });
        db.prepare("UPDATE fab_queue SET state = 'listed', workspace = NULL WHERE id = ?").run(row.id);
        return exportPack(db, { ...row, state: 'listed', workspace: null }, options);
      }
    }
  }
  return workspace;
}

// A pack's workspace is its own folder right in scratch, never a link elsewhere, so deleting it deletes nothing else.
function checkWorkspace(scratch, id, workspace) {
  if (dirname(workspace) !== scratch || !basename(workspace).startsWith(`pack-${id}-`)
    || (existsSync(workspace) && realpathSync(workspace) !== workspace)) throw new Error(`Unsafe or changed workspace: ${workspace}`);
}

// Brings an exported pack into the catalog and frees its workspace. It needs no editor, so the editor's slot goes on
// with the next pack meanwhile.
async function importPack(db, row, workspace, options) {
  const started = Date.now();
  let phase;
  let changedAt = started;
  const timings = [];
  const progress = (step, detail) => {
    if (step !== phase) {
      const now = Date.now();
      if (phase) timings.push(`${phase} ${minutes(now - changedAt)}`);
      changedAt = now;
      phase = step;
    }
    options.onStatus(step, detail);
  };
  if (row.state !== 'indexed') await importStage(db, options.previewDir, row, workspace, progress);
  discardRetainedPack(db, options.scratch, row.id, { staleOnly: true });
  progress('verifying retained files');
  await verifyRetained(db, options.previewDir, row.id);
  if (row.state !== 'indexed') {
    timings.push(`verification ${minutes(Date.now() - changedAt)}`);
    log(`imported ${row.title} in ${minutes(Date.now() - started)} (${timings.join(', ')})`);
  }
  progress('clearing scratch');
  db.prepare("UPDATE fab_queue SET state = 'indexed', error = NULL WHERE id = ?").run(row.id);
  await rm(workspace, { recursive: true, force: true });
  db.prepare(`UPDATE fab_queue SET state = 'imported', workspace = NULL, error = NULL, ${packSize}, ${packKinds} WHERE id = ?`).run(row.id);
}

// Picks up to six unclaimed previews for one lane, from a redone pack or else the pack with the fewest left, so packs finish one by one. Previews another analyzer already labeled are copied, and
// channel maps are labeled locally, not sent again. While renders run, an asset waits for its render, which may become
// the picture to label.
function claimBatch(db, claimed, rendering) {
  const assets = db.prepare(`SELECT a.* FROM assets a ${labelable}
    ${rendering ? `AND ${stateOf('render')} NOT IN ('missing', 'stale')` : ''} AND a.previewKey NOT IN (SELECT value FROM json_each(?))
    ORDER BY ${redoneFirst('a.pack')}, count(*) OVER (PARTITION BY a.pack), a.pack, a.path LIMIT 6`).all(JSON.stringify([...claimed]));
  const cached = db.prepare(`SELECT analyzer, caption, tags FROM assets WHERE kind = ? AND previewKey = ?
    AND analyzer IS NOT NULL LIMIT 1`);
  const groups = new Map();
  for (const asset of assets) {
    const local = channelMapLabel(asset);
    if (local) { saveAnalyses(db, channelMap, [{ asset, ...local }]); continue; }
    const prior = cached.get(asset.kind, asset.previewKey);
    if (prior) saveAnalyses(db, prior.analyzer, [{ asset, caption: prior.caption, tags: JSON.parse(prior.tags) }]);
    else if (!groups.has(asset.previewKey)) groups.set(asset.previewKey, [asset]);
    else groups.get(asset.previewKey).push(asset);
  }
  for (const key of groups.keys()) claimed.add(key);
  return { reused: assets.length > 0 && !groups.size, groups: [...groups.values()] };
}

// One scratch editor at a time: the import and adding to a project both hold this lock while they may start one.
// SQLite releases it even if the process is killed. Catalog reads remain available.
export function editorLock(file, { skipBusy = false } = {}) {
  const path = `${realpathSync(file)}.queue-lock`;
  const owner = `${path}.owner`;
  const lock = new DatabaseSync(path);
  try { lock.exec('BEGIN IMMEDIATE'); }
  catch (error) {
    lock.close();
    if (error.errcode !== 5) throw error;
    if (skipBusy) return null;
    let holder;
    try { holder = readFileSync(owner, 'utf8'); }
    catch (readError) { if (readError.code !== 'ENOENT') throw readError; }
    throw new Error(`The import or an add to a project is already using the scratch editor${holder ? ` (${holder})` : ''}`);
  }
  try {
    const pending = `${owner}.part`;
    writeFileSync(pending, `PID ${process.pid}: ${process.argv.slice(1).join(' ')}`);
    renameSync(pending, owner);
  } catch (error) {
    lock.close();
    throw error;
  }
  return { close() {
    try { rmSync(owner, { force: true }); }
    finally { lock.close(); }
  } };
}

const minutes = ms => `${Math.floor(ms / 60_000)}m${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}s`;
const packLine = (pack, now) => `${pack.title}: ${pack.step}${pack.detail ? `, ${pack.detail}` : ''} (${minutes(now - pack.phaseStarted)} in this phase)`;
// A run also appends its log next to the catalog, so a night's numbers can be read the next day.
let logFile = null;
// On a terminal the run keeps a live status block below its log, redrawn in place.
let statusLines = null;
let drawn = 0;
// A run started from the page also hands each log line to it.
let logListener = null;
const erase = () => { if (drawn) process.stderr.write(`\x1b[${drawn}F\x1b[J`); drawn = 0; };
const draw = () => {
  if (!statusLines) return;
  const lines = statusLines();
  erase();
  // Without line wrap the terminal cuts a long line at its edge, so each line takes one row and erase finds the top again.
  process.stderr.write(`\x1b[?7l${lines.join('\n')}\n\x1b[?7h`);
  drawn = lines.length;
};
const log = message => {
  const line = `supplydrop: ${new Date().toTimeString().slice(0, 5)} ${message}`;
  erase();
  console.error(line);
  draw();
  if (logFile) appendFileSync(logFile, `${new Date().toISOString().slice(0, 10)} ${line}\n`);
  logListener?.(line);
};
const duration = ms => ms < 90 * 60_000 ? `${Math.ceil(ms / 60_000)} minutes` : `${(ms / 3600_000).toFixed(1)} hours`;
const clock = time => new Date(time).toTimeString().slice(0, 5);

const errorRetryMs = Number(process.env.SUPPLYDROP_ERROR_RETRY_MS || 600_000);

export function stagePaths(file, { stageWorker, scratchRoot, cacheRoot, minFreeGib, signal }) {
  if (!stageWorker || !scratchRoot || !cacheRoot) throw new Error('Staging requires --stage-worker, --scratch and --cache');
  const worker = realpathSync(resolve(stageWorker));
  mkdirSync(scratchRoot, { recursive: true });
  const scratch = realpathSync(scratchRoot);
  const cache = realpathSync(cacheRoot);
  const previewDir = `${file}.previews`;
  if ([realpathSync(file), previewDir, ...(existsSync(previewDir) ? [realpathSync(previewDir)] : []), cache, worker]
    .some(path => contained(scratch, path))) throw new Error('Catalog, previews, cache and worker must be outside scratch');
  return { worker, scratch, cache, previewDir, minFree: minFreeGib * gib, signal };
}

// sync looks for new packs in the Fab library first, and listOnly ends there. only is a set of the packs to download,
// instead of every one in line. agents is a signal that ends the describing, and nothing else.
export async function runQueue(db, file, { visions, limits = {}, usage, stageWorker, scratchRoot, cacheRoot, minFreeGib,
  noWait, retryVision, sync, listOnly, only, editors = 1, executablePath, signal, agents, onLog, onStatus, busy = new Set() }) {
  const lock = editorLock(file);
  let pace;
  let ticker;
  logFile = `${file}.queue.log`;
  logListener = onLog ?? null;
  try {
    const previewDir = `${file}.previews`;
    let options;
    if (stageWorker) options = stagePaths(file, { stageWorker, scratchRoot, cacheRoot, minFreeGib, signal });
    let synced;
    if (sync) {
      const checking = () => onStatus?.({ lines: ['Fab: checking your library for new and updated packs'], fab: 'checking' });
      checking();
      ticker = setInterval(checking, 1000);
      // The worker's inventory opens a short editor window to list the Fab library; new packs join the queue as listed.
      const { stdout } = await startWorker(options.worker, ['inventory', options.scratch, options.cache], { signal, maxBuffer: 64 * 1024 * 1024 })
        .catch(error => { throw new Error(messageOf(error)); }).finally(() => clearInterval(ticker));
      const { added, updated } = queueAdd(db, JSON.parse(stdout));
      for (const { listingId, restaged } of updated) {
        if (restaged) discardRetainedPack(db, options.scratch, listingId, { staleOnly: true });
      }
      synced = { added, updated };
      log(`${added} new packs in the Fab library${updated.length ? `, ${updated.length} updated on Fab and exported again` : ''}`);
      if (listOnly) return { synced };
    }
    const analyzers = visions.map(vision => vision.analyzer);
    if (!visions.length) log('labeling is off: "vision" in the settings file names no provider');
    const getPause = db.prepare('SELECT * FROM vision_pause WHERE analyzer = ?');
    const clearPause = db.prepare('DELETE FROM vision_pause WHERE analyzer = ?');
    // A pause without a reset time stopped its lane for that run; a new run tries again.
    db.prepare('DELETE FROM vision_pause WHERE resetAt IS NULL').run();
    if (retryVision) for (const analyzer of analyzers) clearPause.run(analyzer);
    const embedder = await loadEmbedder();
    let embedding = null;
    let embedded = 0;
    // Lanes share one embedding pass at a time, so new labels become searchable by meaning during long runs.
    const embedNew = () => embedding ??= embedAssets(db, embedder)
      .then(done => { embedded += done.embedded; }).finally(() => { embedding = null; });
    // Previews a lane is labeling right now; lanes run in this process, so a restart releases them.
    const claimed = new Set();
    // Staging and the folder scan bring in assets; lanes wait for more until both end.
    let stagingDone = false;
    let rendering = true;
    const rendered = { rendered: 0, failed: 0 };
    const heard = { similar: { heard: 0, failed: 0 }, listen: { heard: 0, failed: 0 } };
    let soundPass;
    const scanned = { files: 0, toConvert: 0, converted: 0, failed: 0, done: false };
    let staging = options ? 'finished' : 'worker-not-configured';
    let fab = options ? 'running' : undefined;
    const vision = Object.fromEntries(analyzers.map(analyzer => [analyzer, 'finished']));
    // Every 10 minutes the log shows the labeling pace, the number to compare with staging's.
    let labeled = 0;
    let labeledInRun = 0;
    const waiting = db.prepare(`SELECT count(*) AS n FROM assets a ${labelable}`);
    // Counted with the pace below, not each second: it reads every asset.
    let labelsWaiting = waiting.get().n;
    const providers = [...new Set(visions.map(vision => vision.provider))];
    pace = setInterval(async () => {
      const count = labeled;
      labeled = 0;
      const quota = await Promise.all(providers.map(async provider => {
        const windows = await usage?.(provider);
        return windows && `${provider} ${windows.map(window => `${window.name} ${Math.round(window.used)}%`).join(', ')}`;
      }));
      labelsWaiting = waiting.get().n;
      log(`labeled ${count} assets in the last 10 minutes, ${labelsWaiting} waiting${quota.filter(Boolean).map(text => `; ${text}`).join('')}`);
    }, 600_000);
    const inRun = `${queued} AND (?1 IS NULL OR id IN (SELECT value FROM json_each(?1)))`;
    // Read anew each time, since the page can add a pack to the run.
    const chosen = () => only ? JSON.stringify([...only]) : null;
    const leftInRun = db.prepare(`SELECT count(*) AS n, count(*) FILTER (WHERE error IS NULL) AS fresh FROM fab_queue WHERE ${inRun}`);
    const left = () => leftInRun.get(chosen());
    const unstarted = db.prepare(`SELECT estimatedBytes, kinds FROM fab_queue
      WHERE ${inRun} AND error IS NULL AND id NOT IN (SELECT value FROM json_each(?2))`);
    let estimate = packEstimates(db);
    // Idle lanes and editors wait for news instead of querying the catalog in a loop, which on /mnt/d starved the import:
    // a pack imported, a batch done or handed back, staging over. The timeout is a safety net.
    let wake = Promise.withResolvers();
    const announce = () => { wake.resolve(); wake = Promise.withResolvers(); };
    const news = () => Promise.race([wake.promise, sleep(30_000, undefined, { signal, ref: false })]);
    // The live status: each editor's pack and step, the labeling pace and each lane's state with its quota.
    const runStarted = Date.now();
    let stagedInRun = 0;
    const slots = new Map();
    // Packs an editor has exported, on their way into the catalog.
    const importing = new Set();
    const lanes = Object.fromEntries(analyzers.map(analyzer => [analyzer, { busy: 0, retrying: 0, until: null, reason: '', done: false }]));
    const quota = {};
    const refreshQuota = async () => {
      for (const provider of providers) {
        const windows = await usage?.(provider);
        if (windows) quota[provider] = windows;
      }
    };
    const laneText = ({ analyzer }) => {
      const state = lanes[analyzer];
      return vision[analyzer] === 'paused' ? `stopped: ${state.reason}` : state.done ? 'done'
        : state.until ? `waiting until ${clock(state.until)}: ${state.reason}`
        : `${state.busy} ${state.busy === 1 ? 'batch' : 'batches'} running${state.retrying ? `, ${state.retrying} waiting to retry` : ''}`;
    };
    // Failed packs go last and often fail again, so the time left counts only the packs that haven't failed.
    const eta = now => {
      if (fab !== 'running') return null;
      const waiting = unstarted.all(chosen(), JSON.stringify([...busy])).map(row => {
        const usual = estimate('seconds', contentsOf(row));
        return usual && usual * 1000;
      });
      const working = [...slots.values()].filter(({ id }) => id).map(pack => packLeft(pack, estimate, now));
      return packsLeft([...waiting, ...working], editors);
    };
    const status = () => {
      const now = Date.now();
      const lines = [];
      if (options) {
        const { n, fresh } = left();
        const time = eta(now);
        lines.push(`Fab: ${stagedInRun} imported this run, ${fresh} waiting and ${n - fresh} to retry${time ? `, about ${duration(time)} left` : ''}`);
        if (fab === 'failed') lines.push('Fab downloads stopped: each editor hit three failures.');
        if (fab === 'partial') lines.push('Fab staging ended with packs left out or waiting to retry.');
        for (const [editor, pack] of slots) lines.push(`  Editor ${editor}: ${pack.title ? packLine(pack, now) : pack.step}`);
        for (const pack of importing) lines.push(`  Catalog: ${packLine(pack, now)}`);
      }
      if (scanned.toConvert && !scanned.done) lines.push(`folders: ${scanned.converted} of ${scanned.toConvert} files converted${scanned.failed ? `, ${scanned.failed} left out` : ''}`);
      const perMinute = Math.round(labeledInRun / Math.max(1, (now - runStarted) / 60_000));
      lines.push(`renders: ${rendered.rendered} this run${rendered.failed ? `, ${rendered.failed} failed` : ''}${rendering ? '' : ', done'}`);
      lines.push(`sounds: ${heard.similar.heard} compared, ${heard.listen.heard} captioned this run${heard.similar.failed + heard.listen.failed ? `, ${heard.similar.failed + heard.listen.failed} failed` : ''}`);
      if (soundPass) {
        const { step, progress } = soundPass;
        lines.push(`  ${step === 'similar' ? 'Comparing sounds' : 'Captioning sounds'}: ${progress.loading
          ? `loading model for ${progress.total} sounds` : `${progress.finished} of ${progress.total} processed`}`);
      }
      lines.push(`vision labels: ${labeledInRun} this run (${perMinute} a minute), ${claimed.size} being labeled`);
      lines.push(`embeddings: ${embedded} this run${embedding ? ', indexing text' : ''}`);
      for (const spec of visions) {
        const windows = quota[spec.provider]?.map(window => `${window.name} ${Math.round(window.used)}%`).join(', ');
        lines.push(`  ${spec.provider}: ${laneText(spec)}${windows ? `; ${windows}` : ''}`);
      }
      return lines;
    };
    // The same status for the page, as values.
    const live = () => {
      const now = Date.now();
      const phase = pack => ({ id: pack.id, title: pack.title, step: pack.step, detail: pack.detail, since: pack.phaseStarted, left: stepLeft(pack, now) });
      const { n, fresh } = options ? left() : { n: 0, fresh: 0 };
      return { imported: stagedInRun, waiting: fresh, retries: n - fresh, eta: eta(now),
        editors: [...slots].map(([editor, pack]) => ({ editor, ...phase(pack) })), catalog: [...importing].map(phase),
        labeled: labeledInRun, perMinute: Math.round(labeledInRun / Math.max(1, (now - runStarted) / 60_000)), labelsWaiting,
        rendered: rendered.rendered, renderFailed: rendered.failed, embedded, embedding: Boolean(embedding),
        folders: { files: scanned.files, waiting: scanned.toConvert - scanned.converted - scanned.failed, failed: scanned.failed },
        lanes: visions.map(spec => ({ provider: spec.provider, text: laneText(spec) })), quota };
    };
    const publish = () => onStatus?.({ lines: status(), live: live(), fab });
    if (process.stderr.isTTY || onStatus) {
      if (process.stderr.isTTY) statusLines = status;
      let refreshed = Date.now();
      void refreshQuota();
      publish();
      ticker = setInterval(() => {
        if (Date.now() - refreshed > 15_000) { refreshed = Date.now(); void refreshQuota(); }
        draw();
        publish();
      }, 1000);
    }
    const stage = async () => {
      const next = db.prepare(`SELECT * FROM fab_queue WHERE ${inRun} AND id NOT IN (SELECT value FROM json_each(?2))
        AND NOT (error IS NOT NULL AND id IN (SELECT value FROM json_each(?3))) ORDER BY ${queueOrder} LIMIT 1`);
      // Packs that failed in this run wait for the next one, keeping their workspace so a finished download is reused.
      // Put first from the page, which clears the error, one tries again in this run.
      const failed = [];
      // Shared with the page, which leaves these packs alone.
      const inFlight = busy;
      let stoppedSlots = 0;
      let leftOut = 0;
      // Imports run beside the slots; the stage ends once the last is in.
      const imports = [];
      const fail = (row, message) => {
        failed.push(row.id);
        db.prepare('UPDATE fab_queue SET error = ? WHERE id = ?').run(message, row.id);
        log(`${row.title} failed: ${message}`);
      };
      const importOne = async (row, workspace, pack) => {
        importing.add(pack);
        try {
          await importPack(db, row, workspace, { ...options, onStatus: (step, detail) => followPack(pack, step, detail, Date.now()) });
          estimate = packEstimates(db);
          log(`staged ${row.title} in ${minutes(Date.now() - pack.started)}`);
          stagedInRun++;
          importing.delete(pack);
          announce();
          await embedNew();
        } catch (error) {
          if (!signal.aborted) fail(row, messageOf(error));
        } finally {
          importing.delete(pack);
          inFlight.delete(row.id);
        }
      };
      // Each slot runs its own scratch editor on its own MCP port, one pack at a time.
      const slot = async (editor, port) => {
        // Several failures in a row point at this slot's editor, the disk or the login rather than one pack.
        let failedInARow = 0;
        while (failedInARow < 3) {
          signal.throwIfAborted();
          const row = next.get(chosen(), JSON.stringify([...inFlight]), JSON.stringify(failed));
          if (!row) { slots.set(editor, { step: 'done' }); return; }
          inFlight.add(row.id);
          log(`staging ${row.title} (${left().n - failed.length} packs left)`);
          const started = Date.now();
          const pack = { id: row.id, title: row.title, contents: contentsOf(row), step: 'starting', started, phaseStarted: started };
          slots.set(editor, pack);
          let workspace;
          try {
            workspace = await exportPack(db, row, { ...options, port, onStatus: (step, detail) => followPack(pack, step, detail, Date.now()) });
          } catch (error) {
            inFlight.delete(row.id);
            signal.throwIfAborted();
            const message = messageOf(error);
            if (error instanceof NoSpace && !noWait) {
              slots.set(editor, { step: `waiting for scratch space; checks again at ${clock(Date.now() + 10 * 60_000)}. ${message}` });
              publish();
              log(`editor ${editor} waits 10 minutes: ${message}`);
              await sleep(10 * 60_000, undefined, { signal });
              continue;
            }
            const leaveOut = state => {
              leftOut++;
              db.prepare('UPDATE fab_queue SET state = ?, error = ? WHERE id = ?').run(state, message, row.id);
            };
            // Fab says this for a delisted pack, and for every pack when the account lacks the agents API, so only once
            // another pack downloaded is it the pack, which then isn't tried again.
            if (stagedInRun && message.includes('Fab has no such listing')) {
              leaveOut('unavailable');
              // Discard any leftover workspace for an unavailable pack so scratch does not leak.
              const stored = db.prepare('SELECT workspace FROM fab_queue WHERE id = ?').get(row.id);
              if (stored?.workspace) {
                try { queueDiscard(db, row.id, options.scratchRoot); }
                catch { /* leave workspace note if it cannot be removed right now */ }
              }
              log(`${row.title} is no longer on Fab, so it is left out`);
            } else if (message.includes('Unreal crashed')) {
              leaveOut('crashed');
              log(`${row.title} crashed Unreal, so it is left out until it is redone`);
            } else {
              fail(row, message);
              failedInARow++;
            }
            continue;
          }
          failedInARow = 0;
          // One that went on from an earlier try says nothing about a whole pack.
          if (!row.workspace && pack.downloadedAt) {
            const secondsSince = time => (Date.now() - time) / 1000;
            logPackTime(db, { pack: row.id, seconds: secondsSince(started), exportSeconds: secondsSince(pack.downloadedAt) });
          }
          imports.push(importOne(row, workspace, { ...pack, step: 'importing' }));
        }
        slots.set(editor, { step: 'stopped after three failures in a row' });
        log(`editor ${editor} stops after three failures in a row`);
        if (++stoppedSlots === editors) {
          staging = fab = 'failed';
          log('downloads stop: every editor failed three times in a row; labeling goes on');
          publish();
        }
      };
      const firstPort = Number(process.env.SUPPLYDROP_UNREAL_PORT || 8016);
      for (let i = 1; i <= editors; i++) slots.set(i, { step: 'idle' });
      // Each editor gets its own block of ten MCP ports, so a port Windows still holds after a close is skipped.
      await Promise.all(Array.from({ length: editors }, (_, i) => slot(i + 1, firstPort + i * 10)));
      await Promise.all(imports);
      if (fab === 'running') fab = failed.length || leftOut ? 'partial' : 'done';
      publish();
    };
    const scan = async () => {
      try { await scanFolders(db, previewDir, { log, signal, onSaved: announce, found: scanned }); }
      catch (error) {
        signal.throwIfAborted();
        log(`folders stop: ${error.message}`);
      } finally { scanned.done = true; }
      if (scanned.files) log(`folders: ${scanned.files} files, ${scanned.converted} converted${scanned.failed ? `, ${scanned.failed} left out` : ''}`);
    };
    const bringIn = Promise.all([options ? stage() : null, scan()]).finally(() => { stagingDone = true; announce(); });
    const lane = async spec => {
      const stopped = agents ? AbortSignal.any([signal, agents]) : signal;
      const { analyzer, provider } = spec;
      const { windows = Infinity, reserve, parallel = 1 } = limits[provider] ?? {};
      const label = labeler(spec, stopped);
      const state = lanes[analyzer];
      // Shared by the lane's parallel batches: the 5-hour windows used up in this run (each wait for a reset ends one),
      // the wait in progress and the errors in a row.
      let windowsUsed = 0;
      let waiting = null;
      let errorsInARow = 0;
      const batches = async () => {
        while (vision[analyzer] !== 'paused') {
          stopped.throwIfAborted();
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
                state.reason = pause.reason;
                // A weekly reset is days away, so the lane stops rather than sleeping through the run.
                if (pause.resetAt === null || noWait || delay > 5 * 3600_000 || ++windowsUsed >= windows) {
                  log(`${analyzer} stopped: ${pause.reason}`);
                  vision[analyzer] = 'paused';
                  return;
                }
                log(`${analyzer} waits until ${new Date(pause.resetAt).toTimeString().slice(0, 5)}: ${pause.reason}`);
                state.until = pause.resetAt;
                waiting = sleep(delay, undefined, { signal: stopped }).finally(() => { waiting = null; state.until = null; });
              }
              await waiting;
            }
            clearPause.run(analyzer);
            continue;
          }
          const { reused, groups } = claimBatch(db, claimed, rendering);
          if (!groups.length) {
            if (reused) continue;
            // Another batch may fail and return its previews to the backlog.
            if (stagingDone && !rendering && !claimed.size) return;
            await news();
            continue;
          }
          let retryIn = 0;
          state.busy++;
          try {
            const inputs = groups.map(([asset]) => labelInput(asset));
            const labels = await label(inputs.map(input => join(previewDir, input.image)), inputs.map(input => input.subject));
            const saved = saveAnalyses(db, analyzer, groups.flatMap((group, i) => group.map(asset => ({ asset, ...labels[i] }))));
            labeled += saved;
            labeledInRun += saved;
            errorsInARow = 0;
          } catch (error) {
            stopped.throwIfAborted();
            // Another failure may be a dropped connection, so it waits ten minutes; the third in a row stops the lane.
            if (!(error instanceof UsageLimit) && ++errorsInARow < 3) {
              log(`${analyzer} retries in 10 minutes: ${error.message}`);
              retryIn = errorRetryMs;
            } else {
              db.prepare('INSERT OR REPLACE INTO vision_pause VALUES (?,?,?)').run(analyzer,
                error instanceof UsageLimit ? error.resetAt : null, error.message);
            }
          } finally {
            state.busy--;
            for (const [asset] of groups) claimed.delete(asset.previewKey);
            announce();
          }
          if (retryIn) {
            state.retrying++;
            try { await sleep(retryIn, undefined, { signal: stopped }); }
            finally { state.retrying--; }
            continue;
          }
          await embedNew();
        }
      };
      try { await Promise.all(Array.from({ length: parallel }, batches)); }
      catch (error) { if (signal.aborted || !agents?.aborted) throw error; }
      finally { state.done = true; announce(); }
    };
    // The timeout still notices other writers. Don't rerun second-long scans because that timer fired or labels were saved.
    const watchCatalog = () => {
      let previous;
      return () => {
        const current = workRevision(db);
        if (current === previous) return false;
        previous = current;
        return true;
      };
    };
    // Draws what staging brings in, then once more after staging ends. A browser that won't start stops only the renders.
    const render = async () => {
      try {
        const { renderAssets } = await import('./render.js');
        const changed = watchCatalog();
        while (true) {
          const last = stagingDone;
          if (!last && !changed()) { await news(); continue; }
          // A render the busy GPU let time out gets one more try once the editors have closed.
          if (last) db.prepare("DELETE FROM asset_steps WHERE step = 'render' AND error LIKE '%Timeout %ms exceeded%'").run();
          const done = await renderAssets(db, previewDir, { executablePath, log, signal, onRendered: () => rendered.rendered++ });
          rendered.failed += done.failed.length;
          for (const { path, error } of done.failed) log(`render of ${path} failed: ${error}`);
          announce();
          if (last) return;
          // Staging may have ended during the pass; then the next pass is the last, without waiting.
          if (!stagingDone && !done.rendered && !done.failed.length) await news();
        }
      } catch (error) {
        signal.throwIfAborted();
        log(`renders stop: ${error.message}`);
      } finally { rendering = false; announce(); }
    };
    // Vectors first, since they take a minute where captions take hours. Each step starts its model again for what a pack brought.
    // Captions wait until the editors are done, since together they leave the renders too little of the GPU.
    const hear = async () => {
      try {
        const changed = watchCatalog();
        while (true) {
          const last = stagingDone;
          if (!last && !changed()) { await news(); continue; }
          let any = false;
          for (const step of last ? ['similar', 'listen'] : ['similar']) {
            const done = await hearSounds(db, previewDir, step, { log, signal, onProgress: progress => { soundPass = { step, progress }; } })
              .finally(() => { soundPass = null; });
            heard[step].heard += done.heard;
            heard[step].failed += done.failed;
            any ||= done.heard + done.failed > 0;
          }
          if (last) return;
          if (!stagingDone && !any) await news();
        }
      } catch (error) {
        signal.throwIfAborted();
        log(`sounds stop: ${error.message}`);
      }
    };
    const results = await Promise.allSettled([bringIn, render(), hear(), ...visions.map(lane)]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    await embedNew();
    publish();
    return { ...(synced && { synced }), staging, ...(scanned.files && { scanned }), rendered, heard, lanes: vision };
  } finally {
    clearInterval(pace);
    clearInterval(ticker);
    erase();
    statusLines = null;
    logFile = null;
    logListener = null;
    lock.close();
  }
}
