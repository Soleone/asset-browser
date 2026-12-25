import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, extname, join } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createGzip, gzip as gzipCb } from 'node:zlib';
import { addList, addPicks, assetAt, changeTags, characters, coverage, describeFacts, embedAssets, fitting, kinds, links, mannequin, motionSets, packs, pickLists, picks, resolveAssetPaths, scene, saveMotionSet, search,
  setClipCategory, setLabels, setPick, similar, similarClips, tagCounts, usedLabels, workRevision } from './catalog.js';
import { addFolder, folders, removeFolder } from './folders.js';
import { addProject, fetchChoices, findProject, planFetch, planPackDownload, projects, removeProject, setInProject } from './fetch.js';
import { groupsOfAsset, projectAssets, projectLabels, scanProject, shownScan } from './project-assets.js';
import { planRemoval, removeAssets, restoreRemoval } from './project-removal.js';
import { fetchJobs } from './fetch-jobs.js';
import { generationJobs } from './generate.js';
import { meshJobs } from './mesh-generate.js';
import { customPacks } from './custom-packs.js';
import { uploadedPicture } from './mesh-reference.js';
import { saveMotion } from './motion.js';
import { briefStore } from './briefs.js';
import { suggestDirection } from './direction.js';
import { importJob } from './importing.js';
import { downloadedPackIds, openPackFolder, packInventory, packPreferences, removeKeptCopy, setPackPreference } from './pack-management.js';
import { editorLock } from './queue.js';
import { pruneRetainedPacks } from './retained-packs.js';
import { changeConfig, configFile, readConfig } from './settings.js';
import { agentModels } from './agent-models.js';
import { chosenLlms, visionsOf } from './labelers.js';
import { appVersion, computer, editedSettings, pickFolder, showFolder, shownSettings, signInToHuggingFace, storageOf } from './setup.js';
import { runBackup, verifyBackup } from './backup.js';
import { archiveGenerated, cleanStorage, compactStorage, storageSummary } from './storage.js';

// The page is the web/ app, built by `pnpm build`.
const site = fileURLToPath(new URL('../web/dist/', import.meta.url));
const mediaTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.glb': 'model/gltf-binary', '.ogg': 'audio/ogg' };
const siteTypes = { '.webp': 'image/webp', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.glb': 'model/gltf-binary' };

// The page gets preview URLs, not paths on this machine.
const pageUrl = file => file && `/previews/${basename(file)}`;
const forPage = asset => ({ ...asset, facts: describeFacts(asset), previews: asset.previews.map(pageUrl),
  media: asset.media.map(entry => ({ ...entry, file: pageUrl(entry.file) })) });

const gzip = promisify(gzipCb);
const acceptsGzip = res => /\bgzip\b/i.test(res.req?.headers?.['accept-encoding'] ?? '');
const compressibleType = type => type.startsWith('text/') || type === 'image/svg+xml' || type === 'model/gltf-binary';

async function sendJson(res, status, body, catalogTiming) {
  const payload = JSON.stringify(body);
  if (catalogTiming) {
    const [started, queried] = catalogTiming;
    res.setHeader('Server-Timing', `catalog;dur=${(queried - started).toFixed(1)}, response;dur=${(performance.now() - queried).toFixed(1)}`);
  }
  if (payload.length >= 2048 && acceptsGzip(res)) {
    const compressed = await gzip(payload, { level: 1 });
    if (res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': compressed.length, Vary: 'Accept-Encoding' });
    res.end(compressed);
    return;
  }
  const bytes = Buffer.byteLength(payload);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': bytes });
  res.end(payload);
}

const forever = 'max-age=31536000, immutable';

// Closes the file also when the page goes on before it has all of it, as when scrolling fast past many pictures.
async function sendFile(res, file, type, caching) {
  let info;
  try { info = await stat(file); }
  catch {
    if (!res.destroyed) return sendJson(res, 404, { error: 'Not found' });
    return;
  }
  if (res.destroyed) return;
  const range = res.req?.headers?.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match && (match[1] || match[2])) {
      const start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]));
      const end = match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
      if (start > end || start >= info.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
        res.end();
        return;
      }
      res.writeHead(206, { 'Content-Type': type, 'Cache-Control': caching, 'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${info.size}`, 'Content-Length': end - start + 1 });
      pipeline(createReadStream(file, { start, end }), res, () => {});
      return;
    }
  }
  if (info.size >= 1024 && compressibleType(type) && acceptsGzip(res)) {
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': caching, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    pipeline(createReadStream(file), createGzip({ level: 1 }), res, () => {});
    return;
  }
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': caching, 'Accept-Ranges': 'bytes', 'Content-Length': info.size });
  pipeline(createReadStream(file), res, () => {});
}

async function readJson(req, limit = Infinity) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('Mesh request too large; choose a PNG up to 16 MiB');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// The page only reaches projects somebody listed.
function listedProject(db, name) {
  return findProject(db, name).file;
}

function fetchPlan(db, previewDir, input) {
  const target = listedProject(db, input.project);
  return planFetch(db, fetchChoices(db, input, previewDir), target, input.nanite, input.update, { keepExisting: input.set !== undefined });
}

const scanSummary = ({ revision, ids, uncataloged, groups }) => ({ revision, assets: ids.size, uncataloged,
  groups: groups.map(({ id, label, name, assets, unplaced }) => ({ id, label, name, assets, unplaced })) });

