import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { saveAssets, store } from './catalog.js';
import { meshSizeCm } from './mesh-size.js';
import { nativePath } from './windows.js';

const exec = promisify(execFile);
const kinds = { '.wav': 'sound', '.mp3': 'sound', '.ogg': 'sound', '.opus': 'sound', '.flac': 'sound', '.m4a': 'sound',
  '.aif': 'sound', '.aiff': 'sound', '.png': 'texture', '.jpg': 'texture', '.jpeg': 'texture', '.webp': 'texture', '.glb': 'static-mesh' };
// A generated mesh keeps its picture and reference image beside it; they belong to the mesh, not the pack's textures.
const meshPicture = /^(.+)-(?:preview|reference)\.png$/i;
function isMeshPicture(directory, name) {
  const picture = meshPicture.exec(name);
  if (picture && existsSync(join(directory, `${picture[1]}.glb`))) return true;
  // Unreal extracts the FBX's embedded maps beside the original when it imports it.
  if (!/\.fbm$/i.test(directory) || !/\.png$/i.test(name)) return false;
  const mesh = directory.slice(0, -4) + '.glb';
  return existsSync(mesh) && Boolean(generatedModel(mesh));
}
// Each subfolder of a source is a pack, as in a folder of downloaded packs; files beside them form a pack of the source.
const LOOSE = '';

// Folders of sounds and pictures from outside Fab, listed by hand like projects. A path is stored as the side that added
// it wrote it, and pack ids build on it, so a WSL and a Windows run of one catalog agree on them.
export const folders = db => db.prepare('SELECT path FROM folders ORDER BY path COLLATE NOCASE').all()
  .map(({ path }) => ({ path, found: existsSync(nativePath(path)) }));

// Resolve existing ancestors too, so a not-yet-created source cannot slip under a listed folder through an alias.
function physicalPath(path) {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(physicalPath(parent), basename(path));
}

export function assertFolderDoesNotOverlap(db, path) {
  const physical = physicalPath(path);
  const overlap = folders(db).find(listed => {
    const other = physicalPath(resolve(nativePath(listed.path)));
    return [relative(other, physical), relative(physical, other)].some(part => part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part));
  });
  if (overlap) throw new Error(`${path} overlaps ${overlap.path}, which is already listed`);
}

export function addFolder(db, input) {
  const path = resolve(nativePath(input));
  if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`No folder at ${path}`);
  assertFolderDoesNotOverlap(db, path);
  db.prepare('INSERT INTO folders(path) VALUES (?)').run(path);
  return folders(db);
}

// Removes the folder from the list and its assets from the catalog; the folder itself is never touched.
export function removeFolder(db, path) {
  for (const pack of packsOf(db, path)) saveAssets(db, pack, []);
  db.prepare('DELETE FROM folders WHERE path = ?').run(path);
  return folders(db);
}

export const packId = (folder, name) => name === LOOSE ? folder : `${folder}/${name}`;
const packsOf = (db, folder) => db.prepare('SELECT DISTINCT pack FROM assets WHERE pack = ?1 OR substr(pack, 1, length(?1) + 1) = ?1 || \'/\'')
  .all(folder).map(row => row.pack);

async function probe(kind, file) {
  if (kind === 'texture') {
    const { default: sharp } = await import('sharp');
    const { width, height } = await sharp(file, { limitInputPixels: false }).metadata();
    return { width, height };
  }
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number.isFinite(parseFloat(stdout)) ? { durationSeconds: Math.round(parseFloat(stdout) * 10) / 10 } : {};
}

