import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as letOthersRun } from 'node:timers/promises';
import { readRigs, rigOf } from './rigs.js';
import { initSteps, inputOf, pending, record, redoneFirst, stateOf, steps } from './steps.js';

export const kinds = ['static-mesh', 'skeletal-mesh', 'texture', 'material', 'decal', 'animation', 'vfx', 'sound'];
export const defaultDb = () => process.env.SUPPLYDROP_DB || join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'supplydrop', 'catalog.sqlite');

// Raise it when the schema below changes. A catalog at this version opens without taking the write lock.
const schemaVersion = 11;

export function openCatalog(file, { readOnly = false } = {}) {
  if (!readOnly) mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { readOnly });
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA cache_size = -65536; PRAGMA temp_store = MEMORY');
  // A short fingerprint of several values, for step inputs such as the text an embedding was made from.
  db.function('digest', { deterministic: true, varargs: true }, (...values) => createHash('sha1').update(values.join('\0')).digest('hex'));
  const version = () => db.prepare('PRAGMA user_version').get().user_version;
  if (version() > schemaVersion) {
    db.close();
    throw new Error(`A newer Supplydrop made changes to ${file} that this version can't read. Update Supplydrop to open it.`);
  }
  if (readOnly) return db;
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL');
  // Two processes opening an older catalog at once both added the same column, and one failed. The write lock makes the
  // second wait, then find the schema current.
  if (version() !== schemaVersion) transaction(db, () => {
    if (version() === schemaVersion) return;
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'assets'").get()) backUp(file);
    migrate(db);
  });
  return db;
}

// Keeps the catalog as it was before the last upgrade, in <file>.backup. It reads through a connection of its own, since
// the caller holds the write lock and SQLite doesn't copy from inside a transaction.
function backUp(file) {
  const copy = `${file}.backup`;
  const partial = `${copy}.partial`;
  rmSync(partial, { force: true });
  const db = new DatabaseSync(file, { readOnly: true });
  try { db.prepare('VACUUM INTO ?').run(partial); }
  finally { db.close(); }
  renameSync(partial, copy);
}

