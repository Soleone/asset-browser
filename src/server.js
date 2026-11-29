import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, extname, join } from 'node:path';
import { describe, kinds, links, packs, pickLists, picks, scene, search, setPick } from './catalog.js';

// The page is the web/ app, built by `npm run build`.
const site = new URL('../web/dist/', import.meta.url).pathname;
const mediaTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.glb': 'model/gltf-binary', '.ogg': 'audio/ogg' };
const siteTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2' };

// The page gets preview URLs, not paths on this machine.
const pageUrl = file => file && `/previews/${basename(file)}`;
const forPage = asset => ({ ...asset, facts: describe(asset).facts, previews: asset.previews.map(pageUrl),
  media: asset.media.map(entry => ({ ...entry, file: pageUrl(entry.file) })) });

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function route(db, previewDir, embedder, req, res) {
  const url = new URL(req.url, 'http://localhost');
  const preview = url.pathname.match(/^\/previews\/([0-9a-f]{64})(\.png|\.jpe?g|\.webp|\.glb|\.ogg)$/);
  const asset = url.pathname === '/' ? 'index.html' : url.pathname.match(/^\/((?:assets\/)?[\w.-]+)$/)?.[1];
  if (req.method === 'GET' && asset && siteTypes[extname(asset)] && existsSync(join(site, asset))) {
    res.writeHead(200, { 'Content-Type': siteTypes[extname(asset)] });
    return createReadStream(join(site, asset)).pipe(res);
  }
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(503, { 'Content-Type': 'text/plain' });
    return res.end('The Asset Browser page is not built. Run npm run build in the asset-browser checkout.');
  }
  if (req.method === 'GET' && preview) {
    res.writeHead(200, { 'Content-Type': mediaTypes[preview[2]], 'Cache-Control': 'max-age=31536000, immutable' });
    return createReadStream(join(previewDir, preview[1] + preview[2])).on('error', () => res.end()).pipe(res);
  }
  if (req.method === 'GET' && url.pathname === '/api/packs') return sendJson(res, 200, { packs: packs(db), kinds, lists: pickLists(db) });
  if (req.method === 'GET' && url.pathname === '/api/search') {
    const q = url.searchParams;
    const result = await search(db, q.get('q') ?? '', { pack: q.get('pack') || null, kind: q.get('kind') || null,
      cues: q.get('cues') !== 'hidden', limit: 60, offset: Number(q.get('offset')) || 0 }, previewDir, embedder);
    return sendJson(res, 200, { ...result, results: result.results.map(forPage) });
  }
  if (req.method === 'GET' && url.pathname === '/api/links') {
    const found = links(db, url.searchParams.get('pack') ?? '', url.searchParams.get('path') ?? '', previewDir);
    const page = item => item.kind ? forPage(item) : item;
    return sendJson(res, 200, { uses: found.uses.map(page), usedBy: found.usedBy.map(page) });
  }
  if (req.method === 'GET' && url.pathname === '/api/scene') {
    const found = scene(db, url.searchParams.get('pack') ?? '', url.searchParams.get('path') ?? '', previewDir,
      { mesh: url.searchParams.get('mesh'), candidates: url.searchParams.getAll('candidate') });
    const materials = Object.fromEntries(Object.entries(found.materials).map(([name, maps]) =>
      [name, Object.fromEntries(Object.entries(maps).map(([map, file]) => [map, pageUrl(file)]))]));
    return sendJson(res, 200, { ...found, model: pageUrl(found.model), animation: pageUrl(found.animation), materials });
  }
  if (req.method === 'GET' && url.pathname === '/api/picks') {
    return sendJson(res, 200, { lists: pickLists(db), results: picks(db, url.searchParams.get('list') ?? '', previewDir).map(forPage) });
  }
  if (req.method === 'POST' && url.pathname === '/api/picks') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    return sendJson(res, 200, { changed: setPick(db, JSON.parse(raw)) });
  }
  sendJson(res, 404, { error: 'Not found' });
}

export function serve(db, previewDir, port, embedder) {
  const server = createServer((req, res) => route(db, previewDir, embedder, req, res)
    .catch(error => sendJson(res, 400, { error: error.message })));
  return new Promise((done, fail) => {
    server.once('error', fail).listen(port, '127.0.0.1', () => done(server));
  });
}
