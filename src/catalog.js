import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { convertMedia, roles } from './media.js';

export const kinds = ['static-mesh', 'skeletal-mesh', 'texture', 'material', 'decal', 'animation', 'vfx', 'sound'];
export const defaultDb = () => process.env.ASSET_BROWSER_DB || join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'asset-browser', 'catalog.sqlite');

export function openCatalog(file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS assets (
      id INTEGER PRIMARY KEY,
      pack TEXT NOT NULL,
      path TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      source TEXT NOT NULL,
      previews TEXT NOT NULL,
      previewKey TEXT NOT NULL,
      media TEXT NOT NULL DEFAULT '[]',
      caption TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      analyzer TEXT,
      embedding BLOB,
      embedder TEXT,
      UNIQUE(pack, path)
    );
    CREATE INDEX IF NOT EXISTS asset_analysis_cache ON assets(kind, previewKey, analyzer);
    CREATE TABLE IF NOT EXISTS picks (
      list TEXT NOT NULL,
      pack TEXT NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY(list, pack, path)
    );
    CREATE TABLE IF NOT EXISTS packages (
      pack TEXT NOT NULL,
      package TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      PRIMARY KEY(pack, package)
    );
    CREATE TABLE IF NOT EXISTS package_uses (
      pack TEXT NOT NULL,
      package TEXT NOT NULL,
      uses TEXT NOT NULL,
      PRIMARY KEY(pack, package, uses)
    );
    CREATE INDEX IF NOT EXISTS package_used_by ON package_uses(pack, uses);
    CREATE VIRTUAL TABLE IF NOT EXISTS asset_search USING fts5(
      name, source, caption, tags, tokenize = 'porter unicode61'
    );
  `);
  // Catalogs created before semantic search lack the embedding columns.
  if (!db.prepare('PRAGMA table_info(assets)').all().some(column => column.name === 'embedder')) {
    db.exec('ALTER TABLE assets ADD COLUMN embedding BLOB; ALTER TABLE assets ADD COLUMN embedder TEXT');
  }
  if (!db.prepare('PRAGMA table_info(assets)').all().some(column => column.name === 'media')) {
    db.exec("ALTER TABLE assets ADD COLUMN media TEXT NOT NULL DEFAULT '[]'");
  }
  return db;
}

function words(value) {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
}

// An Unreal object path is its package path plus ".ObjectName".
export const packageOf = path => path.replace(/\.[^/]*$/, '');
const leaf = path => path.split('/').at(-1);

// Names of the packages an asset uses count as metadata, so a mesh is found by its material.
function refreshSearch(db, asset) {
  const uses = db.prepare('SELECT uses FROM package_uses WHERE pack = ? AND package = ?').all(asset.pack, packageOf(asset.path));
  db.prepare('DELETE FROM asset_search WHERE rowid = ?').run(asset.id);
  db.prepare('INSERT INTO asset_search(rowid, name, source, caption, tags) VALUES (?, ?, ?, ?, ?)')
    .run(asset.id, words(asset.name), words(`${asset.path} ${asset.source} ${uses.map(row => leaf(row.uses)).join(' ')}`),
      asset.caption, JSON.parse(asset.tags).join(' '));
}

function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const nonempty = value => typeof value === 'string' && value.trim().length > 0;

// Writes bytes into the content-addressed store and returns the stored file name.
function store(previewDir, bytes, extension) {
  const filename = createHash('sha256').update(bytes).digest('hex') + extension;
  const image = join(previewDir, filename);
  mkdirSync(previewDir, { recursive: true });
  if (!existsSync(image)) writeFileSync(image, bytes);
  return filename;
}

// shortcut: converts four files at a time and re-encodes on every ingest; cache by source hash if re-ingests get slow.
async function convertAll(previewDir, jobs) {
  const queue = [...jobs];
  const worker = async () => {
    for (let job; (job = queue.shift());) {
      const { extension, bytes } = await convertMedia(job.role, job.input);
      Object.assign(job.entry, { file: store(previewDir, bytes, extension), bytes: bytes.length });
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
}

export async function ingest(db, file, previewDir) {
  const { pack, assets, packages } = JSON.parse(readFileSync(file, 'utf8'));
  if (!nonempty(pack) || !Array.isArray(assets)) throw new Error('Expected { pack: string, assets: array }');
  const graph = Object.entries(packages ?? {});
  for (const [name, entry] of graph) {
    if (!Array.isArray(entry?.uses) || !entry.uses.every(nonempty) || !Number.isInteger(entry.bytes) || entry.bytes < 0) {
      throw new Error(`Invalid package ${name}: expected { uses: string[], bytes: integer }`);
    }
  }
  const seen = new Set();
  const jobs = [];
  const records = assets.map((asset, index) => {
    const { path, name, kind, previews = [], media = [], metadata = {} } = asset ?? {};
    if (!nonempty(path) || !nonempty(name) || !kinds.includes(kind) || !Array.isArray(previews) || !previews.every(nonempty)
      || !Array.isArray(media) || !media.every(entry => roles.includes(entry?.role) && nonempty(entry.file))
      || !metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      throw new Error(`Invalid asset at index ${index}: expected path, name, kind, optional previews, media and metadata`);
    }
    if (seen.has(path)) throw new Error(`Duplicate asset path: ${path}`);
    seen.add(path);
    const images = previews.map(preview => {
      const input = resolve(dirname(file), preview);
      const bytes = readFileSync(input);
      const hash = createHash('sha256').update(bytes).digest('hex');
      const extension = extname(input).toLowerCase();
      if (!['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) throw new Error(`Unsupported preview format: ${input}`);
      return store(previewDir, bytes, extension);
    });
    const stored = media.map(({ role }) => ({ role }));
    media.forEach(({ role, file: from }, i) => jobs.push({ role, input: resolve(dirname(file), from), entry: stored[i] }));
    return { path, name, kind, source: JSON.stringify(metadata), previews: JSON.stringify(images), previewKey: images.join(':'), media: stored };
  });
  await convertAll(previewDir, jobs);
  // A sound cue has no audio of its own, so it plays the first sound wave it uses.
  const audioByPackage = new Map(records.filter(row => row.media.some(m => m.role === 'audio')).map(row => [packageOf(row.path), row.media]));
  const mediaOf = row => row.kind !== 'sound' || row.media.length ? row.media
    : (packages?.[packageOf(row.path)]?.uses ?? []).map(used => audioByPackage.get(used)).find(Boolean) ?? [];
  return transaction(db, () => {
    db.prepare('DELETE FROM packages WHERE pack = ?').run(pack);
    db.prepare('DELETE FROM package_uses WHERE pack = ?').run(pack);
    const addPackage = db.prepare('INSERT INTO packages(pack, package, bytes) VALUES (?, ?, ?)');
    const addUse = db.prepare('INSERT OR IGNORE INTO package_uses(pack, package, uses) VALUES (?, ?, ?)');
    for (const [name, { uses, bytes }] of graph) {
      addPackage.run(pack, name, bytes);
      for (const used of uses) addUse.run(pack, name, used);
    }
    const upsert = db.prepare(`INSERT INTO assets(pack, path, name, kind, source, previews, previewKey, media)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(pack, path) DO UPDATE SET
      name = excluded.name, kind = excluded.kind, source = excluded.source, previews = excluded.previews, previewKey = excluded.previewKey,
      media = excluded.media,
      caption = CASE WHEN assets.previewKey = excluded.previewKey AND assets.kind = excluded.kind THEN assets.caption ELSE '' END,
      tags = CASE WHEN assets.previewKey = excluded.previewKey AND assets.kind = excluded.kind THEN assets.tags ELSE '[]' END,
      analyzer = CASE WHEN assets.previewKey = excluded.previewKey AND assets.kind = excluded.kind THEN assets.analyzer END,
      embedder = CASE WHEN assets.previewKey = excluded.previewKey AND assets.kind = excluded.kind AND assets.name = excluded.name
        THEN assets.embedder END
      RETURNING *`);
    for (const row of records) refreshSearch(db, upsert.get(pack, row.path, row.name, row.kind, row.source, row.previews, row.previewKey, JSON.stringify(mediaOf(row))));
    let removed = 0;
    for (const { id, path } of db.prepare('SELECT id, path FROM assets WHERE pack = ?').all(pack)) {
      if (seen.has(path)) continue;
      db.prepare('DELETE FROM asset_search WHERE rowid = ?').run(id);
      db.prepare('DELETE FROM assets WHERE id = ?').run(id);
      removed++;
    }
    return { pack, indexed: records.length, removed, withPreviews: records.filter(row => row.previewKey).length, packages: graph.length,
      mediaBytes: jobs.reduce((sum, job) => sum + job.entry.bytes, 0) };
  });
}

export function saveAnalyses(db, analyzer, labels) {
  return transaction(db, () => {
    const update = db.prepare(`UPDATE assets SET analyzer = ?, caption = ?, tags = ?, embedding = NULL, embedder = NULL
      WHERE id = ? AND pack = ? AND path = ? AND kind = ? AND previewKey = ? RETURNING *`);
    let saved = 0;
    for (const { asset, caption, tags } of labels) {
      const row = update.get(analyzer, caption, JSON.stringify(tags), asset.id, asset.pack, asset.path, asset.kind, asset.previewKey);
      if (!row) continue;
      refreshSearch(db, row);
      saved++;
    }
    return saved;
  });
}

export function saveAnalysis(db, asset, analyzer, label) {
  return Boolean(saveAnalyses(db, analyzer, [{ ...label, asset }]));
}

export function coverage(db, { pack = null, kind = null } = {}) {
  return db.prepare(`SELECT pack, kind, count(*) AS total, sum(previewKey <> '') AS withPreviews,
      sum(caption <> '') AS analyzed, sum(analyzer IS NOT NULL AND caption = '') AS unusable FROM assets
      WHERE (? IS NULL OR pack = ?) AND (? IS NULL OR kind = ?) GROUP BY pack, kind ORDER BY pack, kind`)
    .all(pack, pack, kind, kind);
}

const present = (previewDir, { source, previews, media, tags, direct, ...row }) => ({
  ...row, ...(direct === undefined ? {} : { match: direct ? 'direct' : 'related' }),
  tags: JSON.parse(tags), metadata: JSON.parse(source),
  previews: JSON.parse(previews).map(filename => join(previewDir, filename)),
  media: JSON.parse(media).map(entry => ({ ...entry, file: join(previewDir, entry.file) })),
});

const columns = 'a.pack, a.path, a.name, a.kind, a.source, a.previews, a.media, a.caption, a.tags, a.analyzer';

const embeddingText = asset => ({
  title: words(asset.name), text: asset.caption ? `${asset.caption} Tags: ${JSON.parse(asset.tags).join(', ')}` : 'none',
});

// Embeds assets whose name, caption or tags changed since their last embedding.
export async function embedAssets(db, embedder, { pack = null, limit = -1 } = {}) {
  const rows = db.prepare(`SELECT id, name, caption, tags FROM assets WHERE embedder IS NOT ? AND (? IS NULL OR pack = ?)
    ORDER BY id LIMIT ?`).all(embedder.id, pack, pack, limit);
  const save = db.prepare(`UPDATE assets SET embedding = ?, embedder = ? WHERE id = ? AND name = ? AND caption = ? AND tags = ?`);
  let embedded = 0;
  for (let i = 0; i < rows.length; i += 64) {
    const batch = rows.slice(i, i + 64);
    const vectors = await embedder.embedDocuments(batch.map(embeddingText));
    embedded += transaction(db, () => batch.reduce((n, row, j) =>
      n + save.run(new Uint8Array(vectors[j].buffer, vectors[j].byteOffset, vectors[j].byteLength), embedder.id,
        row.id, row.name, row.caption, row.tags).changes, 0));
  }
  return { embedder: embedder.id, selected: rows.length, embedded };
}

// shortcut: scans every stored vector per query; fine to ~100k assets, then add a vector index.
async function related(db, embedder, query, filters, direct) {
  const rows = db.prepare(`SELECT id, embedding FROM assets WHERE embedder = ? AND (? IS NULL OR pack = ?) AND (? IS NULL OR kind = ?)`)
    .all(embedder.id, ...filters).filter(row => !direct.has(row.id));
  if (!rows.length) return [];
  const target = await embedder.embedQuery(query);
  return rows.map(({ id, embedding }) => {
    const vector = new Float32Array(embedding.slice().buffer);
    return { id, score: vector.reduce((sum, value, i) => sum + value * target[i], 0) };
  }).filter(row => row.score >= embedder.minScore).sort((a, b) => b.score - a.score).slice(0, 200).map(row => row.id);
}

// An empty query lists everything, so packs without captions can still be browsed by eye.
// Word matches come first as "direct", then assets with a similar meaning as "related". Words match by prefix, and
// assets with images lead, then hits in name, caption or tags outrank hits only in metadata such as the pack title.
export async function search(db, query, { pack = null, kind = null, limit, offset }, previewDir, embedder) {
  const terms = words(query).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const filters = [pack, pack, kind, kind];
  if (!terms.length) {
    if (query.trim()) throw new Error('Search needs at least one word');
    const rows = db.prepare(`SELECT ${columns} FROM assets a WHERE (? IS NULL OR pack = ?) AND (? IS NULL OR kind = ?)
      ORDER BY previewKey = '', pack, path LIMIT ? OFFSET ?`).all(...filters, limit + 1, offset);
    return { results: rows.slice(0, limit).map(row => present(previewDir, row)), nextOffset: rows.length > limit ? offset + limit : null };
  }
  const match = terms.map(term => `"${term}"*`).join(' AND ');
  const direct = db.prepare(`SELECT a.id FROM asset_search JOIN assets a ON a.id = asset_search.rowid
      WHERE asset_search MATCH ? AND (? IS NULL OR pack = ?) AND (? IS NULL OR kind = ?)
      ORDER BY previewKey = '', a.id NOT IN (SELECT rowid FROM asset_search WHERE asset_search MATCH ?),
        bm25(asset_search, 6, 0.3, 2, 4), pack, path`)
    .all(match, ...filters, `{name caption tags} : (${match})`).map(row => row.id);
  const ids = [...direct, ...await related(db, embedder, query, filters, new Set(direct))];
  const get = db.prepare(`SELECT ${columns} FROM assets a WHERE id = ?`);
  const results = ids.slice(offset, offset + limit).map((id, i) => present(previewDir, { ...get.get(id), direct: offset + i < direct.length }));
  return { results, nextOffset: ids.length > offset + limit ? offset + limit : null };
}

// Packages that are not catalog assets (skeletons, material functions) come back as { path, name } only.
export function links(db, pack, path, previewDir) {
  const get = db.prepare(`SELECT ${columns} FROM assets a WHERE pack = ? AND path = ?`);
  const resolve = packageName => {
    const row = get.get(pack, `${packageName}.${leaf(packageName)}`);
    return row ? present(previewDir, row) : { path: packageName, name: leaf(packageName) };
  };
  const packageName = packageOf(path);
  return {
    uses: db.prepare('SELECT uses AS p FROM package_uses WHERE pack = ? AND package = ? ORDER BY p').all(pack, packageName).map(r => resolve(r.p)),
    usedBy: db.prepare('SELECT package AS p FROM package_uses WHERE pack = ? AND uses = ? ORDER BY p').all(pack, packageName).map(r => resolve(r.p)),
  };
}

// What the viewer draws: the model or animation, the meshes in the pack with a model that share an animation's skeleton
// and the one it plays on (the chosen one, else the first), and each material slot's textures by map, inherited from
// parent materials.
export function scene(db, pack, path, previewDir, chosenMesh = null) {
  const get = db.prepare('SELECT kind, source, media FROM assets WHERE pack = ? AND path = ?');
  const file = (row, role) => {
    const entry = row && JSON.parse(row.media).find(m => m.role === role);
    return entry ? join(previewDir, entry.file) : null;
  };
  const maps = materialPath => {
    const row = get.get(pack, materialPath);
    if (!row) return {};
    const { parent, textureMaps = {} } = JSON.parse(row.source);
    const own = Object.entries(textureMaps).map(([map, texture]) => [map, file(get.get(pack, texture), 'texture')])
      .filter(([, texture]) => texture);
    return { ...parent && maps(parent), ...Object.fromEntries(own) };
  };
  const asset = get.get(pack, path);
  if (!asset) throw new Error(`No asset ${path} in pack ${pack}`);
  const { Skeleton } = JSON.parse(asset.source);
  const meshes = asset.kind !== 'animation' || !Skeleton ? [] : db.prepare(`SELECT path, name, source, media FROM assets
    WHERE pack = ? AND kind = 'skeletal-mesh' AND json_extract(source, '$.Skeleton') = ? AND media LIKE '%"model"%'
    ORDER BY path`).all(pack, Skeleton);
  const mesh = asset.kind !== 'animation' ? asset : meshes.find(m => m.path === chosenMesh) ?? meshes[0];
  const slots = asset.kind === 'material' ? [path] : mesh ? JSON.parse(mesh.source).materialSlots ?? [] : [];
  return {
    model: file(mesh, 'model'),
    animation: file(asset, 'animation'),
    mesh: asset.kind === 'animation' ? mesh?.path ?? null : null,
    meshes: meshes.map(m => ({ path: m.path, name: m.name })),
    materials: Object.fromEntries(slots.map(slot => [leaf(packageOf(slot)), maps(slot)])),
  };
}

export function packs(db) {
  return db.prepare(`SELECT pack, coalesce(max(json_extract(source, '$.fabTitle')), pack) AS title, count(*) AS assets
    FROM assets GROUP BY pack ORDER BY title`).all();
}

export function pickLists(db) {
  return db.prepare('SELECT list, count(*) AS assets FROM picks GROUP BY list ORDER BY list').all();
}

export function picks(db, list, previewDir) {
  return db.prepare(`SELECT ${columns} FROM picks p JOIN assets a ON a.pack = p.pack AND a.path = p.path
    WHERE p.list = ? ORDER BY a.pack, a.path`).all(list).map(row => present(previewDir, row));
}

export function setPick(db, { list, pack, path, picked }) {
  if (!nonempty(list) || typeof picked !== 'boolean') throw new Error('Expected { list, pack, path, picked: boolean }');
  if (!picked) return db.prepare('DELETE FROM picks WHERE list = ? AND pack = ? AND path = ?').run(list, pack, path).changes > 0;
  if (!db.prepare('SELECT 1 FROM assets WHERE pack = ? AND path = ?').get(pack, path)) throw new Error(`Unknown asset: ${path}`);
  return db.prepare('INSERT OR IGNORE INTO picks(list, pack, path) VALUES (?, ?, ?)').run(list, pack, path).changes > 0;
}