let directing = false;

async function route(db, previewDir, embedder, fetching, adds, importing, selection, sounds, generation, meshes, agent, setup, req, res) {
  const briefs = sounds && briefStore(db, sounds.briefRoot);
  const url = new URL(req.url, 'http://localhost');
  // Any website can send requests to localhost. A foreign Host means DNS rebinding, and requiring JSON makes the
  // browser ask before a cross-site POST, which this server never allows.
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) return sendJson(res, 403, { error: 'Forbidden host' });
  if (req.method === 'POST' && req.headers['content-type'] !== 'application/json') return sendJson(res, 415, { error: 'Send JSON' });
  if (agent && url.pathname.startsWith('/api/agent/')) return (await agent()).handle('/api/agent/', req, res);
  const preview = url.pathname.match(/^\/previews\/([0-9a-f]{64})(\.png|\.jpe?g|\.webp|\.glb|\.ogg)$/);
  const asset = url.pathname === '/' ? 'index.html' : url.pathname.match(/^\/((?:assets\/)?[\w.-]+)$/)?.[1];
  if (req.method === 'GET' && asset && siteTypes[extname(asset)] && existsSync(join(site, asset))) {
    // A built file is named after its content; the page that names them is always asked for.
    return sendFile(res, join(site, asset), siteTypes[extname(asset)], asset.startsWith('assets/') ? forever : 'no-cache');
  }
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(503, { 'Content-Type': 'text/plain' });
    return res.end('The Supplydrop page is not built. Run pnpm build in the supplydrop checkout.');
  }
  if (req.method === 'GET' && preview) {
    return sendFile(res, join(previewDir, preview[1] + preview[2]), mediaTypes[preview[2]], forever);
  }
  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const channel = prefix => ({
      writeHead() {},
      write(chunk) {
        if (chunk.startsWith(':')) return true;
        return res.write(chunk.replace(/^event: /m, `event: ${prefix}:`));
      },
      destroy() { res.destroy(); },
      end() {},
      on: (...args) => res.on(...args),
    });
    adds.follow(channel('fetch'));
    importing?.follow(channel('import'));
    generation?.follow(channel('sound'));
    const heartbeat = setInterval(() => { if (!res.write(': heartbeat\n\n')) res.destroy(); }, 20_000).unref();
    res.on('close', () => clearInterval(heartbeat));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/packs') return sendJson(res, 200, { packs: packs(db), folderRoots: folders(db).map(f => f.path), generatedRoot: sounds?.registeredRoot(), kinds, lists: pickLists(db), tags: tagCounts(db), labels: usedLabels(db), packPreferences: packPreferences(db), downloadedPacks: await downloadedPackIds(db, fetching?.cache, fetching?.scratch) });
  if (req.method === 'GET' && url.pathname === '/api/packs/inventory') {
    const stop = new AbortController();
    res.once('close', () => stop.abort());
    return sendJson(res, 200, await packInventory(db, previewDir, fetching?.cache, {
      scope: url.searchParams.get('scope') ?? undefined, pack: url.searchParams.get('pack'), q: url.searchParams.get('q') ?? '', signal: stop.signal, scratchRoot: fetching?.scratch,
    }));
  }
  if (req.method === 'POST' && url.pathname === '/api/packs/preferences') return sendJson(res, 200, setPackPreference(db, await readJson(req)));
  if (req.method === 'POST' && url.pathname === '/api/packs/remove') return sendJson(res, 200, await removeKeptCopy(db, await readJson(req), fetching?.scratch));
  if (req.method === 'POST' && ['/api/packs/download/plan', '/api/packs/download'].includes(url.pathname)) {
    const input = await readJson(req);
    const makePlan = () => planPackDownload(db, input, fetching);
    if (url.pathname.endsWith('/plan')) return sendJson(res, 200, makePlan().download);
    const job = adds.enqueue({ source: input.source }, makePlan);
    return job ? sendJson(res, 200, { job }) : sendJson(res, 429, { error: 'The fetch queue is full' });
  }
  if (req.method === 'POST' && url.pathname === '/api/packs/open-folder') return sendJson(res, 200, await openPackFolder(db, previewDir, fetching?.cache, await readJson(req), fetching?.scratch));
  if (req.method === 'GET' && url.pathname === '/api/search') {
    const q = url.searchParams;
    const limit = Number(q.get('limit') ?? 60);
    const offset = Number(q.get('offset') ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('limit must be an integer from 1 to 1000');
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('offset must be a nonnegative integer');
    const minAnimations = q.has('minAnimations') ? Number(q.get('minAnimations')) : null;
    if (minAnimations !== null && !(Number.isInteger(minAnimations) && minAnimations >= 1)) throw new Error('minAnimations must be a positive integer');
    const stop = new AbortController();
    res.once('close', () => stop.abort());
    const filters = { pack: q.get('pack') || null, kind: q.get('kind') || null, skeleton: q.get('skeleton') || null };
    const packScope = q.get('packScope') || undefined;
    const downloaded = packScope === 'downloaded' ? await downloadedPackIds(db, fetching?.cache, fetching?.scratch) : undefined;
    const project = q.get('project') ? await projectAssets(db, listedProject(db, q.get('project')), q.get('group')) : undefined;
    const started = performance.now();
    const withCoverage = q.get('coverage') === '1';
    const result = await search(db, q.get('q') ?? '', { ...filters, list: q.get('list'), packScope, downloaded, project, onlyProject: Boolean(project) && q.get('onlyProject') === '1', withKindCounts: withCoverage, composites: q.get('composites') !== 'hidden',
      minAnimations, withAnimation: q.getAll('withAnimation'), includeMannequin: q.get('includeMannequin') === '1',
      tags: q.getAll('tag'), aiTags: q.getAll('aiTag'), labeled: q.get('labeled') === '1', ids: q.get('ids')?.split(',').map(Number),
      fields: q.get('in')?.split(','), limit, offset, signal: stop.signal }, previewDir, embedder);
    const timing = [started, performance.now()];
    if (q.get('format') === 'cli') {
      if (withCoverage) result.coverage = coverage(db, filters);
      return sendJson(res, 200, result, timing);
    }
    return sendJson(res, 200, { ...result, results: result.results.map(forPage) }, timing);
  }
  if (req.method === 'GET' && url.pathname === '/api/asset') {
    return sendJson(res, 200, forPage(assetAt(db, url.searchParams.get('pack') ?? '', url.searchParams.get('path') ?? '', previewDir)));
  }
  if (req.method === 'GET' && url.pathname === '/api/links') {
    const pack = url.searchParams.get('pack') ?? '';
    const path = url.searchParams.get('path') ?? '';
    const found = links(db, pack, path, previewDir);
    const page = item => item.kind ? forPage(item) : item;
    return sendJson(res, 200, { ...found, mesh: found.mesh && forPage(found.mesh), animations: found.animations.map(forPage), skins: found.skins.map(forPage), uses: found.uses.map(page), usedBy: found.usedBy.map(page),
      canDeleteSound: sounds?.canDeleteSound(pack, path) ?? false, draft: meshes?.draftOf(pack, path) });
  }
  if (req.method === 'GET' && url.pathname === '/api/fitting') {
    const { rig, fits } = fitting(db, url.searchParams.get('pack') ?? '', url.searchParams.get('path') ?? '', previewDir);
    return sendJson(res, 200, { rig, fits: fits.map(asset => ({ ...asset, previews: asset.previews.map(pageUrl),
      media: asset.media.map(entry => ({ ...entry, file: pageUrl(entry.file) })) })) });
  }
  if (req.method === 'GET' && url.pathname === '/api/characters') {
    return sendJson(res, 200, { characters: characters(db, previewDir).map(each => ({ ...each, previews: each.previews.map(pageUrl) })) });
  }
  if (req.method === 'GET' && url.pathname === '/api/similar-clips') {
    return sendJson(res, 200, { names: await similarClips(db, url.searchParams.get('pack') ?? '', url.searchParams.get('path') ?? '') });
  }
  if (req.method === 'POST' && url.pathname === '/api/clip-categories') {
    const { names, category = null } = await readJson(req);
    if (!Array.isArray(names) || names.some(name => typeof name !== 'string') || (category !== null && (typeof category !== 'string' || !category.trim()))) {
      throw new Error('Expected names, and a category or null');
    }
    setClipCategory(db, names, category);
    return sendJson(res, 200, {});
  }
  if (req.method === 'GET' && url.pathname === '/api/similar') {
    const found = await similar(db, url.searchParams.get('pack') ?? '', url.searchParams.get('path') ?? '', previewDir);
    return sendJson(res, 200, { sounds: found && found.map(forPage) });
  }
  if (req.method === 'GET' && url.pathname === '/api/scene') {
    const found = scene(db, url.searchParams.get('pack') ?? '', url.searchParams.get('path') ?? '', previewDir,
      url.searchParams.get('mesh'));
    const materials = Object.fromEntries(Object.entries(found.materials).map(([name, maps]) =>
      [name, Object.fromEntries(Object.entries(maps).map(([map, file]) => [map, pageUrl(file)]))]));
    return sendJson(res, 200, { ...found, model: pageUrl(found.model), animation: pageUrl(found.animation), materials });
  }
  if (req.method === 'GET' && url.pathname === '/api/mannequin') return sendJson(res, 200, { model: pageUrl(mannequin(db, previewDir)) });
  if (req.method === 'GET' && url.pathname === '/api/selection') {
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, 200, { results: selection.current });
  }
  if (req.method === 'POST' && url.pathname === '/api/selection') {
    const { assets } = await readJson(req);
    if (!Array.isArray(assets) || assets.some(asset => typeof asset?.pack !== 'string' || typeof asset.path !== 'string')) {
      throw new Error('Selection needs an array of assets with pack and path');
    }
    const findName = db.prepare('SELECT name FROM assets WHERE pack = ? AND path = ?');
    selection.current = assets.map(({ pack, path }) => {
      const row = findName.get(pack, path);
      if (!row) throw new Error(`Unknown asset: ${path}`);
      return { pack, path, name: row.name };
    });
    return sendJson(res, 200, { results: selection.current });
  }
  if (req.method === 'GET' && url.pathname === '/api/picks') {
    const results = picks(db, url.searchParams.get('list') ?? '', previewDir);
    return sendJson(res, 200, { lists: pickLists(db), results: url.searchParams.get('format') === 'cli' ? results : results.map(forPage) });
  }
  if (req.method === 'POST' && url.pathname === '/api/lists') {
    addList(db, (await readJson(req)).list);
    return sendJson(res, 200, { lists: pickLists(db) });
  }
  if (req.method === 'POST' && url.pathname === '/api/picks') {
    const change = await readJson(req);
    if (change.paths === undefined) return sendJson(res, 200, { changed: setPick(db, change) });
    return sendJson(res, 200, { added: addPicks(db, change.list, change.paths, change.pack) });
  }
  if (url.pathname === '/api/motion-sets') {
    if (req.method === 'POST') {
      const { name, was, clips, characters } = await readJson(req);
      const each = (list, ...keys) => Array.isArray(list) && list.every(entry => keys.every(key => typeof entry?.[key] === 'string'));
      if (!each(clips, 'role', 'pack', 'path')) throw new Error('Expected clips, each with role, pack and path');
      if (characters !== undefined && !each(characters, 'pack', 'path')) throw new Error('Expected characters, each with pack and path');
      if (was !== undefined && typeof was !== 'string') throw new Error('Expected the name the set had');
      saveMotionSet(db, { name, was, clips, characters });
    }
    const name = url.searchParams.get('project');
    const project = name && listedProject(db, name);
    return sendJson(res, 200, { sets: motionSets(db).map(set => project ? setInProject(db, set, project) : set) });
  }
  if (req.method === 'GET' && url.pathname === '/api/tags') {
    return sendJson(res, 200, { tags: tagCounts(db, { ai: url.searchParams.get('ai') === '1' }) });
  }
  // The page names assets by pack and path; the CLI by paths, with a pack only when a path is in several.
  if (req.method === 'POST' && url.pathname === '/api/tags') {
    const { assets, paths, pack, add = [], remove = [] } = await readJson(req);
    if (!paths && !Array.isArray(assets)) throw new Error('Expected assets or paths');
    if (!Array.isArray(add) || !Array.isArray(remove)) throw new Error('add and remove must be lists of tags');
    const results = changeTags(db, paths ? resolveAssetPaths(db, paths, pack) : assets, { add, remove }, previewDir);
    return sendJson(res, 200, { tags: tagCounts(db), results: url.searchParams.get('format') === 'cli' ? results : results.map(forPage) });
  }
  if (req.method === 'GET' && url.pathname === '/api/labels') {
    const q = url.searchParams;
    return sendJson(res, 200, { labels: await projectLabels(db, findProject(db, q.get('project')), q.get('since') ?? undefined) });
  }
  if (req.method === 'POST' && url.pathname === '/api/labels') {
    const { project, assets } = await readJson(req);
    if (!Array.isArray(assets) || assets.some(asset => typeof asset?.label !== 'string')) throw new Error('Expected assets, each with pack, path and label');
    const results = setLabels(db, findProject(db, project).name, assets, previewDir);
    return sendJson(res, 200, { labels: usedLabels(db), results: results.map(forPage) });
  }
  if (url.pathname === '/api/projects') {
    const change = req.method === 'POST' ? await readJson(req) : {};
    const listed = change.add ? addProject(db, change.add) : change.remove ? removeProject(db, change.remove)
      : change.brief ? briefs.saveProject(change.brief) : projects(db);
    return sendJson(res, 200, { projects: listed, canApply: Boolean(fetching) });
  }
  if (req.method === 'POST' && url.pathname === '/api/projects/scan') {
    return sendJson(res, 200, scanSummary(await scanProject(db, listedProject(db, (await readJson(req)).project))));
  }
  if (req.method === 'GET' && url.pathname === '/api/projects/scan') {
    const found = await shownScan(db, listedProject(db, url.searchParams.get('project')));
    return sendJson(res, 200, { scan: found && scanSummary(found) });
  }
  if (req.method === 'GET' && url.pathname === '/api/projects/groups') {
    const q = url.searchParams;
    return sendJson(res, 200, { groups: await groupsOfAsset(db, listedProject(db, q.get('project')), q.get('pack'), q.get('path')) });
  }
  if (req.method === 'POST' && ['/api/projects/remove/plan', '/api/projects/remove', '/api/projects/restore'].includes(url.pathname)) {
    const input = await readJson(req);
    const target = listedProject(db, input.project);
    if (url.pathname.endsWith('/plan')) return sendJson(res, 200, await planRemoval(db, target, input.assets, input.withUsers));
    if (adds.list().jobs.some(job => job.project === input.project && !job.endedAt)) throw new Error('Wait for the running fetch to finish first');
    return sendJson(res, 200, url.pathname.endsWith('/restore') ? await restoreRemoval(target, input.id) : await removeAssets(db, target, input));
  }
  if (url.pathname === '/api/folders') {
    const change = req.method === 'POST' ? await readJson(req) : {};
    return sendJson(res, 200, { folders: change.add ? addFolder(db, change.add) : change.remove ? removeFolder(db, change.remove) : folders(db) });
  }
  if (sounds && url.pathname === '/api/custom-packs') {
    if (req.method === 'GET') return sendJson(res, 200, { packs: sounds.list() });
    if (req.method === 'POST') return sendJson(res, 200, { pack: sounds.create((await readJson(req)).name) });
  }
  if (briefs && url.pathname === '/api/personas') {
    return sendJson(res, 200, req.method === 'POST' ? briefs.savePersonas(await readJson(req)) : briefs.personas());
  }
  if (briefs && req.method === 'POST' && url.pathname === '/api/briefs/pictures') {
    const { imageData } = await readJson(req, 22 * 1024 * 1024);
    return sendJson(res, 200, { id: briefs.addPicture(await uploadedPicture(imageData)) });
  }
  const example = url.pathname.match(/^\/api\/briefs\/pictures\/([\w-]+)$/);
  if (briefs && req.method === 'GET' && example) {
    const file = briefs.picture(example[1]);
    if (!existsSync(file)) return sendJson(res, 404, { error: 'That picture is gone' });
    return sendFile(res, file, 'image/png', forever);
  }
  if (req.method === 'POST' && url.pathname === '/api/direction/suggest') {
    if (directing) return sendJson(res, 409, { error: 'A direction request is already running.' });
    directing = true;
    try {
      return sendJson(res, 200, await suggestDirection(await readJson(req, 16384)));
    } catch {
      return sendJson(res, 422, { error: 'No usable suggestion. Check CLI sign-in, usage limits and the wording. Nothing was applied.' });
    } finally {
      directing = false;
    }
  }
  if (generation && req.method === 'GET' && url.pathname === '/api/generate/events') return generation.follow(res);
  if (generation && req.method === 'GET' && url.pathname === '/api/generate') {
    const status = generation.list();
    const id = url.searchParams.get('id');
    if (id) status.jobs = status.jobs.filter(job => job.id === id);
    return sendJson(res, 200, status);
  }
  if (generation && req.method === 'POST' && url.pathname === '/api/generate') {
    const input = await readJson(req);
    if (importing?.busy()) throw new Error('Stop the import before generating sounds');
    return sendJson(res, 200, { job: generation.enqueue(input, { draft: input.draft === true, replace: input.replace,
      direction: input.direction ?? briefs.direct('Sound', input.prompt, input) }) });
  }
  const takePreview = url.pathname.match(/^\/api\/generate\/preview\/([\w-]+)\/([\w-]+)$/);
  if (generation && req.method === 'GET' && takePreview) {
    const bytes = generation.preview(takePreview[1], takePreview[2]);
    if (!bytes) return sendJson(res, 404, { error: 'That take is no longer available' });
    res.writeHead(200, { 'Content-Type': 'audio/ogg', 'Content-Length': bytes.length, 'Cache-Control': 'no-store' });
    return res.end(bytes);
  }
  if (generation && req.method === 'POST' && url.pathname === '/api/generate/pick') {
    const input = await readJson(req);
    if (importing?.busy()) throw new Error('Stop the import before picking a take');
    return sendJson(res, 200, { take: await generation.pick(input) });
  }
  if (generation && req.method === 'POST' && url.pathname === '/api/generate/discard') {
    generation.discard((await readJson(req)).id);
    return sendJson(res, 200, { discarded: true });
  }
  if (meshes && req.method === 'GET' && url.pathname === '/api/meshes') {
    const status = meshes.list();
    const id = url.searchParams.get('id');
    if (id) status.jobs = status.jobs.filter(job => job.id === id);
    return sendJson(res, 200, status);
  }
  if (meshes && req.method === 'POST' && url.pathname === '/api/meshes') {
    if (importing?.busy()) throw new Error('Stop the import before using a master');
    return sendJson(res, 200, { job: meshes.master(await readJson(req)) });
  }
  if (meshes && req.method === 'GET' && url.pathname === '/api/models') return sendJson(res, 200, await meshes.modelFiles());
  if (meshes && req.method === 'POST' && url.pathname === '/api/models') {
    const { action, id } = await readJson(req);
    return sendJson(res, 200, { models: await meshes.changeModel(action, id) });
  }
  if (meshes && req.method === 'POST' && url.pathname === '/api/models/link') {
    const { folder } = await readJson(req);
    return sendJson(res, 200, await meshes.linkModels(folder));
  }
  if (meshes && req.method === 'GET' && url.pathname === '/api/models/doctor') {
    return sendJson(res, 200, await meshes.doctorModels());
  }
  if (meshes && url.pathname === '/api/drafts') {
    if (req.method === 'GET') return sendJson(res, 200, { ...meshes.list(), ...meshes.drafts() });
    if (req.method === 'POST') {
      const input = await readJson(req, 22 * 1024 * 1024);
      if (importing?.busy()) throw new Error('Stop the import before generating assets');
      return sendJson(res, 200, { draft: await meshes.draft(input) });
    }
  }
  if (meshes && req.method === 'POST' && url.pathname === '/api/plans') return sendJson(res, 200, await meshes.plan(await readJson(req)));
  if (meshes && req.method === 'POST' && url.pathname === '/api/motions') {
    const input = await readJson(req);
    if (importing?.busy()) throw new Error('Stop the import before making or saving a motion');
    return sendJson(res, 200, { motion: await meshes.motion(input) });
  }
  const motionTake = url.pathname.match(/^\/api\/motions\/([\w-]+)\/([\w-]+)$/);
  if (meshes && req.method === 'GET' && motionTake) {
    const file = meshes.motionFile(motionTake[1], motionTake[2]);
    return sendFile(res, file, 'model/gltf-binary', forever);
  }
  const draftMetahuman = url.pathname.match(/^\/api\/drafts\/([\w-]+)\/([\w-]+)\/metahuman\/(full_front|full_34|head_front|head_34|motion_[0-3])$/);
  if (meshes && req.method === 'GET' && draftMetahuman) {
    const file = meshes.draftMetahumanFile(...draftMetahuman.slice(1));
    if (!file) return sendJson(res, 404, { error: 'That MetaHuman render is no longer available' });
    return sendFile(res, file, 'image/png', 'no-store');
  }
  const draftReference = url.pathname.match(/^\/api\/drafts\/([\w-]+)\/reference$/);
  if (meshes && req.method === 'GET' && draftReference) {
    const file = meshes.draftReferenceFile(draftReference[1]);
    if (!file) return sendJson(res, 404, { error: 'That asset has no reference picture' });
    return sendFile(res, file, 'image/png', forever);
  }
  const draftHead = url.pathname.match(/^\/api\/drafts\/([\w-]+)\/([\w-]+)\/heads\/(picture|\d+)$/);
  if (meshes && req.method === 'GET' && draftHead) {
    const file = meshes.draftHeadFile(...draftHead.slice(1));
    if (!file) return sendJson(res, 404, { error: 'That head no longer exists' });
    return sendFile(res, file, 'image/png', forever);
  }
  const draftFile = url.pathname.match(/^\/api\/drafts\/([\w-]+)\/([\w-]+)\/(picture|scene|back)$/);
  if (meshes && req.method === 'GET' && draftFile) {
    const file = meshes.draftFile(...draftFile.slice(1));
    if (!file) return sendJson(res, 404, { error: 'That take no longer exists' });
    // A take never changes once made.
    return sendFile(res, file, draftFile[3] === 'scene' ? 'model/gltf-binary' : 'image/png', forever);
  }
  if (meshes && url.pathname === '/api/models/loaded') {
    if (req.method === 'GET') return sendJson(res, 200, { ...meshes.loaded(), memory: await meshes.memory() });
    if (req.method === 'POST') {
      const input = await readJson(req);
      if (input.load && importing?.busy()) throw new Error('Stop the import before loading a model');
      await meshes.changeLoaded(input);
      return sendJson(res, 200, meshes.loaded());
    }
  }
  if (meshes && req.method === 'POST' && url.pathname === '/api/meshes/stop') {
    meshes.stop((await readJson(req)).id);
    return sendJson(res, 200, { stopping: true });
  }
  if (generation && req.method === 'POST' && url.pathname === '/api/generate/stop') {
    generation.stop((await readJson(req)).id);
    return sendJson(res, 200, { stopping: true });
  }
  if (sounds && req.method === 'POST' && url.pathname === '/api/generated/motion') {
    const input = await readJson(req);
    if (importing?.busy()) throw new Error('Stop the import before saving a motion');
    return sendJson(res, 200, await saveMotion(db, previewDir, sounds, input));
  }
  if (sounds && req.method === 'POST' && ['/api/custom-packs/delete-sound', '/api/generated/delete'].includes(url.pathname)) {
    const input = await readJson(req);
    if (importing?.busy()) throw new Error('Stop the import before deleting custom sounds');
    const result = sounds.delete(input, { generatedOnly: url.pathname === '/api/generated/delete' });
    generation.forget({ ...input, pack: sounds.target(input.pack).pack });
    return sendJson(res, 200, result);
  }
  if (req.method === 'POST' && url.pathname === '/api/fetch/plan') return sendJson(res, 200, fetchPlan(db, previewDir, await readJson(req)));
  if (req.method === 'GET' && url.pathname === '/api/fetch/events') return adds.follow(res);
  if (req.method === 'GET' && url.pathname === '/api/fetch') {
    if (url.searchParams.get('recent') === '1') return sendJson(res, 200, adds.list());
    const id = url.searchParams.get('id');
    const job = adds.get(id);
    return id && !job ? sendJson(res, 404, { error: 'Fetch job no longer available' }) : sendJson(res, 200, { job });
  }
  if (req.method === 'POST' && url.pathname === '/api/fetch/stop') {
    adds.stop((await readJson(req)).id);
    return sendJson(res, 200, { stopping: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/fetch') {
    const target = await readJson(req);
    const job = adds.enqueue(target, () => fetchPlan(db, previewDir, target));
    return job ? sendJson(res, 200, { job }) : sendJson(res, 429, { error: 'The fetch queue is full' });
  }
  if (req.method === 'GET' && url.pathname === '/api/import') return sendJson(res, 200, await importing.overview());
  if (req.method === 'GET' && url.pathname === '/api/import/failures') return sendJson(res, 200, { failures: importing.failures(url.searchParams.get('pack') ?? '') });
  if (req.method === 'GET' && url.pathname === '/api/import/events') return importing.follow(res);
  if (req.method === 'POST' && url.pathname === '/api/import/start') {
    const { stage, list, packs } = await readJson(req);
    if (packs !== undefined && !(Array.isArray(packs) && packs.length)) throw new Error('Choose at least one pack');
    if (generation?.busy()) throw new Error('Wait for the sound model to load or stop generation before starting an import');
    if (meshes?.busy()) throw new Error('Wait for mesh generation to finish before starting an import');
    await generation?.unload();
    await meshes?.unload();
    if (generation?.busy()) throw new Error('Wait for the sound model to load or stop generation before starting an import');
    sounds?.registerExisting();
    return sendJson(res, 200, { job: importing.start({ stage, list, packs }) });
  }
  if (req.method === 'POST' && url.pathname === '/api/import/stop') {
    await importing.stop();
    return sendJson(res, 200, { stopped: true });
  }
  if (req.method === 'GET' && url.pathname === '/api/import/queue') return sendJson(res, 200, await importing.queue());
  if (req.method === 'POST' && url.pathname === '/api/import/pack') {
    const { action, pack, index } = await readJson(req);
    importing.pack(action, String(pack), index);
    return sendJson(res, 200, { changed: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/import/redo') {
    const { step, pack } = await readJson(req);
    return sendJson(res, 200, { redone: importing.redo(step, pack || null) });
  }
  if (setup && url.pathname === '/api/setup') {
    let reopens = false;
    if (req.method === 'POST') {
      const changes = editedSettings(await readJson(req));
      const { meshModels, vision, llms, ...others } = changes;
      if (meshModels !== undefined) await setup.useModels(meshModels);
      const config = changeConfig(configFile(), changes);
      if (vision !== undefined || llms !== undefined) setup.useAgents(config);
      reopens = Object.keys(others).length > 0;
      if (reopens) setup.reopen();
    }
    const config = readConfig(configFile());
    return sendJson(res, 200, { reopens, version: appVersion, desktop: process.env.SUPPLYDROP_DESKTOP === '1', startedAt: setup.startedAt, waiting: setup.busy(),
      settings: shownSettings(config), storage: storageOf(config), places: setup.places });
  }
  if (setup && req.method === 'GET' && url.pathname === '/api/setup/computer') return sendJson(res, 200, await computer(readConfig(configFile())));
  if (setup && req.method === 'GET' && url.pathname === '/api/setup/models') return sendJson(res, 200, { models: await agentModels(url.searchParams.get('agent')) });
  if (setup && req.method === 'POST' && url.pathname === '/api/setup/pick-folder') return sendJson(res, 200, { folder: await pickFolder() });
  if (setup && req.method === 'POST' && url.pathname === '/api/setup/hugging-face') {
    await signInToHuggingFace((await readJson(req)).token);
    return sendJson(res, 200, { signedIn: true });
  }
  if (setup && req.method === 'POST' && url.pathname === '/api/setup/show') {
    const { place } = await readJson(req);
    if (!Object.hasOwn(setup.places, place)) throw new Error('Unknown place');
    showFolder(place === 'made' ? setup.places.made : dirname(setup.places[place]));
    return sendJson(res, 200, { shown: true });
  }
  if (setup && req.method === 'POST' && url.pathname === '/api/setup/update') {
    if (process.env.SUPPLYDROP_DESKTOP !== '1') throw new Error('Only the Windows app updates itself');
    // The desktop window reads this line and asks before it installs anything.
    console.log(JSON.stringify({ checkForUpdates: true }));
    return sendJson(res, 200, { checking: true });
  }
  if (setup && req.method === 'GET' && url.pathname === '/api/storage') {
    return sendJson(res, 200, await setup.storage(url.searchParams.get('refresh') === '1'));
  }
  if (setup && req.method === 'POST' && url.pathname === '/api/storage/clean') {
    const { target, dryRun = true } = await readJson(req);
    if (!dryRun && setup.busy()) throw new Error('Wait until imports, fetches and generation finish before cleaning storage');
    const result = await cleanStorage(db, setup.places.catalog, setup.config(), { target, dryRun });
    if (!dryRun) setup.invalidateStorage();
    return sendJson(res, 200, result);
  }
  if (setup && req.method === 'POST' && url.pathname === '/api/storage/compact') {
    const { target, dryRun = true } = await readJson(req);
    if (!dryRun && setup.busy()) throw new Error('Wait until imports, fetches and generation finish before optimizing storage');
    const result = await compactStorage(db, setup.places.catalog, setup.config(), { target, dryRun });
    if (!dryRun) setup.invalidateStorage();
    return sendJson(res, 200, result);
  }
  if (setup && req.method === 'POST' && url.pathname === '/api/storage/backup') {
    const { targetDir, tier = 'with-masters', dryRun = false, verify = false } = await readJson(req);
    if (verify) return sendJson(res, 200, verifyBackup(targetDir));
    return sendJson(res, 200, runBackup(db, setup.places.catalog, setup.config(), { tier, target: targetDir, dryRun }));
  }
  if (setup && req.method === 'POST' && url.pathname === '/api/storage/archive') {
    const { target, archiveDir, olderThanDays = 0, dryRun = true } = await readJson(req);
    if (!dryRun && setup.busy()) throw new Error('Wait until imports, fetches and generation finish before archiving');
    const result = await archiveGenerated(setup.places.catalog, setup.config(), { target, archiveDir, olderThanDays, dryRun });
    if (!dryRun) setup.invalidateStorage();
    return sendJson(res, 200, result);
  }
  sendJson(res, 404, { error: 'Not found' });
}

function profileServer(server) {
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  let last = performance.eventLoopUtilization();
  let lastCpu = process.threadCpuUsage();
  const ms = ns => Math.round(ns / 1e6);
  const timer = setInterval(() => {
    const now = performance.eventLoopUtilization();
    const cpu = process.threadCpuUsage();
    const { active, idle } = performance.eventLoopUtilization(now, last);
    console.error(`server profile ${JSON.stringify({ at: new Date().toISOString(), port: server.address().port,
      windowMs: Math.round(active + idle), activeMs: Math.round(active), threadCpuMs: Math.round((cpu.user + cpu.system - lastCpu.user - lastCpu.system) / 1000),
      lagP95Ms: ms(lag.percentile(95)), lagMaxMs: ms(lag.max) })}`);
    last = now;
    lastCpu = cpu;
    lag.reset();
  }, 10_000).unref();
  server.once('close', () => { clearInterval(timer); lag.disable(); });
}

// fetching holds the stage worker, scratch and cache directories that adding to a project from the page needs, and the
// catalog file whose lock keeps it from starting a scratch editor while the import runs one. importing holds the settings
// the import runs with when started from the page. reopen makes changed settings take effect.
export function serve(db, previewDir, port, embedder, fetching, importing, soundSettings, reopen) {
  const adds = fetchJobs(db, fetching);
  const selection = { current: [] };
  const imports = importing && importJob(db, embedder, importing);
  const sounds = soundSettings && customPacks(db, soundSettings.file, soundSettings.generatedSounds);
  const generation = sounds && generationJobs(db, previewDir, sounds, soundSettings);
  const meshes = sounds && meshJobs(db, previewDir, sounds, soundSettings, generation,
    // The desktop window reads this line, and shows it when nobody is looking.
    process.env.SUPPLYDROP_DESKTOP === '1' ? note => console.log(JSON.stringify({ notify: note })) : undefined);
  // Import embeds its packs itself. What was generated since is embedded when the assets are next listed, for the search after.
  let embedding;
  let embeddedRevision = -1;
  const embedGenerated = () => {
    const rev = workRevision(db);
    if (rev === embeddedRevision) return;
    return embedding ??= (async () => {
      for (const { pack } of sounds.list()) await embedAssets(db, embedder, { pack });
      embeddedRevision = rev;
    })().catch(error => console.error(`supplydrop: could not embed generated assets: ${error.message}`)).finally(() => { embedding = undefined; });
  };
  let agentInstance;
  let agentPromise;
  const agent = soundSettings && (() => agentPromise ??= import('./agent.js').then(({ catalogAgent }) =>
    agentInstance = catalogAgent(db, previewDir, embedder, selection, { packs: sounds, sounds: generation, meshes }, soundSettings.file)));
  const busy = () => Boolean(imports?.busy() || generation?.busy() || meshes?.busy() || adds.list().jobs.some(job => !job.endedAt));
  // Takes effect at once, so that models can be set up during an import, which has none of them open.
  const useModels = async folder => {
    if (meshes.installing()) throw new Error('Wait until the models are installed');
    if (meshes.busy() || generation.busy()) throw new Error('Wait until nothing is being generated');
    await Promise.all([meshes.unload(), generation.unload()]);
    meshes.useFolder(folder);
    generation.useFolder(folder);
    if (fetching) fetching.meshModels = folder;
  };
  // At once too: a long import or generation shouldn't keep anyone from choosing who describes and checks.
  const useAgents = config => {
    meshes.useAgents(chosenLlms(config));
    imports?.useAgents(visionsOf(config.vision));
  };
  let cachedStorage = null;
  let cachedStorageAt = 0;
  const currentConfig = () => ({ ...soundSettings, ...readConfig(configFile()) });
  const setup = reopen && { reopen, busy, useModels, useAgents, startedAt: Date.now(), config: currentConfig,
    invalidateStorage: () => { cachedStorage = null; },
    async storage(refresh = false) {
      if (!refresh && cachedStorage && Date.now() - cachedStorageAt < 60_000) return cachedStorage;
      cachedStorage = await storageSummary(db, soundSettings.file, currentConfig());
      cachedStorageAt = Date.now();
      return cachedStorage;
    },
    places: { settings: configFile(), catalog: soundSettings.file, made: sounds.root, log: `${soundSettings.file}.queue.log` } };
  const server = createServer((req, res) => {
    if (embedder && sounds && req.url.startsWith('/api/search')) void embedGenerated();
    return route(db, previewDir, embedder, fetching, adds, imports, selection, sounds, generation, meshes, agent, setup, req, res)
    .catch(error => { if (!res.destroyed) sendJson(res, 400, { error: error.message }); });
  });
  return new Promise((done, fail) => {
    server.once('error', fail).listen(port, '127.0.0.1', async () => {
      if (process.env.SUPPLYDROP_PROFILE_IMPORT === '1') profileServer(server);
      meshes?.resume();
      if (fetching) {
        const prune = async (background = false) => {
          try {
            const lock = editorLock(fetching.catalog, { skipBusy: true });
            if (!lock) return;
            try { await pruneRetainedPacks(db, fetching.scratch, { background }); }
            finally { lock.close(); }
          } catch (error) { console.error(`supplydrop: could not clean the fetch cache: ${error.message}`); }
        };
        await prune(true);
        const timer = setInterval(() => void prune(), 15 * 60_000).unref();
        server.once('close', () => clearInterval(timer));
      }
      done(Object.assign(server, { imports, busy, stopFetch: adds.shutdown, // Together, since they wait in the same line.
        stopGeneration: () => Promise.all([meshes?.shutdown(), generation?.shutdown()]), stopInstalling: () => meshes?.stopInstalling(), stopAgent: () => agentInstance?.stop() }));
    });
  });
}