function generatedModel(file) {
  try {
    const meta = JSON.parse(readFileSync(`${file}.json`, 'utf8'));
    if (typeof meta?.prompt === 'string' && ['prop', 'character', 'creature', 'motion'].includes(meta.kind)) return meta;
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
}

const pictureOf = file => file.replace(/\.glb$/i, '-preview.png');

async function storeFront(previewDir, picture) {
  const { convertMedia } = await import('./media.js');
  const { extension, bytes } = await convertMedia('mesh-front', picture);
  return store(previewDir, bytes, extension);
}

// Meshes cataloged while their picture was still the 1024 px sheet of four views. previewKey stays, so labels do too.
async function withFront(previewDir, asset, file) {
  const [shown] = JSON.parse(asset.previews);
  if (!shown || !/\.glb$/i.test(file) || !existsSync(pictureOf(file))) return asset;
  const { default: sharp } = await import('sharp');
  if ((await sharp(join(previewDir, shown)).metadata()).width !== 1024) return asset;
  return { ...asset, previews: JSON.stringify([await storeFront(previewDir, pictureOf(file))]) };
}

// A generated motion is a skeleton and its clip. Any other GLB is a mesh, which keeps its own materials; a generated one
// has its Blender render beside it, whose front is the picture, and a character or creature is a skeletal mesh.
async function convertGlb(previewDir, file, stamp, rigged) {
  const { convertMedia } = await import('./media.js');
  const generated = generatedModel(file);
  if (generated?.kind === 'motion') {
    const { extension, bytes } = await convertMedia('animation', file);
    return { kind: 'animation', source: JSON.stringify({ file, stamp, generated }), previews: '[]', previewKey: '',
      media: [{ role: 'animation', file: store(previewDir, bytes, extension), bytes: bytes.length }] };
  }
  const { extension, bytes } = await convertMedia('model', rigged ?? file, { keepMaterials: true });
  const picture = pictureOf(file);
  const previews = existsSync(picture) ? [await storeFront(previewDir, picture)] : [];
  return { kind: ['character', 'creature'].includes(generated?.kind) ? 'skeletal-mesh' : 'static-mesh',
    source: JSON.stringify({ sizeCm: meshSizeCm(file), file, stamp, embeddedMaterials: true, generated, previewRig: rigged ? 'manny' : undefined }), previews: JSON.stringify(previews),
    previewKey: previews.join(':'), media: [{ role: 'model', file: store(previewDir, bytes, extension), bytes: bytes.length }] };
}

// Makes an asset from a file: Opus audio, a 1024 px WebP that is also its picture, or a model.
async function convert(previewDir, kind, file, stamp) {
  if (kind === 'static-mesh') return convertGlb(previewDir, file, stamp);
  const { convertMedia } = await import('./media.js');
  const role = kind === 'sound' ? 'audio' : 'texture';
  const { extension, bytes } = await convertMedia(role, file);
  const stored = store(previewDir, bytes, extension);
  const previews = kind === 'texture' ? [stored] : [];
  let generated;
  if (kind === 'sound' && extname(file).toLowerCase() === '.wav') {
    try {
      const meta = JSON.parse(readFileSync(`${file}.json`, 'utf8'));
      if (meta?.model === 'stabilityai/stable-audio-3-medium' && typeof meta.prompt === 'string' && Number.isInteger(meta.seed)) generated = meta;
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  }
  return { kind, source: JSON.stringify({ file, stamp, ...await probe(kind, file), generated }), previews: JSON.stringify(previews),
    previewKey: previews.join(':'), media: [{ role, file: stored, bytes: bytes.length }] };
}

// Meshes cataloged before their size was noted.
export function addMissingSizes(db) {
  const save = db.prepare('UPDATE assets SET source = ? WHERE id = ?');
  for (const { id, source } of db.prepare(`SELECT id, source FROM assets WHERE json_extract(source, '$.embeddedMaterials') AND json_extract(source, '$.sizeCm') IS NULL`).all()) {
    const { file, ...rest } = JSON.parse(source);
    if (!existsSync(nativePath(file))) continue;
    // The file may have changed since, and one broken file must not keep the app from starting.
    try { save.run(JSON.stringify({ sizeCm: meshSizeCm(nativePath(file)), file, ...rest }), id); }
    catch (error) { console.error(`asset-browser: no size for ${file}: ${error.message}`); }
  }
}

export async function indexFolderGlb(db, previewDir, pack, file, rigged) {
  const { size, mtimeMs } = statSync(file);
  const path = basename(file);
  saveAssets(db, pack, [{ path, name: basename(path, extname(path)),
    ...await convertGlb(previewDir, file, `${size}:${Math.round(mtimeMs)}`, rigged) }], { prune: false });
}

export async function indexFolderSound(db, previewDir, pack, file) {
  const { size, mtimeMs } = statSync(file);
  const path = basename(file);
  saveAssets(db, pack, [{ path, name: basename(path, extname(path)),
    ...await convert(previewDir, 'sound', file, `${size}:${Math.round(mtimeMs)}`) }], { prune: false });
}

// Brings each listed folder's sounds and pictures into the catalog. A file whose size and time are unchanged keeps
// what it has; others are converted, four at a time, and saved every 50 so a stopped scan keeps its work. A folder that
// can't be reached (a network drive offline) keeps its assets; a file that won't convert is left out and logged.
// found counts as it goes, for a live status: files seen, how many need converting, converted and left out.
export async function scanFolders(db, previewDir, { log, signal, onSaved, found = { files: 0, toConvert: 0, converted: 0, failed: 0 } }) {
  for (const { path: folder } of folders(db)) {
    const root = nativePath(folder);
    if (!existsSync(root)) { log(`folder ${folder} is not reachable; its assets stay as they are`); continue; }
    const byPack = Map.groupBy(readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && kinds[extname(entry.name).toLowerCase()] && !isMeshPicture(entry.parentPath, entry.name))
      .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep)), parts => parts.length > 1 ? parts[0] : LOOSE);
    for (const gone of packsOf(db, folder).filter(pack => ![...byPack.keys()].some(name => packId(folder, name) === pack))) {
      log(`${gone} is gone from its folder; removed ${saveAssets(db, gone, [])} assets`);
    }
    for (const [name, files] of byPack) {
      signal.throwIfAborted();
      const pack = packId(folder, name);
      const known = new Map(db.prepare('SELECT path, kind, source, previews, previewKey, media FROM assets WHERE pack = ?').all(pack)
        .map(row => [row.path, { ...row, media: JSON.parse(row.media) }]));
      const records = [];
      const todo = [];
      for (const parts of files) {
        const path = (name === LOOSE ? parts : parts.slice(1)).join('/');
        const file = join(root, ...parts);
        const { size, mtimeMs } = statSync(file);
        const stamp = `${size}:${Math.round(mtimeMs)}`;
        const kept = known.get(path);
        const named = { path, name: basename(path, extname(path)) };
        if (kept && JSON.parse(kept.source).stamp === stamp) {
          // One broken picture must not stop the scan.
          const shown = await withFront(previewDir, kept, file)
            .catch(error => { log(`${file} keeps its old picture: ${error.message}`); return kept; });
          records.push({ ...shown, ...named });
        }
        else todo.push({ ...named, file, stamp, kind: kinds[extname(file).toLowerCase()] });
      }
      found.files += files.length;
      found.toConvert += todo.length;
      if (todo.length) log(`${pack}: converting ${todo.length} new or changed files of ${files.length}`);
      let batch = [];
      const flush = () => {
        if (!batch.length) return;
        saveAssets(db, pack, batch, { prune: false });
        batch = [];
        onSaved?.();
      };
      const worker = async () => {
        for (let job; (job = todo.shift());) {
          signal.throwIfAborted();
          try {
            const record = { path: job.path, name: job.name, ...await convert(previewDir, job.kind, job.file, job.stamp) };
            records.push(record);
            batch.push(record);
            found.converted++;
            if (batch.length >= 50) flush();
          } catch (error) {
            signal.throwIfAborted();
            found.failed++;
            log(`${job.file} left out: ${String(error.stderr || error.message).trim().split('\n').at(-1)}`);
          }
        }
      };
      await Promise.all(Array.from({ length: 4 }, worker));
      flush();
      const removed = saveAssets(db, pack, records);
      if (removed) log(`${pack}: removed ${removed} assets whose files are gone`);
      onSaved?.();
    }
  }
  return found;
}
