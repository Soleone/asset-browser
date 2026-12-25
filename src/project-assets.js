import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setImmediate as letOthersRun } from 'node:timers/promises';
import { catalogRevision, packageOf } from './catalog.js';
import { generatedFolder, packsFolder } from './fetch.js';
import { mapInBatches, projectGroups, readPackage } from './project-groups.js';
import { nativePath } from './windows.js';

// Unreal keeps the MD5 of the file an asset was imported from in the asset's registry tags, which come before its data.
const importedSound = /"RelativeFilename"\s*:\s*"[^"]*\.(?:wav|ogg|flac|aiff?)"[^}]*?"FileMD5"\s*:\s*"([0-9a-f]{32})"/i;
const headBytes = 512 * 1024;

async function soundSource(file) {
  const handle = await open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(headBytes), 0, headBytes, 0);
    return importedSound.exec(buffer.latin1Slice(0, bytesRead))?.[1].toLowerCase();
  } finally {
    await handle.close();
  }
}
// By what was read of its package, which is new when the file changed.
const soundSources = new WeakMap();

// By file and the stamp its folder scan gave it, so a changed file is read again.
const soundHashes = new Map();
async function soundHash({ file, stamp }) {
  const key = `${file}:${stamp}`;
  if (!soundHashes.has(key)) {
    const bytes = await readFile(nativePath(file)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    // A file deleted since its folder was scanned matches nothing.
    if (!bytes) return;
    soundHashes.set(key, createHash('md5').update(bytes).digest('hex'));
  }
  return soundHashes.get(key);
}

// What matching needs from the catalog, kept until it changes. Reading it takes seconds on a slow disk and SQLite blocks
// meanwhile, so it is read in parts.
const catalogs = new WeakMap();
async function catalogAssets(db) {
  const revision = catalogRevision(db);
  const known = catalogs.get(db);
  if (known?.revision === revision) return known;
  const inPack = db.prepare('SELECT id, pack, path, kind FROM assets WHERE pack = ?');
  const assets = [];
  const soundPacks = new Set();
  // Steps from pack to pack through the index, where DISTINCT would read every asset.
  const packs = db.prepare(`WITH RECURSIVE p(pack) AS (SELECT min(pack) FROM assets
    UNION ALL SELECT (SELECT min(pack) FROM assets WHERE pack > p.pack) FROM p WHERE p.pack IS NOT NULL)
    SELECT pack FROM p WHERE pack IS NOT NULL`).all();
  for (const { pack } of packs) {
    for (const { id, path, kind } of inPack.all(pack)) {
      if (path.startsWith('/Game/')) assets.push({ id, kind, name: packageOf(path).toLowerCase() });
      else if (path.endsWith('.glb')) assets.push({ id, kind, pack, path });
      else if (kind === 'sound') soundPacks.add(pack);
    }
    await letOthersRun();
  }
  const found = { revision, assets, soundPacks };
  catalogs.set(db, found);
  return found;
}

// The sounds from folders, kept with the rest.
async function catalogSounds(db, catalog) {
  if (catalog.sounds) return catalog.sounds;
  const inPack = db.prepare(`SELECT id, json_extract(source, '$.file') AS file, json_extract(source, '$.stamp') AS stamp
    FROM assets WHERE pack = ? AND kind = 'sound' AND file IS NOT NULL`);
  const sounds = [];
  for (const pack of catalog.soundPacks) {
    sounds.push(...inPack.all(pack));
    await letOthersRun();
  }
  catalog.sounds = sounds;
  return sounds;
}

// Each package's file in Content, by its name in lowercase, and the files World Partition keeps apart: one per placed
// actor and one per outliner folder.
export async function listContent(content) {
  const files = !existsSync(content) ? [] : (await readdir(content, { recursive: true })).filter(file => /\.(?:uasset|umap)$/i.test(file));
  const inFolder = name => files.filter(file => file.startsWith(name)).map(file => join(content, file));
  return {
    packages: new Map(files.filter(file => !file.startsWith('__External'))
      .map(file => [`/Game/${file.replaceAll('\\', '/').replace(/\.\w+$/, '')}`.toLowerCase(), file])),
    actors: inFolder('__ExternalActors__'),
    outliner: inFolder('__ExternalObjects__'),
  };
}

// The catalog assets whose files are in a project's Content, however they got there: pack assets by their path,
// generated meshes by the folder fetch imports them into, and sounds from folders by the file they were imported from,
// since those are renamed on import. Uncataloged counts the project's other packages.
// shortcut: a pack asset moved or renamed inside the project counts as uncataloged; its file doesn't say where it was.
async function scan(db, project) {
  const content = join(dirname(project), 'Content');
  const folder = packsFolder(project);
  const inPacksFolder = name => Boolean(folder) && name.startsWith(`${folder.toLowerCase()}/`);
  const [{ packages, read, ...external }, catalog] = await Promise.all([listContent(content).then(async listed => ({ ...listed,
    read: new Map(await mapInBatches([...listed.packages], async ([name, file]) => [name, await readPackage(join(content, file))])) })), catalogAssets(db)]);
  const pushTo = (map, key, value) => {
    let list = map.get(key);
    if (!list) { list = []; map.set(key, list); }
    list.push(value);
  };
  const catalogPaths = new Map();
  const folders = new Map();
  for (const name of packages.keys()) {
    // A project can have a pack both under its packsFolder and at the pack's own path.
    const path = inPacksFolder(name) ? `/game${name.slice(folder.length)}` : name;
    pushTo(catalogPaths, path, name);
    pushTo(folders, dirname(name), name);
  }
  const kinds = new Map();
  const matched = new Map();
  const match = (names, id, kind) => {
    kinds.set(id, kind);
    for (const name of names) pushTo(matched, name, id);
  };
  for (const { id, kind, name, pack, path } of catalog.assets) {
    const names = name ? catalogPaths.get(name) : folders.get(generatedFolder(folder, pack, path).toLowerCase());
    if (names) match(names, id, kind);
  }
  const topFolder = name => name.split('/')[2];
  // Packs outside packsFolder are known by what is matched so far, before sounds the game imported itself.
  const packFolders = new Set([...matched.keys()].filter(name => !inPacksFolder(name)).map(topFolder));
  const sources = new Map();
  await mapInBatches([...packages].filter(([name]) => !matched.has(name)), async ([name, file]) => {
    const found = read.get(name);
    if (found?.type && !/sound/i.test(found.type)) return;
    if (!soundSources.has(found)) soundSources.set(found, await soundSource(join(content, file)));
    const md5 = soundSources.get(found);
    if (md5) pushTo(sources, md5, name);
  });
  if (sources.size) {
    await mapInBatches(await catalogSounds(db, catalog), async sound => {
      const names = sources.get(await soundHash(sound));
      if (names) match(names, sound.id, 'sound');
    });
  }
  const inPack = name => inPacksFolder(name) || packFolders.has(topFolder(name));
  const groups = await projectGroups(content, { files: packages, read, ...external }, matched, id => kinds.get(id), inPack);
  return { ids: new Set(kinds.keys()), uncataloged: packages.size - matched.size, groups, matched, inPack };
}

const scans = new Map();
// What the page shows of a scan is also kept beside the catalog, so it has something to show while a project is read for
// the first time after a start.
const savedScan = (db, project) => join(`${db.location()}.projects`, `${createHash('sha1').update(project).digest('hex')}.json`);

// Reads the project again, so assets added or deleted in Unreal count from here on.
export async function scanProject(db, project) {
  const found = await scan(db, project);
  const { ids, uncataloged, groups } = found;
  // Sounds are found in any order.
  const sorted = set => [...set].sort((a, b) => a - b);
  const text = JSON.stringify({ ids: sorted(ids), uncataloged, groups: groups.map(group => ({ ...group, ids: sorted(group.ids) })) });
  found.revision = createHash('sha1').update(text).digest('hex');
  if (scans.get(project)?.revision !== found.revision) {
    const file = savedScan(db, project);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(`${file}.part`, text);
    await rename(`${file}.part`, file);
  }
  scans.set(project, found);
  return found;
}

export const lastScan = async (db, project) => scans.get(project) ?? await scanProject(db, project);

const diskScans = new Map();

// The last scan as far as the page shows it, possibly one from before this start; undefined when there is none.
export async function shownScan(db, project) {
  if (scans.has(project)) return scans.get(project);
  const file = savedScan(db, project);
  let info;
  try { info = await stat(file); }
  catch { return; }
  const cached = diskScans.get(file);
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.scan;
  const text = await readFile(file, 'utf8');
  const { ids, uncataloged, groups } = JSON.parse(text);
  const scan = { ids: new Set(ids), uncataloged, groups: groups.map(group => ({ ...group, ids: new Set(group.ids) })),
    revision: createHash('sha1').update(text).digest('hex') };
  diskScans.set(file, { mtimeMs: info.mtimeMs, size: info.size, scan });
  return scan;
}

// As of the last scan, so paging through results stays consistent. A group's id narrows it to that group.
export async function projectAssets(db, project, group) {
  const { ids, groups } = await shownScan(db, project) ?? await scanProject(db, project);
  if (!group) return ids;
  const found = groups.find(({ id }) => id === group);
  if (!found) throw new Error(`Unknown project group ${group}`);
  return found.ids;
}

// The groups one asset is in, as of the last scan.
export async function groupsOfAsset(db, project, pack, path) {
  const { id: asset } = db.prepare('SELECT id FROM assets WHERE pack = ? AND path = ?').get(pack, path) ?? {};
  const { groups } = await shownScan(db, project) ?? await scanProject(db, project);
  return groups.filter(({ ids }) => ids.has(asset)).map(({ id }) => id);
}

// The assets labeled for a project, newest label first, for an agent to put to use: each with its label, the file to import
// when it comes from one, and the project's packages it is already in (in lowercase). since keeps labels set after that time.
export async function projectLabels(db, { name, file }, since) {
  const after = new Date(since ?? 0);
  if (Number.isNaN(after.getTime())) throw new Error(`Not a time: ${since}; use one like 2026-01-31T18:00:00Z`);
  const labeled = db.prepare(`SELECT a.id, l.label, l.labeledAt, a.pack, a.path, a.name, a.kind, json_extract(a.source, '$.file') AS file
    FROM asset_labels l JOIN assets a ON a.pack = l.pack AND a.path = l.path
    WHERE l.project = ? AND l.labeledAt > ? ORDER BY l.labeledAt DESC, l.label, a.path`).all(name, after.toISOString());
  if (!labeled.length) return [];
  const { matched } = await scanProject(db, file);
  const byAsset = new Map();
  for (const [packageName, ids] of matched) {
    for (const id of ids) {
      let list = byAsset.get(id);
      if (!list) { list = []; byAsset.set(id, list); }
      list.push(packageName);
    }
  }
  return labeled.map(({ id, ...asset }) => ({ ...asset, inProject: byAsset.get(id) ?? [] }));
}