function migrate(db) {
  db.exec(`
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
    CREATE INDEX IF NOT EXISTS asset_skeleton ON assets(json_extract(source, '$.Skeleton'));
    CREATE INDEX IF NOT EXISTS asset_browse ON assets((previewKey = ''), pack, path, kind);
    CREATE INDEX IF NOT EXISTS asset_browse_pack ON assets(pack, (previewKey = ''), path, kind);
    CREATE INDEX IF NOT EXISTS asset_browse_kind ON assets(kind, (previewKey = ''), pack, path);
    CREATE TABLE IF NOT EXISTS picks (
      list TEXT NOT NULL,
      pack TEXT NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY(list, pack, path)
    );
    -- Tags set by hand, kept apart from the labeler's tags in assets so labeling again never changes them.
    CREATE TABLE IF NOT EXISTS user_tags (
      pack TEXT NOT NULL,
      path TEXT NOT NULL,
      tag TEXT NOT NULL,
      PRIMARY KEY(pack, path, tag)
    );
    CREATE INDEX IF NOT EXISTS user_tag_assets ON user_tags(tag, pack, path);
    -- What an asset is for in a project, in your words. A label outlives its project being taken off the list.
    CREATE TABLE IF NOT EXISTS asset_labels (
      pack TEXT NOT NULL,
      path TEXT NOT NULL,
      project TEXT NOT NULL,
      label TEXT NOT NULL,
      labeledAt TEXT NOT NULL,
      PRIMARY KEY(pack, path, project)
    );
    CREATE TABLE IF NOT EXISTS lists (
      list TEXT PRIMARY KEY
    );
    -- Clips that play together, one for each role such as Idle or Walk. A clip whose pack is gone keeps its row, so the
    -- page can say what is missing.
    CREATE TABLE IF NOT EXISTS motion_sets (
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      pack TEXT NOT NULL,
      path TEXT NOT NULL,
      PRIMARY KEY(name, role)
    );
    -- The set each character uses. Several can share one, and one that is used can be empty.
    CREATE TABLE IF NOT EXISTS motion_set_uses (
      pack TEXT NOT NULL,
      path TEXT NOT NULL,
      name TEXT NOT NULL,
      PRIMARY KEY(pack, path)
    );
    -- Where you filed a clip whose name told the page the wrong category. By lowercase name, since many packs ship the
    -- same clip and the page shows one of them.
    CREATE TABLE IF NOT EXISTS clip_categories (
      name TEXT PRIMARY KEY,
      category TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pack_preferences (
      pack TEXT NOT NULL PRIMARY KEY,
      favorite INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0,
      keep INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS projects (
      name TEXT PRIMARY KEY,
      file TEXT NOT NULL UNIQUE
    );
    -- What Generate adds to prompts for a project: a general note, one per medium, the style its pictures are drawn in and
    -- the ids of example pictures. Outlives its project like a label.
    CREATE TABLE IF NOT EXISTS project_briefs (
      project TEXT PRIMARY KEY,
      revision INTEGER NOT NULL,
      general TEXT NOT NULL,
      cues TEXT NOT NULL,
      style TEXT NOT NULL DEFAULT '',
      pictures TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS folders (
      path TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS pack_revisions (
      pack TEXT NOT NULL PRIMARY KEY,
      revision TEXT NOT NULL
    );
    -- Which mannequin the bones of a pack's skeleton match, null for neither, and its leg length in meters.
    CREATE TABLE IF NOT EXISTS rigs (
      pack TEXT NOT NULL,
      skeleton TEXT NOT NULL,
      rig TEXT,
      legs REAL,
      PRIMARY KEY(pack, skeleton)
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
  if (!db.prepare('PRAGMA table_info(assets)').all().some(column => column.name === 'soundVector')) {
    db.exec('ALTER TABLE assets ADD COLUMN soundVector BLOB');
  }
  if (!db.prepare('PRAGMA table_info(project_briefs)').all().some(column => column.name === 'style')) {
    db.exec("ALTER TABLE project_briefs ADD COLUMN style TEXT NOT NULL DEFAULT ''; ALTER TABLE project_briefs ADD COLUMN pictures TEXT NOT NULL DEFAULT '[]'");
  }
  db.exec(`CREATE INDEX IF NOT EXISTS asset_pack_summary ON assets(pack, path, json_extract(source, '$.fabTitle'), (media != '[]'));
    CREATE INDEX IF NOT EXISTS asset_path ON assets(path);
    CREATE INDEX IF NOT EXISTS asset_labels_project ON asset_labels(project, labeledAt);`);
  db.exec(`CREATE TABLE IF NOT EXISTS work_revision (n INTEGER NOT NULL);
    INSERT INTO work_revision SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM work_revision);
    CREATE TRIGGER IF NOT EXISTS asset_added AFTER INSERT ON assets BEGIN UPDATE work_revision SET n = n + 1; END;
    CREATE TRIGGER IF NOT EXISTS asset_media_changed AFTER UPDATE OF media ON assets BEGIN UPDATE work_revision SET n = n + 1; END;`);
  initSteps(db);
  db.exec('CREATE TRIGGER IF NOT EXISTS step_redone AFTER DELETE ON asset_steps BEGIN UPDATE work_revision SET n = n + 1; END');
  db.exec(`PRAGMA user_version = ${schemaVersion}`);
}

function words(value) {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
}

// An Unreal object path is its package path plus ".ObjectName".
export const packageOf = path => path.replace(/\.[^/]*$/, '');
const leaf = path => path.split('/').at(-1);

const searchStmts = new WeakMap();

// Names of the packages an asset uses count as metadata, so a mesh is found by its material. Words match your tags and
// labels as well as the AI's tags.
function refreshSearch(db, asset) {
  let stmts = searchStmts.get(db);
  if (!stmts) {
    stmts = {
      uses: db.prepare('SELECT uses FROM package_uses WHERE pack = ? AND package = ?'),
      userTags: db.prepare('SELECT tag FROM user_tags WHERE pack = ? AND path = ?'),
      labels: db.prepare('SELECT label FROM asset_labels WHERE pack = ? AND path = ?'),
      del: db.prepare('DELETE FROM asset_search WHERE rowid = ?'),
      ins: db.prepare('INSERT INTO asset_search(rowid, name, source, caption, tags) VALUES (?, ?, ?, ?, ?)'),
    };
    searchStmts.set(db, stmts);
  }
  const uses = stmts.uses.all(asset.pack, packageOf(asset.path));
  const userTags = stmts.userTags.all(asset.pack, asset.path).map(row => row.tag);
  const labels = stmts.labels.all(asset.pack, asset.path).map(row => row.label);
  stmts.del.run(asset.id);
  stmts.ins.run(asset.id, words(asset.name), words(`${asset.path} ${asset.source} ${uses.map(row => leaf(row.uses)).join(' ')}`),
    asset.caption, [...JSON.parse(asset.tags), ...userTags, ...labels].join(' '));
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
// A material is baked onto Unreal's preview sphere, which the viewer dresses meshes with.
const roles = ['model', 'animation', 'texture', 'audio', 'material'];

// Writes bytes into the content-addressed store and returns the stored file name.
export function store(previewDir, bytes, extension) {
  const filename = createHash('sha256').update(bytes).digest('hex') + extension;
  const image = join(previewDir, filename);
  if (!existsSync(previewDir)) mkdirSync(previewDir, { recursive: true });
  if (!existsSync(image)) writeFileSync(image, bytes);
  return filename;
}

// shortcut: converts four files at a time and re-encodes on every ingest; cache by source hash if re-ingests get slow.
async function convertAll(previewDir, jobs, onProgress) {
  if (!jobs.length) return;
  onProgress?.('converting media', `0 of ${jobs.length} files`);
  const { convertMedia } = await import('./media.js');
  const queue = [...jobs];
  let converted = 0;
  const worker = async () => {
    for (let job; (job = queue.shift());) {
      const { extension, bytes } = await convertMedia(job.role, job.input);
      Object.assign(job.entry, { file: store(previewDir, bytes, extension), bytes: bytes.length });
      converted++;
      onProgress?.('converting media', `${converted} of ${jobs.length} files`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
}

export async function ingest(db, file, previewDir, onProgress) {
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
  const previewInputs = [];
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
      const extension = extname(input).toLowerCase();
      if (!['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) throw new Error(`Unsupported preview format: ${input}`);
      return { input, extension };
    });
    previewInputs.push(images);
    const stored = media.map(({ role }) => ({ role }));
    media.forEach(({ role, file: from }, i) => jobs.push({ role, input: resolve(dirname(file), from), entry: stored[i] }));
    return { path, name, kind, source: JSON.stringify(metadata), previews: '[]', previewKey: '', media: stored };
  });
  const { previewWebp } = await import('./media.js');
  const storedPreviews = new Map();
  for (let i = 0; i < records.length; i++) {
    const images = [];
    for (const { input, extension } of previewInputs[i]) {
      let storedName = storedPreviews.get(input);
      if (!storedName) {
        const bytes = readFileSync(input);
        const webp = extension === '.png' ? await previewWebp(bytes) : null;
        storedName = webp ? store(previewDir, webp, '.webp') : store(previewDir, bytes, extension);
        storedPreviews.set(input, storedName);
      }
      images.push(storedName);
    }
    records[i].previews = JSON.stringify(images);
    records[i].previewKey = images.join(':');
  }
  await convertAll(previewDir, jobs, onProgress);
  onProgress?.('writing catalog', `${records.length} assets`);
  const removed = saveAssets(db, pack, records, { packages: graph });
  return { pack, indexed: records.length, removed, withPreviews: records.filter(row => row.previewKey).length, packages: graph.length,
    mediaBytes: jobs.reduce((sum, job) => sum + job.entry.bytes, 0) };
}

// Saves a pack's assets, each { path, name, kind, source, previews, previewKey, media } with source and previews as JSON.
// packages, as [name, { uses, bytes }] pairs, replaces the pack's. prune removes the pack's other assets, and returns
// how many it removed.
export function saveAssets(db, pack, records, { packages = [], prune = true } = {}) {
  return transaction(db, () => {
    if (prune) db.prepare('INSERT OR REPLACE INTO pack_revisions VALUES (?, ?)').run(pack, randomUUID());
    db.prepare('DELETE FROM packages WHERE pack = ?').run(pack);
    db.prepare('DELETE FROM rigs WHERE pack = ?').run(pack);
    db.prepare('DELETE FROM package_uses WHERE pack = ?').run(pack);
    const addPackage = db.prepare('INSERT INTO packages(pack, package, bytes) VALUES (?, ?, ?)');
    const addUse = db.prepare('INSERT OR IGNORE INTO package_uses(pack, package, uses) VALUES (?, ?, ?)');
    for (const [name, { uses, bytes }] of packages) {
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
    for (const row of records) refreshSearch(db, upsert.get(pack, row.path, row.name, row.kind, row.source, row.previews, row.previewKey, JSON.stringify(row.media)));
    if (!prune) return 0;
    const seen = new Set(records.map(row => row.path));
    let removed = 0;
    for (const { id, path } of db.prepare('SELECT id, path FROM assets WHERE pack = ?').all(pack)) {
      if (seen.has(path)) continue;
      deleteAssetRow(db, id);
      removed++;
    }
    return removed;
  });
}

function deleteAssetRow(db, id) {
  db.prepare('DELETE FROM asset_search WHERE rowid = ?').run(id);
  db.prepare('DELETE FROM asset_steps WHERE asset = ?').run(id);
  db.prepare('DELETE FROM assets WHERE id = ?').run(id);
}

export function deleteAsset(db, { id, pack, path }) {
  transaction(db, () => {
    deleteAssetRow(db, id);
    db.prepare('DELETE FROM picks WHERE pack = ? AND path = ?').run(pack, path);
    db.prepare('DELETE FROM user_tags WHERE pack = ? AND path = ?').run(pack, path);
    db.prepare('DELETE FROM asset_labels WHERE pack = ? AND path = ?').run(pack, path);
    db.prepare('UPDATE work_revision SET n = n + 1').run();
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
      record(db, 'label', { id: row.id, input: row.previewKey }, analyzer);
      saved++;
    }
    return saved;
  });
}

// Assets the render command draws: models, animations and materials, until they have a render.
// A sound's caption comes from its audio, so a new caption replaces any tags and makes it searchable by that text.
export function saveSoundCaption(db, asset, producer, caption) {
  return transaction(db, () => {
    const row = db.prepare(`UPDATE assets SET caption = ?, tags = '[]', analyzer = ?, embedding = NULL, embedder = NULL
      WHERE id = ? AND media = ? RETURNING *`).get(caption, producer, asset.id, asset.media);
    if (!row) return false;
    refreshSearch(db, row);
    record(db, 'listen', asset, producer);
    return true;
  });
}

export function saveSoundVector(db, asset, vector) {
  return transaction(db, () => {
    if (!db.prepare('UPDATE assets SET soundVector = ? WHERE id = ? AND media = ?').run(new Uint8Array(vector.buffer), asset.id, asset.media).changes) return false;
    record(db, 'similar', asset, steps.similar.version);
    return true;
  });
}

// A redone pack goes first, then the pack with the fewest left, so packs finish one by one.
export function renderTargets(db, { pack = null, limit = -1 } = {}) {
  return db.prepare(`SELECT id, pack, path, kind, previews, previewKey, media, ${inputOf('render')} FROM assets a
    WHERE (? IS NULL OR pack = ?) AND ${pending('render')}
    ORDER BY ${redoneFirst('a.pack')}, count(*) OVER (PARTITION BY pack), pack, path LIMIT ?`).all(pack, pack, limit);
}

// Adds renders to an asset's media, unless an ingest replaced its media since it was read. shown puts the render
// before Unreal's thumbnail, for the grid and the labelers. An animation is labeled from its poses, so the label input
// (previewKey) changes and the asset is labeled again; so is one whose shown picture changed.
export function saveRenders(db, asset, entries, shown) {
  const previews = JSON.parse(asset.previews);
  if (shown) previews.unshift(entries[0].file);
  const poses = entries.find(entry => entry.role === 'poses');
  const previewKey = poses && asset.kind === 'animation' ? poses.file : previews.join(':');
  return transaction(db, () => {
    const row = db.prepare(`UPDATE assets SET media = ?, previews = ?, previewKey = ?,
      caption = CASE WHEN previewKey = ?3 THEN caption ELSE '' END, tags = CASE WHEN previewKey = ?3 THEN tags ELSE '[]' END,
      analyzer = CASE WHEN previewKey = ?3 THEN analyzer END, embedder = CASE WHEN previewKey = ?3 THEN embedder END
      WHERE id = ? AND media = ? RETURNING *`)
      .get(JSON.stringify([...JSON.parse(asset.media), ...entries]), JSON.stringify(previews), previewKey, asset.id, asset.media);
    if (row) refreshSearch(db, row);
    return Boolean(row);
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

const present = (previewDir, { source, previews, media, tags, userTags, labels, steps, direct, ...row }) => {
  const asset = { ...row, ...(direct === undefined ? {} : { match: direct ? 'direct' : 'related' }),
    aiTags: JSON.parse(tags), userTags: JSON.parse(userTags), labels: JSON.parse(labels), steps: JSON.parse(steps), metadata: JSON.parse(source),
    previews: JSON.parse(previews).map(filename => join(previewDir, filename)),
    media: JSON.parse(media).map(entry => ({ ...entry, file: join(previewDir, entry.file) })) };
  return { ...asset, text: describe(asset).text };
};

// A pack without a Fab title, such as a free download, is named by its folder under /Game. A pack from a folder source
// is that folder, so it is named like it.
const packTitle = (pack, path, fabTitle) => fabTitle ?? (/[\\/]/.test(pack) ? pack.split(/[\\/]/).at(-1)
  : path.split('/').length > 3 ? words(path.split('/')[2]) : pack);

// Unreal reports a sound that loops forever as 10000 seconds long.
const LOOPS_FOREVER = 10000;
// An object path, bare or as an asset registry tag such as /Script/Engine.Skeleton'/Game/S.S', reads as its name.
const objectName = value => typeof value === 'string' && value.startsWith('/')
  ? value.replace(/'$/, '').split('/').at(-1).split('.').at(-1) : value;
const factLabels = { unrealClass: 'Type', sizeCm: 'Size', durationSeconds: 'Length', SequenceLength: 'Length',
  sampleRate: 'Sample rate', lods: 'LODs', collisionShapes: 'Collision shapes', materialSlots: 'Materials',
  textureMaps: 'Textures', parent: 'Parent material', width: 'Resolution', srgb: 'sRGB', fabUrl: 'Fab page',
  fabNoAI: 'Fab NoAI', fabEngineVersion: 'Made for', unrealVersion: 'Exported with' };
// The pack line names the listing, Skeleton repeats skeleton and Resolution includes the height.
// stamp only tells a folder scan whether a file changed.
const unlisted = new Set(['fabListingId', 'fabTitle', 'skeleton', 'height', 'stamp']);
const factValue = (key, value, metadata) => {
  if (key === 'sizeCm') return `${value.map(n => n < 10 ? Math.round(n * 10) / 10 : Math.round(n)).join(' × ')} cm`;
  if (key === 'durationSeconds' || key === 'SequenceLength') return Number(value) >= LOOPS_FOREVER ? 'loops' : `${Number(value).toFixed(1)} s`;
  if (key === 'sampleRate') return `${value} Hz`;
  if (key === 'width') return `${value} × ${metadata.height}`;
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) return value.map(objectName).join(', ');
  if (value && typeof value === 'object') return Object.entries(value)
    // How a generated asset was made goes several levels deep. Only what reads as a word or a number is a fact.
    .filter(([, v]) => v !== null && typeof v !== 'object').map(([k, v]) => `${k} ${objectName(v)}`).join(', ');
  return String(objectName(value));
};

export function describeFacts(asset) {
  return [['Kind', asset.kind.replace('-', ' ')], ['Pack', packTitle(asset.pack, asset.path, asset.metadata.fabTitle)],
    ...Object.entries(asset.metadata).filter(([key, value]) => !unlisted.has(key) && value !== null && value !== '')
      .map(([key, value]) => [factLabels[key] ?? words(key).replace(/^./, c => c.toUpperCase()), factValue(key, value, asset.metadata)])];
}

// Everything known about an asset, as label and value pairs and as the text an agent reads in search results.
export function describe(asset) {
  const facts = describeFacts(asset);
  const analysis = asset.caption
    ? [['Caption', asset.caption], ['AI tags', asset.aiTags.join(', ')], ['Labeled by', asset.analyzer]]
    : [['Caption', 'not analyzed yet']];
  const yours = asset.userTags.length ? [['Your tags', asset.userTags.join(', ')]] : [];
  const labels = asset.labels.map(({ project, label }) => [`Label in ${project}`, label]);
  const text = [['Name', asset.name], ['Path', asset.path], ...labels, ...yours, ...analysis, ...facts].map(([label, value]) => `${label}: ${value}`).join('\n');
  return { facts, text };
}

// A sound cue or blend space has no audio or motion of its own, so it plays the first sound or clip it uses.
// Paths in a package sort between "<package>." and "<package>/", which keeps the lookup on the (pack, path) index.
const media = `CASE WHEN a.media != '[]' OR a.kind NOT IN ('sound', 'animation') THEN a.media
  ELSE coalesce((SELECT b.media FROM package_uses u JOIN assets b ON b.pack = u.pack
    AND b.path > u.uses || '.' AND b.path < u.uses || '/'
    WHERE u.pack = a.pack AND u.package = substr(a.path, 1, length(a.path) - length(a.name) - 1)
      AND b.kind = a.kind AND b.media != '[]' ORDER BY u.uses LIMIT 1), '[]') END`;

const rawColumns = `a.id, a.pack, a.path, a.name, a.kind, a.source, a.previews, a.previewKey, a.media AS ownMedia, ${media} AS media, a.caption, a.tags, a.analyzer`;

function stepState(input, version, recorded) {
  if (input === null || input === undefined) return { state: 'none', error: recorded?.error ?? null };
  if (!recorded) return { state: 'missing', error: null };
  if (recorded.input !== input || (version && recorded.producer !== version)) return { state: 'stale', error: recorded.error ?? null };
  if (recorded.error !== null && recorded.error !== undefined) return { state: 'failed', error: recorded.error };
  return { state: 'done', error: null };
}

function computeSteps(row, ownMedia, metadata, recorded) {
  const renderInput = row.kind === 'material' ? row.path
    : ownMedia.filter(m => m.role === 'model' || m.role === 'animation').map(m => m.file).join(':') || null;
  const audioInput = ownMedia.find(m => m.role === 'audio')?.file ?? null;
  const embedInput = createHash('sha1').update([row.name, row.caption, row.tags + (metadata.generated?.prompt ?? '')].join('\0')).digest('hex');
  return {
    render: stepState(renderInput, steps.render.version, recorded?.get('render')),
    label: stepState(row.previewKey || null, undefined, recorded?.get('label')),
    embed: stepState(embedInput, undefined, recorded?.get('embed')),
    similar: stepState(audioInput, steps.similar.version, recorded?.get('similar')),
    listen: stepState(audioInput, steps.listen.version, recorded?.get('listen')),
  };
}

// Hydrates a page of asset ids in 4 batched queries instead of N+1 queries with correlated subqueries.
function hydrateAssets(db, previewDir, ids, { direct, project, withAnimation = [], withAnimations = true } = {}) {
  if (!ids.length) return [];
  const jsonIds = JSON.stringify(ids);
  const rows = db.prepare(`SELECT ${rawColumns} FROM assets a WHERE a.id IN (SELECT value FROM json_each(?))`).all(jsonIds);
  const byId = new Map(rows.map(row => [row.id, row]));
  const stepMap = new Map();
  for (const row of db.prepare('SELECT asset, step, input, producer, error FROM asset_steps WHERE asset IN (SELECT value FROM json_each(?))').all(jsonIds)) {
    let map = stepMap.get(row.asset);
    if (!map) { map = new Map(); stepMap.set(row.asset, map); }
    map.set(row.step, row);
  }
  const tagMap = new Map();
  for (const row of db.prepare(`SELECT a.id, t.tag FROM assets a JOIN user_tags t ON t.pack = a.pack AND t.path = a.path
    WHERE a.id IN (SELECT value FROM json_each(?))`).all(jsonIds)) {
    let list = tagMap.get(row.id);
    if (!list) { list = []; tagMap.set(row.id, list); }
    list.push(row.tag);
  }
  const labelMap = new Map();
  for (const row of db.prepare(`SELECT a.id, l.project, l.label, l.labeledAt FROM assets a JOIN asset_labels l ON l.pack = a.pack AND l.path = a.path
    WHERE a.id IN (SELECT value FROM json_each(?)) ORDER BY l.labeledAt DESC`).all(jsonIds)) {
    let list = labelMap.get(row.id);
    if (!list) { list = []; labelMap.set(row.id, list); }
    list.push({ project: row.project, label: row.label, labeledAt: row.labeledAt });
  }
  const animCache = new Map();
  let countStmt;
  let matchingStmt;
  const animations = skeleton => {
    if (!animCache.has(skeleton)) {
      countStmt ??= db.prepare(`SELECT count(*) AS n FROM assets b WHERE b.kind = 'animation'
        AND json_extract(b.source, '$.Skeleton') = ? AND ${notComposite('b')}`);
      if (withAnimation.length) matchingStmt ??= db.prepare(`SELECT name FROM (${matchingAnimations}) WHERE skeleton = ? ORDER BY name`);
      animCache.set(skeleton, {
        count: countStmt.get(skeleton).n,
        ...(withAnimation.length && { matching: Object.fromEntries(withAnimation.map(phrase =>
          [phrase, matchingStmt.all(animationMatch(phrase), skeleton).map(row => row.name)])) }),
      });
    }
    return animCache.get(skeleton);
  };
  const results = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const row = byId.get(id);
    if (!row) continue;
    const metadata = JSON.parse(row.source);
    const ownMedia = JSON.parse(row.ownMedia);
    const resolvedMedia = row.media === row.ownMedia ? ownMedia : JSON.parse(row.media);
    const asset = {
      pack: row.pack, path: row.path, name: row.name, kind: row.kind, caption: row.caption, analyzer: row.analyzer,
      ...(direct === undefined ? {} : { match: direct(i) ? 'direct' : 'related' }),
      aiTags: JSON.parse(row.tags),
      userTags: tagMap.get(id) ?? [],
      labels: labelMap.get(id) ?? [],
      steps: computeSteps(row, ownMedia, metadata, stepMap.get(id)),
      metadata,
      previews: JSON.parse(row.previews).map(filename => join(previewDir, filename)),
      media: resolvedMedia.map(entry => ({ ...entry, file: join(previewDir, entry.file) })),
    };
    const full = { ...asset, text: describe(asset).text, ...(project && { inProject: project.has(id) }) };
    results.push(withAnimations && full.kind === 'skeletal-mesh' && full.metadata.Skeleton ? { ...full, animations: animations(full.metadata.Skeleton) } : full);
  }
  return results;
}

// Each step's state, and its error when it ran and failed. embed ignores which embedder made the vector here, since
// the page has none to compare with.
const stepStates = `json_object(${Object.keys(steps).map(step => `'${step}', json_object('state', ${stateOf(step)},
  'error', (SELECT error FROM asset_steps WHERE asset = a.id AND step = '${step}'))`).join(', ')})`;
const columns = `a.pack, a.path, a.name, a.kind, a.source, a.previews, ${media} AS media, a.caption, a.tags, a.analyzer,
  ${stepStates} AS steps,
  (SELECT json_group_array(tag) FROM user_tags t WHERE t.pack = a.pack AND t.path = a.path) AS userTags,
  (SELECT json_group_array(json_object('project', project, 'label', label, 'labeledAt', labeledAt) ORDER BY labeledAt DESC)
    FROM asset_labels l WHERE l.pack = a.pack AND l.path = a.path) AS labels`;

const embeddingText = asset => ({
  title: words(asset.name), text: [asset.prompt, asset.caption && `${asset.caption} Tags: ${JSON.parse(asset.tags).join(', ')}`].filter(Boolean).join(' ') || 'none',
});

// Embeds assets whose name, description, caption or tags changed since their last embedding.
export async function embedAssets(db, embedder, { pack = null, limit = -1 } = {}) {
  const rows = db.prepare(`SELECT id, name, caption, tags, source ->> '$.generated.prompt' AS prompt, ${inputOf('embed')} FROM assets a
    WHERE ${pending('embed', embedder.id)} AND (? IS NULL OR pack = ?) ORDER BY id LIMIT ?`).all(pack, pack, limit);
  const save = db.prepare(`UPDATE assets SET embedding = ?, embedder = ? WHERE id = ? AND name = ? AND caption = ? AND tags = ?`);
  let embedded = 0;
  for (let i = 0; i < rows.length; i += 64) {
    const batch = rows.slice(i, i + 64);
    const vectors = await embedder.embedDocuments(batch.map(embeddingText));
    embedded += transaction(db, () => batch.reduce((n, row, j) => {
      const changed = save.run(new Uint8Array(vectors[j].buffer, vectors[j].byteOffset, vectors[j].byteLength), embedder.id,
        row.id, row.name, row.caption, row.tags).changes;
      if (changed) record(db, 'embed', row, embedder.id);
      return n + changed;
    }, 0));
  }
  return { embedder: embedder.id, selected: rows.length, embedded };
}

const tokens = text => words(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
// Composites arrange sounds or clips that already appear on their own.
// Only those kinds have them, and asking the kind first saves reading every other asset's source.
const notComposite = alias => `(${alias}.kind NOT IN ('sound', 'animation') OR ifnull(json_extract(${alias}.source, '$.unrealClass'), '') NOT IN
  ('SoundCue', 'MetaSoundSource', 'BlendSpace', 'BlendSpace1D', 'AnimMontage', 'AnimComposite'))`;
// Animations whose name or tags have all the given words, by their start, as "hit react" finds HitReact_Back.
function animationMatch(phrase) {
  const terms = tokens(phrase);
  if (!terms.length) throw new Error('An animation filter needs at least one word');
  return `{name tags} : (${terms.map(term => `"${term}"*`).join(' AND ')})`;
}
const matchingAnimations = `SELECT b.name, json_extract(b.source, '$.Skeleton') AS skeleton
  FROM asset_search JOIN assets b ON b.id = asset_search.rowid WHERE asset_search MATCH ? AND b.kind = 'animation'`;

// Match stock full-body mesh names, not custom characters that happen to share their skeleton.
const mannequinMesh = alias => `${alias}.kind = 'skeletal-mesh' AND replace(lower(${alias}.name), '_', '') IN (
  'skmannequin', 'skmmannequin', 'skmannequinfemale', 'skmanny', 'skmmanny', 'skmannysimple', 'skmmannysimple',
  'skquinn', 'skmquinn', 'skquinnsimple', 'skmquinnsimple')`;

// Shared by asset search and the inventory. Pack IDs are always bound, never interpolated.
export function packScopeFilter(scope = 'all', downloaded = []) {
  const wherePreference = (key, exclude = false) => `a.pack ${exclude ? 'NOT IN' : 'IN'} (SELECT pack FROM pack_preferences WHERE ${key} = 1)`;
  const visible = wherePreference('hidden', true);
  switch (scope) {
    case 'all': return { predicate: visible, args: [] };
    case 'including-hidden': return { predicate: '1', args: [] };
    case 'hidden': return { predicate: wherePreference('hidden'), args: [] };
    case 'favorites': return { predicate: `${visible} AND ${wherePreference('favorite')}`, args: [] };
    case 'pinned': return { predicate: `${visible} AND ${wherePreference('keep')}`, args: [] };
    case 'downloaded': return { predicate: `${visible} AND a.pack IN (SELECT value FROM json_each(?))`, args: [JSON.stringify(downloaded)] };
    default: throw new Error(`Unknown pack scope: ${scope}`);
  }
}

// Only bind active filters so SQLite can use the browse indexes, including for a single pack or kind.
function searchFilter({ list: pickList, pack, kind, skeleton, composites, minAnimations, withAnimation, includeMannequin, tags, aiTags, labeled, packScope, downloaded, project, onlyProject, ids }) {
  const clauses = [];
  const args = [];
  if (pickList) {
    clauses.push('EXISTS (SELECT 1 FROM picks p WHERE p.list = ? AND p.pack = a.pack AND p.path = a.path)');
    args.push(pickList);
  }
  for (const [column, list] of [['pack', pack], ['kind', kind]]) {
    if (!list) continue;
    const exclude = list.startsWith('-');
    const values = (exclude ? list.slice(1) : list).split(',');
    const operator = values.length === 1 ? (exclude ? '!= ?' : '= ?')
      : `${exclude ? 'NOT IN' : 'IN'} (SELECT value FROM json_each(?))`;
    clauses.push(`a.${column} ${operator}`);
    args.push(values.length === 1 ? values[0] : JSON.stringify(values));
  }
  if (skeleton === 'mannequin') {
    clauses.push(`json_extract(a.source, '$.Skeleton') IN (SELECT DISTINCT json_extract(m.source, '$.Skeleton')
      FROM assets m WHERE ${mannequinMesh('m')})`);
  } else if (skeleton === 'ue5-mannequin' || skeleton === 'ue4-mannequin') {
    clauses.push(`${rigOf('a')} = ?`);
    args.push(skeleton.slice(0, 3));
  } else if (skeleton !== null) {
    clauses.push(`json_extract(a.source, '$.Skeleton') = ?`);
    args.push(skeleton);
  }
  if (!includeMannequin && (minAnimations !== null || withAnimation.length)) clauses.push(`NOT (${mannequinMesh('a')})`);
  if (!composites) clauses.push(notComposite('a'));
  // Counted across packs, since any pack's clips play on the same skeleton.
  if (minAnimations !== null) {
    clauses.push(`json_extract(a.source, '$.Skeleton') IN (SELECT json_extract(b.source, '$.Skeleton') FROM assets b
      WHERE b.kind = 'animation' AND ${notComposite('b')} GROUP BY 1 HAVING count(*) >= ?)`);
    args.push(minAnimations);
  }
  for (const phrase of withAnimation) {
    clauses.push(`json_extract(a.source, '$.Skeleton') IN (SELECT skeleton FROM (${matchingAnimations}))`);
    args.push(animationMatch(phrase));
  }
  for (const tag of tags) {
    clauses.push('EXISTS (SELECT 1 FROM user_tags t WHERE t.pack = a.pack AND t.path = a.path AND t.tag = ?)');
    args.push(tagName(tag));
  }
  for (const tag of aiTags) {
    clauses.push('EXISTS (SELECT 1 FROM json_each(a.tags) WHERE value = ?)');
    args.push(tag.trim().toLowerCase());
  }
  if (labeled) clauses.push('EXISTS (SELECT 1 FROM asset_labels l WHERE l.pack = a.pack AND l.path = a.path)');
  if (onlyProject) {
    clauses.push('a.id IN (SELECT value FROM json_each(?))');
    args.push(JSON.stringify([...project]));
  }
  if (ids) {
    clauses.push('a.id IN (SELECT value FROM json_each(?))');
    args.push(JSON.stringify(ids));
  }
  // Hiding a pack keeps it out of the way while browsing; what a project already has from it, or what is asked for by
  // id, still counts.
  const scope = packScopeFilter(packScope ?? (onlyProject || ids ? 'including-hidden' : undefined), downloaded);
  return { narrow: clauses.length > 0, predicate: [...clauses, scope.predicate].join(' AND '), args: [...args, ...scope.args] };
}

export const searchTextFields = ['name', 'source', 'caption', 'tags'];
const searchFields = [...searchTextFields, 'meaning'];
const rowsPerBlock = 4096;

// The ids of the assets a condition holds for, in order. One JSON array reads much faster than a row for each.
const idsWhere = (db, predicate, args = []) =>
  JSON.parse(db.prepare(`SELECT json_group_array(a.id) AS ids FROM assets a WHERE ${predicate}`).get(...args).ids).sort((a, b) => a - b);

// The vectors these assets have in a column, made by the embedder when one is given. Read in parts, since SQLite blocks
// and other requests come in meanwhile. Vectors of another length than the first are left out.
async function readVectors(db, column, assets, embedder = null) {
  const read = db.prepare(`SELECT id, ${column} AS vector FROM assets WHERE id IN (SELECT value FROM json_each(?))
    AND ${column} IS NOT NULL AND (? IS NULL OR embedder = ?) ORDER BY id`);
  const ids = [];
  const blocks = [];
  let bytes = 0;
  for (let from = 0; from < assets.length; from += rowsPerBlock) {
    const rows = read.all(JSON.stringify(assets.slice(from, from + rowsPerBlock)), embedder, embedder);
    bytes ||= rows[0]?.vector.byteLength ?? 0;
    const kept = rows.filter(({ vector }) => vector.byteLength === bytes);
    const block = new Uint8Array(kept.length * bytes);
    kept.forEach(({ vector }, row) => block.set(vector, row * bytes));
    ids.push(kept.map(({ id }) => id));
    blocks.push(new Float32Array(block.buffer));
    await letOthersRun();
  }
  return { ids, blocks, dims: bytes / Float32Array.BYTES_PER_ELEMENT };
}

// All vectors in a column via keyset pagination, avoiding JSON round-trips over every asset id.
async function readAllVectors(db, column, embedder = null) {
  const read = db.prepare(`SELECT id, ${column} AS vector FROM assets WHERE id > ?
    AND ${column} IS NOT NULL AND (? IS NULL OR embedder = ?) ORDER BY id LIMIT ?`);
  const ids = [];
  const blocks = [];
  let bytes = 0;
  let lastId = 0;
  for (;;) {
    const rows = read.all(lastId, embedder, embedder, rowsPerBlock);
    if (!rows.length) break;
    lastId = rows.at(-1).id;
    bytes ||= rows[0]?.vector.byteLength ?? 0;
    const kept = rows.filter(({ vector }) => vector.byteLength === bytes);
    if (kept.length) {
      const block = new Uint8Array(kept.length * bytes);
      for (let row = 0; row < kept.length; row++) block.set(kept[row].vector, row * bytes);
      ids.push(kept.map(({ id }) => id));
      blocks.push(new Float32Array(block.buffer));
    }
    if (rows.length < rowsPerBlock) break;
    await letOthersRun();
  }
  return { ids, blocks, dims: bytes / Float32Array.BYTES_PER_ELEMENT };
}

// The wanted ids whose vectors score at least minScore against the target, best first. Vectors are normalized, so the dot
// product is the cosine.
function rank({ ids, blocks, dims }, target, minScore, wanted) {
  if (target.length !== dims) return [];
  const ranked = [];
  for (let n = 0; n < blocks.length; n++) {
    const block = blocks[n];
    const blockIds = ids[n];
    for (let row = 0; row < blockIds.length; row++) {
      const id = blockIds[row];
      if (!wanted(id)) continue;
      const start = row * dims;
      let score = 0;
      for (let i = 0; i < dims; i++) score += block[start + i] * target[i];
      if (score >= minScore) ranked.push({ id, score });
    }
  }
  return ranked.sort((a, b) => b.score - a.score).map(row => row.id);
}

// Counts assets added, media changed and steps redone, in any process: only these bring renders and sounds new work,
// labels don't.
export const workRevision = db => db.prepare('SELECT n FROM work_revision').get().n;

// data_version sees writes from other connections, but not writes on this one. Compare only on the same connection.
export function catalogRevision(db) {
  return db.prepare("SELECT total_changes() || ':' || data_version AS revision FROM pragma_data_version").get().revision;
}

// Key each vector cache only on the steps that can add or invalidate that vector column.
const vectorRevision = (db, column) => {
  const stepQuery = column === 'soundVector'
    ? "SELECT max(rowid) AS n FROM asset_steps WHERE step = 'similar'"
    : "SELECT max(rowid) AS n FROM asset_steps WHERE step IN ('embed', 'label', 'listen')";
  return `${workRevision(db)}:${db.prepare(stepQuery).get().n}`;
};

// All vectors in a column, kept in memory until one changes: reading them takes a second or more on a big catalog.
const vectorCaches = new WeakMap();
function allVectors(db, column, embedder) {
  const caches = vectorCaches.get(db) ?? {};
  vectorCaches.set(db, caches);
  const revision = vectorRevision(db, column);
  if (caches[column]?.revision !== revision) {
    const vectors = readAllVectors(db, column, embedder);
    caches[column] = { revision, vectors };
    // A failed read is not kept.
    vectors.catch(() => { if (caches[column].vectors === vectors) delete caches[column]; });
  }
  return caches[column].vectors;
}

async function related(db, embedder, query, filter, direct, signal) {
  const listed = idsWhere(db, filter.predicate, filter.args);
  const wanted = new Set(listed);
  for (const id of direct) wanted.delete(id);
  // The first search on a connection may be the only one, as from the CLI, so a narrow one reads just its own vectors.
  const once = filter.narrow && !vectorCaches.has(db);
  if (once) vectorCaches.set(db, {});
  const vectors = await (once
    ? readVectors(db, 'embedding', listed, embedder.id)
    : allVectors(db, 'embedding', embedder.id));
  signal?.throwIfAborted();
  if (!vectors.ids.some(block => block.some(id => wanted.has(id)))) return [];
  const target = await embedder.embedQuery(query);
  signal?.throwIfAborted();
  return rank(vectors, target, embedder.minScore, id => wanted.has(id)).slice(0, 200);
}

// An empty query lists everything, so packs without captions can still be browsed by eye.
// Word matches come first as "direct", then assets with a similar meaning as "related". Words match by prefix, and
// assets with images lead, then hits in name, caption or tags outrank hits only in metadata such as the pack title.
// A "quoted phrase" matches only those words in that order as written, and brings no related matches.
// fields picks where words are looked for: the index columns name, source, caption and tags, and "meaning" for related
// matches; leaving "meaning" out leaves out related matches.
// skeleton takes a stored Skeleton value, the mannequin alias for rigs used by cataloged stock mannequin meshes, or
// ue5-mannequin or ue4-mannequin for everything whose bones match that mannequin's.
// minAnimations keeps assets whose skeleton has at least that many clips, and each of withAnimation's phrases those
// whose skeleton has an animation matching it. A skeletal mesh result tells its skeleton's clip count and, per phrase,
// the animations that match it.
// tags keeps assets that have every one of these tags of yours, aiTags every one of these tags from the labeler.
// labeled keeps assets with a label in any project.
// pack and kind each take a comma-separated list to keep, or one after a "-" to leave out, as in "-Forest,Market".
// shortcut: a pack name with a comma in it can't be chosen; switch to repeated parameters if one turns up.
// project is the set of asset ids a project has: each result tells whether it is one, and onlyProject keeps just those.
export async function search(db, query, { list, pack = null, kind = null, skeleton = null, composites = true, minAnimations = null,
  withAnimation = [], includeMannequin = false, tags = [], aiTags = [], labeled = false, fields = searchFields, packScope, downloaded, project, onlyProject = false, ids, withKindCounts, limit, offset, signal }, previewDir, embedder) {
  signal?.throwIfAborted();
  if (!fields.length || fields.some(field => !searchFields.includes(field))) throw new Error('Unknown or empty search fields');
  if (skeleton === 'ue5-mannequin' || skeleton === 'ue4-mannequin') readRigs(db, previewDir);
  const phrases = [...query.matchAll(/"([^"]*)"/g)].map(quoted => tokens(quoted[1])).filter(phrase => phrase.length);
  const terms = tokens(query.replace(/"[^"]*"/g, ' '));
  const filters = { list, pack, kind, skeleton, composites, minAnimations, withAnimation, includeMannequin, tags, aiTags, labeled, packScope, downloaded, project, onlyProject, ids };
  const filter = searchFilter(filters);
  const facets = {};
  if (withKindCounts) {
    // Count before text ranking and without the kind selection so other kinds stay comparable.
    const { predicate, args } = kind ? searchFilter({ ...filters, kind: null }) : filter;
    facets.kindCounts = Object.fromEntries(db.prepare(`SELECT a.kind, count(*) AS n FROM assets a
      WHERE ${predicate} GROUP BY a.kind`).all(...args).map(({ kind, n }) => [kind, n]));
  }
  if (!terms.length && !phrases.length) {
    if (query.trim()) throw new Error('Search needs at least one word');
    const keys = db.prepare(`SELECT a.id FROM assets a WHERE ${filter.predicate}
      ORDER BY previewKey = '', pack, path LIMIT ? OFFSET ?`).all(...filter.args, limit + 1, offset);
    const pageIds = keys.slice(0, limit).map(({ id }) => id);
    return { results: hydrateAssets(db, previewDir, pageIds, { project, withAnimation }), nextOffset: keys.length > limit ? offset + limit : null, ...facets };
  }
  const match = [...phrases.map(phrase => `"${phrase.join(' ')}"`), ...terms.map(term => `"${term}"*`)].join(' AND ');
  // The index stems words, so "opening" also finds "open"; each phrase is checked again against the indexed text.
  const exact = phrases.map(phrase => new RegExp(`(?<![\\p{L}\\p{N}])${phrase.join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`, 'u'));
  const searched = searchTextFields.filter(field => fields.includes(field));
  const end = offset + limit;
  const indexed = exact.length ? `, lower(${searched.map(c => `asset_search.${c}`).join(` || ' ' || `)}) AS indexed` : '';
  const direct = !searched.length ? [] : db.prepare(`SELECT a.id${indexed}
      FROM asset_search JOIN assets a ON a.id = asset_search.rowid
      WHERE asset_search MATCH ? AND ${filter.predicate}
      ORDER BY previewKey = '', a.id NOT IN (SELECT rowid FROM asset_search WHERE asset_search MATCH ?),
        bm25(asset_search, 6, 0.3, 2, 4), pack, path ${exact.length ? '' : 'LIMIT ?'}`)
    .all(`{${searched.join(' ')}} : (${match})`, ...filter.args, `{name caption tags} : (${match})`, ...(exact.length ? [] : [end + 1]))
    .filter(row => exact.every(phrase => phrase.test(row.indexed))).map(row => row.id);
  // The extra direct hit proves there is a next page without scoring anything that ranks below it.
  const semantic = direct.length <= end && !phrases.length && fields.includes('meaning');
  const found = semantic ? [...direct, ...await related(db, embedder, query, filter, new Set(direct), signal)] : direct;
  const pageIds = found.slice(offset, end);
  const results = hydrateAssets(db, previewDir, pageIds, { direct: i => offset + i < direct.length, project, withAnimation });
  return { results, nextOffset: found.length > end ? end : null, ...facets };
}

export function assetAt(db, pack, path, previewDir) {
  const row = db.prepare(`SELECT ${columns} FROM assets a WHERE pack = ? AND path = ?`).get(pack, path);
  if (!row) throw new Error(`No asset ${path} in pack ${pack}`);
  return present(previewDir, row);
}

// Packages that are not catalog assets (skeletons, material functions) come back as { path, name } only.
// mesh is the skeletal mesh an animation plays on by default, its own pack's first.
// Every look of a generated mesh, the original first. Empty when it has only one.
function skinIds(db, pack, path) {
  const original = "coalesce(json_extract(source, '$.generated.skinOf.master'), json_extract(source, '$.generated.master.id'))";
  const master = db.prepare(`SELECT ${original} AS master FROM assets WHERE pack = ? AND path = ?`).get(pack, path)?.master;
  if (!master) return [];
  // All generated packs lie in one folder, which starts their ids.
  const found = db.prepare(`SELECT id FROM assets a WHERE pack > ?1 AND pack < ?1 || char(0x10ffff) AND ${original} = ?2
    ORDER BY json_extract(source, '$.generated.skinOf.master') IS NOT NULL, json_extract(source, '$.generated.createdAt')`)
    .all(pack.slice(0, pack.lastIndexOf('/') + 1), master);
  return found.length > 1 ? found.map(row => row.id) : [];
}

export function links(db, pack, path, previewDir) {
  const packageName = packageOf(path);
  const { skeleton, kind } = db.prepare(`SELECT json_extract(source, '$.Skeleton') AS skeleton, kind FROM assets WHERE pack = ? AND path = ?`)
    .get(pack, path) ?? {};
  const fitting = kind === 'animation' && skeleton ? db.prepare(`SELECT id, pack, path, name, source, media FROM assets a WHERE kind = 'skeletal-mesh'
    AND json_extract(source, '$.Skeleton') = ? AND media LIKE '%"model"%' ORDER BY pack != ?, pack`).all(skeleton, pack) : [];
  const [mesh = null] = byDefault(db, fitting.filter(row => row.pack === fitting[0]?.pack));
  const animIds = kind === 'animation' && skeleton ? db.prepare(`SELECT id FROM assets a WHERE kind = 'animation' AND json_extract(source, '$.Skeleton') = ?
    AND NOT (pack = ? AND path = ?) ORDER BY pack != ?, pack, path`).all(skeleton, pack, path, pack).map(row => row.id) : [];
  const skins = skinIds(db, pack, path);
  const usesPkgs = db.prepare('SELECT uses AS p FROM package_uses WHERE pack = ? AND package = ? ORDER BY p').all(pack, packageName).map(r => r.p);
  const usedByPkgs = db.prepare('SELECT package AS p FROM package_uses WHERE pack = ? AND uses = ? ORDER BY p').all(pack, packageName).map(r => r.p);
  const depPaths = [...new Set([...usesPkgs, ...usedByPkgs].map(p => `${p}.${leaf(p)}`))];
  const pathToId = depPaths.length
    ? new Map(db.prepare('SELECT path, id FROM assets WHERE pack = ? AND path IN (SELECT value FROM json_each(?))')
        .all(pack, JSON.stringify(depPaths)).map(row => [row.path, row.id]))
    : new Map();
  const uniqueIds = [...new Set([...(mesh ? [mesh.id] : []), ...animIds, ...skins, ...pathToId.values()])];
  const hydrated = hydrateAssets(db, previewDir, uniqueIds, { withAnimations: false });
  const byId = new Map(uniqueIds.map((id, i) => [id, hydrated[i]]));
  const resolve = packagePath => {
    const id = pathToId.get(`${packagePath}.${leaf(packagePath)}`);
    return id !== undefined ? byId.get(id) : { path: packagePath, name: leaf(packagePath) };
  };
  return {
    mesh: mesh ? byId.get(mesh.id) : null,
    skeleton: skeleton ?? null,
    // The other animations on an animation's skeleton, in any pack, its own pack's first.
    animations: animIds.map(id => byId.get(id)),
    skins: skins.map(id => byId.get(id)),
    uses: usesPkgs.map(resolve),
    usedBy: usedByPkgs.map(resolve),
  };
}

// The sounds whose CLAP vectors lie closest to this sound's, from any pack; null when it has none yet.
export async function similar(db, pack, path, previewDir, limit = 12) {
  const own = db.prepare('SELECT id, soundVector FROM assets WHERE pack = ? AND path = ?').get(pack, path);
  if (!own?.soundVector) return null;
  const sounds = await allVectors(db, 'soundVector');
  const ids = rank(sounds, new Float32Array(own.soundVector.slice().buffer), -Infinity, id => id !== own.id).slice(0, limit);
  return hydrateAssets(db, previewDir, ids);
}

// The names of the animations described most like this one, the closest first. By name, as the page lists one of a clip's copies.
export async function similarClips(db, pack, path, limit = 300) {
  const own = db.prepare('SELECT name, embedding, embedder FROM assets WHERE pack = ? AND path = ?').get(pack, path);
  if (!own?.embedding) return [];
  const clips = new Map(db.prepare("SELECT id, lower(name) AS name FROM assets WHERE kind = 'animation' AND lower(name) != lower(?)").all(own.name)
    .map(({ id, name }) => [id, name]));
  const ids = rank(await allVectors(db, 'embedding', own.embedder), new Float32Array(own.embedding.slice().buffer), -Infinity, id => clips.has(id));
  return [...new Set(ids.map(id => clips.get(id)))].slice(0, limit);
}

// Packs ship Epic's grey mannequin to demo their animations; it is a stand-in for the pack's own character.
const standIn = /mannequin|manny|quinn/i;

// Meshes in the order an animation picks them by default: the pack's own character before a stand-in, a textured mesh
// before a plain one, a hero before its skins (named after it, about as large), the largest (a full character before
// its parts), then by path.
function byDefault(db, meshes) {
  const get = db.prepare('SELECT source, media FROM assets WHERE pack = ? AND path = ?');
  const memo = new Map();
  const textured = (pack, material) => {
    const key = `${pack}\0${material}`;
    if (memo.has(key)) return memo.get(key);
    memo.set(key, false); // Break cycles if any.
    const row = get.get(pack, material);
    if (!row) return false;
    const { parent, textureMaps = {} } = JSON.parse(row.source);
    const result = row.media.includes('"material"') || Object.keys(textureMaps).length > 0 || (parent ? textured(pack, parent) : false);
    memo.set(key, result);
    return result;
  };
  const ranked = meshes.map(mesh => {
    const { materialSlots = [], Triangles = 0 } = JSON.parse(mesh.source);
    return { mesh, standIn: standIn.test(mesh.name), plain: !materialSlots.some(slot => slot && textured(mesh.pack, slot)), size: Number(Triangles) || 0 };
  });
  for (const entry of ranked) {
    entry.skin = ranked.some(base => entry.mesh.name.startsWith(`${base.mesh.name}_`) && entry.size < base.size * 1.5);
  }
  return ranked.sort((a, b) => a.standIn - b.standIn || a.plain - b.plain || a.skin - b.skin || b.size - a.size
    || a.mesh.path.localeCompare(b.mesh.path))
    .map(({ mesh }) => mesh);
}

// The mesh an animation plays on by default: one from its own pack that shares its skeleton, else the mannequin.
const defaultMesh = (db, { pack, skeleton, rig }) => byDefault(db, db.prepare(`SELECT pack, path, name, source, media FROM assets
  WHERE pack = ? AND kind = 'skeletal-mesh' AND json_extract(source, '$.Skeleton') = ? AND media LIKE '%"model"%'`).all(pack, skeleton))[0]
  ?? (rig ? mannequinRow(db) : null);

// Whether a mannequin-boned mesh is a whole character instead of a part. Measured in leg lengths, parts such as trousers
// or a helmet reach 1.3 high and whole bodies start at 1.5, also without a head. Eyes and teeth count from the floor, but
// are narrow.
const wholeBody = ([width, , height], legs) => height / 100 >= legs * 1.45 && width >= height * 0.2;

// The clips a skeletal mesh can play, or the whole characters that can play an animation: those on the same skeleton in
// any pack, and when its bones match a mannequin's, everything else that does. Each name once, since many packs ship the
// same mannequin and clips: the asset's own pack first, then generated ones, then the same mannequin. An animation's default
// mesh leads. close marks what was made for the other mannequin: UE4's and UE5's differ in the spine, hands and feet. Hidden packs are left out, except its own.
// A generated creature plays the animations in its own file. Each is addressed as the creature's path#name.
export function fitting(db, pack, path, previewDir) {
  readRigs(db, previewDir);
  const { kind, skeleton, rig, own, previews, media } = db.prepare(`SELECT a.kind, a.previews, a.media, json_extract(source, '$.generated.clips') AS own, json_extract(source, '$.Skeleton') AS skeleton, ${rigOf('a')} AS rig
    FROM assets a WHERE pack = ? AND path = ?`).get(pack, path) ?? {};
  if (kind !== 'animation' && kind !== 'skeletal-mesh') return { rig: null, fits: [] };
  if (own) {
    const filed = db.prepare('SELECT category FROM clip_categories WHERE name = lower(?)');
    return { rig: null, fits: Object.entries(JSON.parse(own)).map(([clip, { frames, metres_per_second }]) => ({
      pack, path: `${path}#${clip}`, name: clip, kind: 'animation', close: false, caption: '', category: filed.get(clip)?.category ?? null,
      // A gait ends on its first frame again, which isn't counted (mesh/creature/bake.py).
      seconds: (frames - (metres_per_second > 0 ? 0 : 1)) / 24, metadata: {}, previews: JSON.parse(previews), media: JSON.parse(media),
    })) };
  }
  const [other, role] = kind === 'animation' ? ['skeletal-mesh', 'model'] : ['animation', 'animation'];
  const rigExpr = `CASE WHEN json_extract(a.source, '$.generated.kind') = 'motion' OR json_extract(a.source, '$.previewRig') = 'manny' THEN 'ue5' ELSE r.rig END`;
  const category = '(SELECT category FROM clip_categories c WHERE c.name = lower(a.name)) AS category';
  const rows = (rig !== null && rig !== undefined
    ? db.prepare(`SELECT a.pack, a.path, a.name, a.kind, a.caption, a.source, a.previews, a.media, ${category}, ${rigExpr} AS rig, r.legs AS legs
      FROM assets a LEFT JOIN rigs r ON r.pack = a.pack AND r.skeleton = json_extract(a.source, '$.Skeleton')
      WHERE a.kind = ? AND a.media LIKE ? AND ${notComposite('a')}
        AND (a.pack = ? OR a.pack NOT IN (SELECT pack FROM pack_preferences WHERE hidden = 1))
        AND (json_extract(a.source, '$.Skeleton') = ? OR json_extract(a.source, '$.generated.kind') = 'motion' OR json_extract(a.source, '$.previewRig') = 'manny' OR r.rig IS NOT NULL)`)
      .all(other, `%"${role}"%`, pack, skeleton)
    : skeleton
      ? db.prepare(`SELECT a.pack, a.path, a.name, a.kind, a.caption, a.source, a.previews, a.media, ${category}, ${rigExpr} AS rig, r.legs AS legs
        FROM assets a LEFT JOIN rigs r ON r.pack = a.pack AND r.skeleton = json_extract(a.source, '$.Skeleton')
        WHERE json_extract(a.source, '$.Skeleton') = ? AND a.kind = ? AND a.media LIKE ? AND ${notComposite('a')}
          AND (a.pack = ? OR a.pack NOT IN (SELECT pack FROM pack_preferences WHERE hidden = 1))`)
        .all(skeleton, other, `%"${role}"%`, pack)
      : []
  ).map(row => ({ ...row, metadata: JSON.parse(row.source) }));
  const first = kind === 'animation' ? defaultMesh(db, { pack, skeleton, rig }) : null;
  const order = [row => row.pack === first?.pack && row.path === first.path, row => kind === 'skeletal-mesh' && row.pack === pack,
    row => row.metadata.generated, row => row.pack === pack, row => row.metadata.Skeleton === skeleton, row => row.rig === rig, () => true];
  const names = new Set();
  const fits = rows.filter(({ metadata: { sizeCm }, legs }) => kind === 'skeletal-mesh' || !legs || !sizeCm || wholeBody(sizeCm, legs))
    .map(row => ({ row, rank: order.findIndex(leads => leads(row)) }))
    .sort((a, b) => a.rank - b.rank || a.row.name.localeCompare(b.row.name))
    .filter(({ row }) => !names.has(row.name.toLowerCase()) && names.add(row.name.toLowerCase()))
    .map(({ row }) => ({ pack: row.pack, path: row.path, name: row.name, kind: row.kind, close: row.rig !== (rig ?? null),
      ...(row.kind === 'animation' && { caption: row.caption ?? '', category: row.category, seconds: Number(row.metadata.SequenceLength) || null }),
      metadata: { generated: row.metadata.generated }, previews: JSON.parse(row.previews), media: JSON.parse(row.media) }));
  return { rig: rig ?? null, fits };
}

