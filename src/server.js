import { createReadStream, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';
import { kinds, packs, pickLists, picks, search, setPick } from './catalog.js';

const page = readFileSync(new URL('./ui.html', import.meta.url));
const imageTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

// The page gets preview URLs, not paths on this machine.
const forPage = asset => ({ ...asset, previews: asset.previews.map(file => `/previews/${basename(file)}`) });

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function route(db, previewDir, embedder, req, res) {
  const url = new URL(req.url, 'http://localhost');
  const preview = url.pathname.match(/^\/previews\/([0-9a-f]{64})(\.png|\.jpe?g|\.webp)$/);
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(page);
  }
  if (req.method === 'GET' && preview) {
    res.writeHead(200, { 'Content-Type': imageTypes[preview[2]], 'Cache-Control': 'max-age=31536000, immutable' });
    return createReadStream(join(previewDir, preview[1] + preview[2])).on('error', () => res.end()).pipe(res);
  }
  if (req.method === 'GET' && url.pathname === '/api/packs') return sendJson(res, 200, { packs: packs(db), kinds, lists: pickLists(db) });
  if (req.method === 'GET' && url.pathname === '/api/search') {
    const q = url.searchParams;
    const result = await search(db, q.get('q') ?? '', { pack: q.get('pack') || null, kind: q.get('kind') || null,
      limit: 60, offset: Number(q.get('offset')) || 0 }, previewDir, embedder);
    return sendJson(res, 200, { ...result, results: result.results.map(forPage) });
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
