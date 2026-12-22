import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { packageOf } from './catalog.js';
import { generatedFolder, packsFolder } from './fetch.js';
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

async function mapInBatches(items, run) {
  const results = [];
  for (let i = 0; i < items.length; i += 32) results.push(...await Promise.all(items.slice(i, i + 32).map(run)));
  return results;
}

// The catalog assets whose files are in a project's Content, however they got there: pack assets by their path,
// generated meshes by the folder fetch imports them into, and sounds from folders by the file they were imported from,
// since those are renamed on import. Uncataloged counts the project's other packages.
// shortcut: a pack asset moved or renamed inside the project counts as uncataloged; its file doesn't say where it was.
async function scan(db, project) {
  const content = join(dirname(project), 'Content');
  const folder = packsFolder(project);
  // World Partition keeps one package per placed actor in the __External folders.
  const files = !existsSync(content) ? [] : (await readdir(content, { recursive: true }))
    .filter(file => /\.(?:uasset|umap)$/i.test(file) && !file.startsWith('__External'));
  const unmatched = new Map();
  const catalogPaths = new Map();
  const folders = new Map();
  for (const file of files) {
    const name = `/Game/${file.replaceAll('\\', '/').replace(/\.\w+$/, '')}`.toLowerCase();
    unmatched.set(name, file);
    // A project can have a pack both under its packsFolder and at the pack's own path.
    const path = folder && name.startsWith(`${folder.toLowerCase()}/`) ? `/game${name.slice(folder.length)}` : name;
    catalogPaths.set(path, [...catalogPaths.get(path) ?? [], name]);
    folders.set(dirname(name), [...folders.get(dirname(name)) ?? [], name]);
  }
  const ids = new Set();
  for (const { id, pack, path } of db.prepare('SELECT id, pack, path FROM assets').iterate()) {
    const names = path.startsWith('/Game/') ? catalogPaths.get(packageOf(path).toLowerCase())
      : path.endsWith('.glb') ? folders.get(generatedFolder(folder, pack, path).toLowerCase()) : undefined;
    if (!names) continue;
    ids.add(id);
    names.forEach(name => unmatched.delete(name));
  }
  const sources = new Map();
  await mapInBatches([...unmatched], async ([name, file]) => {
    const md5 = await soundSource(join(content, file));
    if (md5) sources.set(md5, [...sources.get(md5) ?? [], name]);
  });
  if (sources.size) {
    const sounds = db.prepare(`SELECT id, json_extract(source, '$.file') AS file, json_extract(source, '$.stamp') AS stamp
      FROM assets WHERE kind = 'sound' AND file IS NOT NULL`).all();
    await mapInBatches(sounds, async sound => {
      const names = sources.get(await soundHash(sound));
      if (!names) return;
      ids.add(sound.id);
      names.forEach(name => unmatched.delete(name));
    });
  }
  return { ids, uncataloged: unmatched.size };
}

const scans = new Map();

// Reads the project again, so assets added or deleted in Unreal count from here on.
export async function scanProject(db, project) {
  const found = await scan(db, project);
  scans.set(project, found);
  return found;
}

// As of the last scan, so paging through results stays consistent.
export const projectAssets = async (db, project) => (scans.get(project) ?? await scanProject(db, project)).ids;