// Every character that can play animations, for choosing one by name: generated creatures, whole bodies on a mannequin's bones, and the large
// meshes of any other skeleton that has animations, since its small ones are weapons and parts. on tells which play the
// same animations. Each name once.
export function characters(db, previewDir) {
  readRigs(db, previewDir);
  const rows = db.prepare(`SELECT a.pack, a.path, a.name, a.previews, json_extract(a.source, '$.Skeleton') AS skeleton, json_extract(a.source, '$.sizeCm') AS size, json_extract(a.source, '$.generated.clips') AS own,
      ${rigOf('a')} AS rig, (SELECT legs FROM rigs r WHERE r.pack = a.pack AND r.skeleton = json_extract(a.source, '$.Skeleton')) AS legs
    FROM assets a WHERE a.kind = 'skeletal-mesh' AND a.media LIKE '%"model"%' AND a.pack NOT IN (SELECT pack FROM pack_preferences WHERE hidden = 1)
    ORDER BY json_extract(a.source, '$.generated') IS NULL, a.name COLLATE NOCASE, a.pack`).all()
    .map(row => ({ ...row, size: row.size && JSON.parse(row.size) }));
  const animated = new Set(db.prepare(`SELECT DISTINCT json_extract(source, '$.Skeleton') AS skeleton FROM assets
    WHERE kind = 'animation' AND media LIKE '%"animation"%'`).all().map(row => row.skeleton));
  const largest = new Map();
  for (const { skeleton, size } of rows) if (size) largest.set(skeleton, Math.max(largest.get(skeleton) ?? 0, ...size));
  const seen = new Set();
  return rows.filter(({ name, skeleton, size, rig, legs, own }) => {
    if (own) return true;
    if (rig ? legs && size && !wholeBody(size, legs) : !animated.has(skeleton) || (size && Math.max(...size) < largest.get(skeleton) * 0.6)) return false;
    const key = `${name.toLowerCase()}\n${rig ? '' : skeleton}`;
    return !seen.has(key) && seen.add(key);
  }).map(({ pack, path, name, previews, skeleton, rig, own }) => ({ pack, path, name, previews: JSON.parse(previews), on: own ? `${pack}\n${path}` : rig ? 'mannequin' : skeleton }));
}

