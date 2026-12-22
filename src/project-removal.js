import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rmdir, stat } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { projectEditor } from './fetch.js';
import { lastScan, listPackages } from './project-assets.js';
import { filesIn, lastTag, mapInBatches, mentioned, parse, previewsOnMesh, readPackage } from './project-groups.js';

// Removed files wait here in their Content folders, so a removal can be undone. Unreal projects don't commit Saved.
const removedFolder = project => join(dirname(project), 'Saved', 'AssetBrowserRemoved');

// What names each package: other packages, placed actors, and the project's code, settings, data and scripts.
async function findUsers(project, packages, { matched, inPack }) {
  const root = dirname(project);
  const content = join(root, 'Content');
  const users = new Map();
  const add = (user, names) => {
    for (const name of new Set(names)) {
      if (!users.has(name)) users.set(name, []);
      users.get(name).push(user);
    }
  };
  const read = new Map();
  await mapInBatches([...packages], async ([name, file]) => {
    const { type, uses } = await readPackage(join(content, file));
    read.set(name, { type, uses });
    // A header leaves out paths the game's own assets keep as plain text.
    const texts = inPack(name) || matched.has(name) ? [] : mentioned(await readFile(join(content, file)));
    add({ name, type, label: file.replaceAll('\\', '/').replace(/\.\w+$/, '') }, [...uses, ...texts].filter(used => used !== name));
  });
  await mapInBatches(await filesIn(join(content, '__ExternalActors__')), async file => {
    const actor = await readFile(file);
    add({ label: `${lastTag(actor.latin1Slice(), 'ActorLabel', '[^\\0]+') ?? basename(file)} (placed in a level)` }, [...parse(actor).uses, ...mentioned(actor)]);
  });
  const texts = await Promise.all([['Source', /\.(?:cpp|h|cs)$/i], ['Config', /\.ini$/i], ['data', /\.json$/i], ['scripts', /\.\w+$/]]
    .map(([folder, named]) => filesIn(join(root, folder), named)));
  const settings = join(root, 'asset-browser.json');
  if (existsSync(settings)) texts.push([settings]);
  await mapInBatches(texts.flat(), async file => add({ label: relative(root, file).replaceAll('\\', '/') }, mentioned(await readFile(file))));
  // Plugins can have content of their own.
  await mapInBatches(await filesIn(join(root, 'Plugins'), /\.(?:uasset|umap)$/i), async file =>
    add({ label: relative(root, file).replaceAll('\\', '/') }, (await readPackage(file)).uses));
  return { read, usersOf: name => users.get(name) ?? [] };
}

// The files that leave with the assets: their own, and those of packs and generated meshes that nothing else uses then,
// such as their materials and textures. The game's own files never leave with them. withUsers also takes the pack files
// that use them, such as a demo door for its mesh.
export async function planRemoval(db, project, assets, withUsers) {
  // Matching with the catalog is slow and only changes with it. What uses what is read again.
  const found = await lastScan(db, project);
  const { matched, inPack } = found;
  const content = join(dirname(project), 'Content');
  const packages = await listPackages(content);
  const id = db.prepare('SELECT id FROM assets WHERE pack = ? AND path = ?');
  const wanted = new Set(assets.map(({ pack, path }) => id.get(pack, path)?.id));
  const chosen = new Set([...matched].filter(([name, ids]) => packages.has(name) && ids.some(asset => wanted.has(asset))).map(([name]) => name));
  if (!chosen.size) throw new Error('The project no longer has these assets');
  const [{ read, usersOf }, editor] = await Promise.all([findUsers(project, packages, found), projectEditor(project)]);
  // Only previewing on a mesh doesn't hold it, but it does keep it from leaving with something else.
  const holders = name => usersOf(name).filter(({ type }) => !(read.get(name).type === 'SkeletalMesh' && previewsOnMesh.test(type ?? '')));
  if (withUsers) for (const name of chosen) holders(name).forEach(user => user.name && inPack(user.name) && chosen.add(user.name));
  const leaving = new Set(chosen);
  for (const name of leaving) {
    for (const used of read.get(name).uses) if (read.has(used) && read.get(used).type !== 'World' && (inPack(used) || matched.has(used))) leaving.add(used);
  }
  const staysUsed = user => !leaving.has(user.name);
  for (let kept = true; kept;) {
    kept = false;
    for (const name of leaving) if (!chosen.has(name) && usersOf(name).some(staysUsed)) kept = leaving.delete(name);
  }
  const held = [...chosen].flatMap(name => holders(name).filter(staysUsed));
  const usedBy = [...new Set(held.map(({ label }) => label))].sort();
  const files = [...leaving].map(name => packages.get(name)).sort();
  const sizes = await mapInBatches(files, async file => (await stat(join(content, file))).size);
  return { files, bytes: sizes.reduce((sum, size) => sum + size, 0), usedBy,
    onlyByPacks: held.length > 0 && held.every(({ name }) => name && inPack(name)),
    blockers: editor ? [editor.pid ? 'Close the project in Unreal first.' : `Couldn't tell whether Unreal has the project open. ${editor.warning}`] : [] };
}

async function removeEmptyFolders(from, stop) {
  for (let folder = from; folder !== stop && !(await readdir(folder)).length; folder = dirname(folder)) await rmdir(folder);
}

// Moves every file or none.
async function moveAll(files, from, to) {
  const moved = [];
  try {
    for (const file of files) {
      await mkdir(dirname(join(to, file)), { recursive: true });
      await rename(join(from, file), join(to, file));
      moved.push(file);
    }
  } catch (error) {
    for (const file of moved) await rename(join(to, file), join(from, file));
    throw new Error(`Nothing was moved: ${error.message}`, { cause: error });
  }
  for (const folder of new Set(files.map(file => dirname(join(from, file))))) if (existsSync(folder)) await removeEmptyFolders(folder, from);
}

// files is the reviewed plan's list, so nothing leaves that wasn't shown.
export async function removeAssets(db, project, { assets, withUsers, files }) {
  const plan = await planRemoval(db, project, assets, withUsers);
  if (plan.blockers.length) throw new Error(plan.blockers.join(' '));
  if (plan.usedBy.length) throw new Error(`Still used by ${plan.usedBy.join(', ')}`);
  if (plan.files.join('\n') !== files.join('\n')) throw new Error('The project changed since this was shown. Look at it again.');
  const id = new Date().toISOString().replace(/\D/g, '');
  await moveAll(files, join(dirname(project), 'Content'), join(removedFolder(project), id));
  return { id, files: files.length };
}

export async function restoreRemoval(project, id) {
  const from = join(removedFolder(project), /^\d+$/.test(id) ? id : 'none');
  const content = join(dirname(project), 'Content');
  const files = (await filesIn(from, /\.(?:uasset|umap)$/i)).map(file => relative(from, file));
  if (!files.length) throw new Error('These files are no longer kept');
  const back = files.find(file => existsSync(join(content, file)));
  if (back) throw new Error(`${back} is in the project again, so nothing was put back`);
  await moveAll(files, from, content);
  await rmdir(from);
  return { files: files.length };
}
