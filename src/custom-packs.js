import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { deleteAsset } from './catalog.js';
import { addFolder, assertFolderDoesNotOverlap, folders, packId } from './folders.js';
import { nativePath } from './windows.js';

export function customPacks(db, catalog, configured) {
  const root = resolve(nativePath(configured ?? join(dirname(catalog), 'generated')));
  const key = path => process.platform === 'win32' ? path.toLowerCase() : path;
  const listed = () => folders(db).find(({ path }) => key(resolve(nativePath(path))) === key(root))?.path;
  const register = () => {
    // Do not follow a link at the write root or treat one as a pack.
    if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Custom pack root is not a directory: ${root}`);
    if (!listed()) addFolder(db, root);
    return listed();
  };
  const entries = () => existsSync(root) ? readdirSync(root, { withFileTypes: true }) : [];
  const targets = () => {
    if (!existsSync(root)) return [];
    const folder = register();
    return entries().filter(entry => entry.isDirectory()).map(({ name: title }) => ({ pack: packId(folder, title), title }));
  };
  function findTarget(id) {
    const pack = targets().find(pack => pack.pack === id || pack.title.toLowerCase() === id.toLowerCase());
    if (!pack) return;
    const directory = join(root, pack.title);
    if (dirname(realpathSync(directory)) !== realpathSync(root)) throw new Error('Custom pack is outside the generated sounds folder');
    return { ...pack, directory };
  }
  function soundFile(pack, path, generatedOnly) {
    if (typeof pack !== 'string' || typeof path !== 'string') return;
    const parts = path.split('/');
    if (parts.some(part => !part || part === '.' || part === '..' || /[\\:\x00]/.test(part))) return;
    const target = findTarget(pack);
    if (!target) return;
    const asset = db.prepare("SELECT id, pack, path, source FROM assets WHERE pack = ? AND path = ? AND kind = 'sound'")
      .get(target.pack, path);
    if (!asset) return;
    const source = JSON.parse(asset.source);
    const generated = source.generated && /\.wav$/i.test(path);
    if (generatedOnly && (!generated || basename(path) !== path)) return;
    const file = join(target.directory, ...parts);
    if (typeof source.file !== 'string' || key(resolve(nativePath(source.file))) !== key(file)
      || !lstatSync(file, { throwIfNoEntry: false })?.isFile()
      || key(realpathSync(file)) !== key(join(realpathSync(target.directory), ...parts))) return;
    const sidecar = generated ? `${file}.json` : undefined;
    const sidecarStat = sidecar && lstatSync(sidecar, { throwIfNoEntry: false });
    if (sidecarStat && !sidecarStat.isFile()) return;
    return { asset, file, sidecar: sidecarStat ? sidecar : undefined };
  }
  return {
    list() {
      const count = db.prepare("SELECT count(*) AS sounds FROM assets WHERE pack = ? AND kind = 'sound'");
      return targets().sort((a, b) => a.title.localeCompare(b.title)).map(pack => ({ ...pack, sounds: count.get(pack.pack).sounds }));
    },
    root,
    masterRoot: `${root}.masters`,
    draftRoot: `${root}.drafts`,
    motionRoot: `${root}.motions`,
    briefRoot: `${root}.briefs`,
    registeredRoot: listed,
    registerExisting: () => { if (existsSync(root)) register(); },
    create(name) {
      if (typeof name !== 'string' || !/^[\p{L}\p{N}_-][\p{L}\p{N} ._-]{0,63}$/u.test(name) || name.includes('..') || /[. ]$/.test(name)
        || /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?: *\.|$)/i.test(name)) {
        throw new Error('Use 1 to 64 letters, numbers, spaces, dots, hyphens or underscores and a Windows-safe folder name');
      }
      if (!existsSync(root) && !listed()) assertFolderDoesNotOverlap(db, root);
      mkdirSync(root, { recursive: true });
      const folder = register();
      if (entries().some(entry => entry.name.toLowerCase() === name.toLowerCase())) throw new Error(`A pack named ${name} already exists`);
      mkdirSync(join(root, name));
      return { pack: packId(folder, name), title: name, sounds: 0 };
    },
    target(id) {
      const pack = findTarget(id);
      if (!pack) throw new Error('Choose an existing custom pack');
      return pack;
    },
    canDeleteSound(pack, path) {
      const folder = listed();
      return Boolean(folder && pack.startsWith(`${folder}/`) && soundFile(pack, path, false));
    },
    delete({ pack, path }, { generatedOnly = true } = {}) {
      const sound = soundFile(pack, path, generatedOnly);
      if (!sound) throw new Error(generatedOnly
        ? 'Only generated WAVs in custom packs can be deleted'
        : 'Only sound files in custom packs can be deleted');
      const { asset, file, sidecar } = sound;
      unlinkSync(file);
      if (sidecar) unlinkSync(sidecar);
      deleteAsset(db, asset);
      return { deleted: true };
    },
  };
}