// What the viewer draws: the model or animation, and for each material slot its baked material ("material"), or else
// its textures by map, inherited from parent materials. An animation plays on the chosen mesh (given as "pack\npath")
// when that fits, else on its default mesh.
export function scene(db, pack, path, previewDir, chosen = null) {
  readRigs(db, previewDir);
  const get = db.prepare(`SELECT a.pack, a.path, a.name, a.kind, a.source, ${media} AS media, a.previews, ${rigOf('a')} AS rig FROM assets a WHERE a.pack = ? AND a.path = ?`);
  const getMeta = db.prepare('SELECT source, media, previews FROM assets WHERE pack = ? AND path = ?');
  const file = (row, role) => {
    const entry = row && JSON.parse(row.media).find(m => m.role === role);
    return entry ? join(previewDir, entry.file) : null;
  };
  // Some packs (Paragon) forbid exporting their textures, so the 256 px thumbnail Unreal drew stands in.
  const image = row => file(row, 'texture') ?? (row && JSON.parse(row.previews)[0] ? join(previewDir, JSON.parse(row.previews)[0]) : null);
  const mapCache = new Map();
  const maps = (from, materialPath) => {
    const key = `${from}\0${materialPath}`;
    if (mapCache.has(key)) return mapCache.get(key);
    mapCache.set(key, {});
    const row = getMeta.get(from, materialPath);
    if (!row) return {};
    const baked = file(row, 'material');
    if (baked) {
      const result = { material: baked };
      mapCache.set(key, result);
      return result;
    }
    const { parent, textureMaps = {} } = JSON.parse(row.source);
    const own = Object.entries(textureMaps).map(([map, texture]) => [map, image(getMeta.get(from, texture))])
      .filter(([, texture]) => texture);
    const result = { ...parent && maps(from, parent), ...Object.fromEntries(own) };
    mapCache.set(key, result);
    return result;
  };
  const [, creature, clip] = /^(.+)#(.+)$/.exec(path) ?? [];
  const asset = get.get(pack, path) ?? (creature && get.get(pack, creature));
  if (!asset) throw new Error(`No asset ${path} in pack ${pack}`);
  const animation = asset.kind === 'animation' ? file(asset, 'animation') : null;
  const { Skeleton = null } = JSON.parse(asset.source);
  const wanted = animation && chosen ? get.get(...chosen.split('\n')) : null;
  const fits = wanted?.kind === 'skeletal-mesh' && file(wanted, 'model')
    && ((asset.rig && wanted.rig) || (Skeleton && JSON.parse(wanted.source).Skeleton === Skeleton));
  const mesh = asset.kind !== 'animation' ? asset : fits ? wanted
    : animation ? defaultMesh(db, { pack, skeleton: Skeleton, rig: asset.rig }) : null;
  const meshSource = mesh && JSON.parse(mesh.source);
  const slots = asset.kind === 'material' ? [path] : meshSource?.embeddedMaterials ? [] : (meshSource?.materialSlots ?? []).filter(Boolean);
  return {
    model: file(mesh, 'model'),
    animation,
    ...(asset.path === creature && { clip }),
    mesh: asset.kind === 'animation' && mesh ? { pack: mesh.pack, path: mesh.path, name: mesh.name } : null,
    // With no replacement media, let the viewer keep the material that came with the primitive.
    materials: Object.fromEntries(slots.map(slot => [leaf(packageOf(slot)), maps(mesh?.pack ?? pack, slot)])
      .filter(([, maps]) => Object.keys(maps).length)),
  };
}

