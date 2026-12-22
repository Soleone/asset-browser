import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { packageOf } from './catalog.js';
import { generatedFolder, packsFolder } from './fetch.js';
import { mapInBatches, projectGroups } from './project-groups.js';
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

// Each package's file in Content, by its name in lowercase.
export async function listPackages(content) {
  // World Partition keeps one package per placed actor in the __External folders.
  const files = !existsSync(content) ? [] : (await readdir(content, { recursive: true }))
    .filter(file => /\.(?:uasset|umap)$/i.test(file) && !file.startsWith('__External'));
  return new Map(files.map(file => [`/Game/${file.replaceAll('\\', '/').replace(/\.\w+$/, '')}`.toLowerCase(), file]));
}

// The catalog assets whose files are in a project's Content, however they got there: pack assets by their path,
// generated meshes by the folder fetch imports them into, and sounds from folders by the file they were imported from,
// since those are renamed on import. Uncataloged counts the project's other packages.
// shortcut: a pack asset moved or renamed inside the project counts as uncataloged; its file doesn't say where it was.
async function scan(db, project) {
  const content = join(dirname(project), 'Content');
  const folder = packsFolder(project);
  const inPacksFolder = name => Boolean(folder) && name.startsWith(`${folder.toLowerCase()}/`);
  const packages = await listPackages(content);
  const catalogPaths = new Map();
  const folders = new Map();
  for (const name of packages.keys()) {
    // A project can have a pack both under its packsFolder and at the pack's own path.
    const path = inPacksFolder(name) ? `/game${name.slice(folder.length)}` : name;
    catalogPaths.set(path, [...catalogPaths.get(path) ?? [], name]);
    folders.set(dirname(name), [...folders.get(dirname(name)) ?? [], name]);
  }
  const kinds = new Map();
  const matched = new Map();
  const match = (names, id, kind) => {
    kinds.set(id, kind);
    names.forEach(name => matched.set(name, [...matched.get(name) ?? [], id]));
  };
  for (const { id, pack, path, kind } of db.prepare('SELECT id, pack, path, kind FROM assets').iterate()) {
    const names = path.startsWith('/Game/') ? catalogPaths.get(packageOf(path).toLowerCase())
      : path.endsWith('.glb') ? folders.get(generatedFolder(folder, pack, path).toLowerCase()) : undefined;
    if (names) match(names, id, kind);
  }
  const topFolder = name => name.split('/')[2];
  // Packs outside packsFolder are known by what is matched so far, before sounds the game imported itself.
  const packFolders = new Set([...matched.keys()].filter(name => !inPacksFolder(name)).map(topFolder));
  const sources = new Map();
  await mapInBatches([...packages].filter(([name]) => !matched.has(name)), async ([name, file]) => {
    const md5 = await soundSource(join(content, file));
    if (md5) sources.set(md5, [...sources.get(md5) ?? [], name]);
  });
  if (sources.size) {
    const sounds = db.prepare(`SELECT id, json_extract(source, '$.file') AS file, json_extract(source, '$.stamp') AS stamp
      FROM assets WHERE kind = 'sound' AND file IS NOT NULL`).all();
    await mapInBatches(sounds, async sound => {
      const names = sources.get(await soundHash(sound));
      if (names) match(names, sound.id, 'sound');
    });
  }
  const inPack = name => inPacksFolder(name) || packFolders.has(topFolder(name));
  const groups = await projectGroups(content, packages, matched, id => kinds.get(id), inPack);
  return { ids: new Set(kinds.keys()), uncataloged: packages.size - matched.size, groups, matched, inPack };
}

const scans = new Map();

// Reads the project again, so assets added or deleted in Unreal count from here on.
export async function scanProject(db, project) {
  const found = await scan(db, project);
  scans.set(project, found);
  return found;
}

export const lastScan = async (db, project) => scans.get(project) ?? await scanProject(db, project);

// As of the last scan, so paging through results stays consistent. A group's id narrows it to that group.
export async function projectAssets(db, project, group) {
  const { ids, groups } = await lastScan(db, project);
  if (!group) return ids;
  const found = groups.find(({ id }) => id === group);
  if (!found) throw new Error(`Unknown project group ${group}`);
  return found.ids;
}

// The groups one asset is in, as of the last scan.
export async function groupsOfAsset(db, project, pack, path) {
  const { id: asset } = db.prepare('SELECT id FROM assets WHERE pack = ? AND path = ?').get(pack, path) ?? {};
  const { groups } = await lastScan(db, project);
  return groups.filter(({ ids }) => ids.has(asset)).map(({ id }) => id);
}