// The figure the viewer stands next to a model for scale: Epic's mannequin from any pack, Manny before Quinn, the full
// mesh before its variants (SKM_Manny before SKM_Manny_Simple).
const mannequinRow = db => db.prepare(`SELECT pack, path, name, source, media FROM assets WHERE kind = 'skeletal-mesh' AND media LIKE '%"model"%'
    AND (name LIKE '%manny%' OR name LIKE '%quinn%' OR name LIKE '%mannequin%')
    ORDER BY name NOT LIKE '%manny%', length(name), name LIMIT 1`).get();

export function mannequin(db, previewDir) {
  const row = mannequinRow(db);
  const model = row && JSON.parse(row.media).find(m => m.role === 'model');
  return model ? join(previewDir, model.file) : null;
}

export function packs(db, scope, downloaded) {
  const filter = packScopeFilter(scope ?? 'including-hidden', downloaded);
  return db.prepare(`SELECT a.pack, max(json_extract(source, '$.fabTitle')) AS title, min(path) AS path, count(*) AS assets,
    sum(media != '[]') AS withMedia FROM assets a INDEXED BY asset_pack_summary WHERE ${filter.predicate} GROUP BY a.pack`).all(...filter.args)
    .map(row => ({ pack: row.pack, title: packTitle(row.pack, row.path, row.title), assets: row.assets, withMedia: row.withMedia }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

// A list is kept once it is made, also while it has no picks.
export function pickLists(db) {
  return db.prepare(`SELECT list, count(p.path) AS assets FROM (SELECT list FROM lists UNION SELECT list FROM picks)
    LEFT JOIN picks p USING (list) GROUP BY list ORDER BY list`).all();
}

export function addList(db, list) {
  if (!nonempty(list)) throw new Error('Expected a list name');
  db.prepare('INSERT OR IGNORE INTO lists(list) VALUES (?)').run(list.trim());
}

export function picks(db, list, previewDir) {
  const ids = db.prepare(`SELECT a.id FROM picks p JOIN assets a ON a.pack = p.pack AND a.path = p.path
    WHERE p.list = ? ORDER BY a.pack, a.path`).all(list).map(({ id }) => id);
  return hydrateAssets(db, previewDir, ids);
}

/** The catalog's own ids, short enough to name many assets in an address. */
export function assetIds(db, assets) {
  const find = db.prepare('SELECT id FROM assets WHERE pack = ? AND path = ?');
  return assets.map(({ pack, path }) => {
    const row = find.get(pack, path);
    if (!row) throw new Error(`Unknown asset: ${path}`);
    return row.id;
  });
}

export function resolveAssetPaths(db, paths, pack) {
  if (!Array.isArray(paths) || !paths.length || paths.some(path => !nonempty(path)) || (pack !== undefined && !nonempty(pack))) {
    throw new Error('Expected one or more asset paths and an optional pack');
  }
  const find = db.prepare(pack ? 'SELECT pack FROM assets WHERE path = ? AND pack = ?' : 'SELECT pack FROM assets WHERE path = ? ORDER BY pack');
  return [...new Set(paths)].map(path => {
    const found = pack ? find.all(path, pack) : find.all(path);
    if (!found.length) throw new Error(`Unknown asset: ${path}${pack ? ` in pack ${pack}` : ''}`);
    if (found.length > 1) throw new Error(`${path} is in multiple packs: ${found.map(row => row.pack).join(', ')}. Choose one with --pack.`);
    return { path, pack: found[0].pack };
  });
}

// For agents: picks assets by path, with pack needed only when the path is in more than one pack.
export function addPicks(db, list, paths, pack) {
  return transaction(db, () => resolveAssetPaths(db, paths, pack)
    .filter(asset => setPick(db, { list, ...asset, picked: true })).length);
}

export function setPick(db, { list, pack, path, picked }) {
  if (!nonempty(list) || typeof picked !== 'boolean') throw new Error('Expected { list, pack, path, picked: boolean }');
  if (!picked) return db.prepare('DELETE FROM picks WHERE list = ? AND pack = ? AND path = ?').run(list, pack, path).changes > 0;
  if (!db.prepare('SELECT 1 FROM assets WHERE pack = ? AND path = ?').get(pack, path)) throw new Error(`Unknown asset: ${path}`);
  return db.prepare('INSERT OR IGNORE INTO picks(list, pack, path) VALUES (?, ?, ?)').run(list, pack, path).changes > 0;
}

// Every set of clips that play together and the characters that use it, by name.
export function motionSets(db) {
  const clips = Map.groupBy(db.prepare('SELECT name, role, pack, path FROM motion_sets ORDER BY rowid').all(), row => row.name);
  const uses = Map.groupBy(db.prepare('SELECT name, pack, path FROM motion_set_uses ORDER BY rowid').all(), row => row.name);
  return [...new Set([...clips.keys(), ...uses.keys()])].sort((a, b) => a.localeCompare(b)).map(name => ({
    name,
    clips: (clips.get(name) ?? []).map(({ role, pack, path }) => ({ role, pack, path })),
    characters: (uses.get(name) ?? []).map(({ pack, path }) => ({ pack, path })),
  }));
}

export function motionSet(db, name) {
  const found = motionSets(db).find(set => set.name === name);
  if (!found) throw new Error(`Unknown set ${name}`);
  return found;
}

// Replaces the set with these clips, each { role, pack, path }, and the characters that use it, each { pack, path }. A
// character leaves the set it used before. was is the name it had, to rename it. Without either the set is gone.
export function saveMotionSet(db, { name, was = name, clips, characters }) {
  if (!nonempty(name)) throw new Error('Expected a set name');
  const to = name.trim();
  const from = was.trim();
  const animation = db.prepare("SELECT 1 FROM assets WHERE pack = ? AND path = ? AND kind = 'animation'");
  const add = db.prepare('INSERT INTO motion_sets(name, role, pack, path) VALUES (?, ?, ?, ?)');
  const use = db.prepare('INSERT OR REPLACE INTO motion_set_uses(pack, path, name) VALUES (?, ?, ?)');
  transaction(db, () => {
    const sets = motionSets(db);
    if (to !== from && sets.some(set => set.name === to)) throw new Error(`There is already a set called ${to}`);
    const old = sets.find(set => set.name === from) ?? { clips: [], characters: [] };
    // One whose pack is gone since stays in the set.
    const had = new Set(old.clips.map(clip => `${clip.pack}\n${clip.path}`));
    db.prepare('DELETE FROM motion_sets WHERE name = ?').run(from);
    db.prepare('DELETE FROM motion_set_uses WHERE name = ?').run(from);
    for (const { role, pack, path } of clips) {
      if (!had.has(`${pack}\n${path}`) && !animation.get(pack, path)) throw new Error(`Unknown animation: ${path}`);
      add.run(to, role, pack, path);
    }
    for (const { pack, path } of characters ?? old.characters) use.run(pack, path, to);
  });
}

// Files clips under a category on every character. Without one they go back to where their names put them.
export function setClipCategory(db, names, category) {
  const save = category ? db.prepare('INSERT OR REPLACE INTO clip_categories(category, name) VALUES (?, ?)') : db.prepare('DELETE FROM clip_categories WHERE name = ?');
  transaction(db, () => { for (const name of names) save.run(...(category ? [category.trim()] : []), name.toLowerCase()); });
}

// A tag of yours is one lowercase word, so "Sci Fi" and "sci-fi" are the same tag.
export function tagName(tag) {
  const name = typeof tag === 'string' ? tag.trim().toLowerCase().replace(/[\s,]+/g, '-') : '';
  if (!name) throw new Error('Expected a tag');
  return name;
}

// Adds and removes tags of yours on each asset and returns the assets as they are now.
export function changeTags(db, assets, { add = [], remove = [] }, previewDir) {
  const added = add.map(tagName);
  const removed = remove.map(tagName);
  const get = db.prepare('SELECT * FROM assets WHERE pack = ? AND path = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO user_tags(pack, path, tag) VALUES (?, ?, ?)');
  const drop = db.prepare('DELETE FROM user_tags WHERE pack = ? AND path = ? AND tag = ?');
  return transaction(db, () => {
    const ids = assets.map(({ pack, path }) => {
      const row = get.get(pack, path);
      if (!row) throw new Error(`Unknown asset: ${path}`);
      for (const tag of added) insert.run(pack, path, tag);
      for (const tag of removed) drop.run(pack, path, tag);
      refreshSearch(db, row);
      return row.id;
    });
    return hydrateAssets(db, previewDir, ids, { withAnimations: false });
  });
}

// Each tag with how many assets have it, most used first: yours, or the labeler's with ai.
export function tagCounts(db, { ai = false } = {}) {
  return db.prepare(ai
    ? 'SELECT value AS tag, count(*) AS assets FROM assets, json_each(assets.tags) GROUP BY value ORDER BY assets DESC, tag'
    : `SELECT tag, count(*) AS assets FROM user_tags t JOIN assets a ON a.pack = t.pack AND a.path = t.path
      GROUP BY tag ORDER BY assets DESC, tag`).all();
}

// Sets what each asset, { pack, path, label }, is for in a project, and returns the assets as they are now. An empty label
// takes it off. Setting the label an asset already has keeps its time, so it doesn't count as newly labeled.
export function setLabels(db, project, assets, previewDir) {
  const get = db.prepare('SELECT * FROM assets WHERE pack = ? AND path = ?');
  const save = db.prepare(`INSERT INTO asset_labels(pack, path, project, label, labeledAt) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(pack, path, project) DO UPDATE SET label = excluded.label, labeledAt = excluded.labeledAt WHERE label != excluded.label`);
  const drop = db.prepare('DELETE FROM asset_labels WHERE pack = ? AND path = ? AND project = ?');
  const now = new Date().toISOString();
  return transaction(db, () => {
    const ids = assets.map(({ pack, path, label }) => {
      const row = get.get(pack, path);
      if (!row) throw new Error(`Unknown asset: ${path}`);
      const text = label.trim().replace(/\s+/g, ' ');
      if (text) save.run(pack, path, project, text, now);
      else drop.run(pack, path, project);
      refreshSearch(db, row);
      return row.id;
    });
    return hydrateAssets(db, previewDir, ids, { withAnimations: false });
  });
}

// Every label used in any project, the one used last first.
export function usedLabels(db) {
  return db.prepare('SELECT label FROM asset_labels GROUP BY label ORDER BY max(labeledAt) DESC, label').all().map(row => row.label);
}
