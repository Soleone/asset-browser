import { existsSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const packageTag = 0x9e2a83c1;
const firstRead = 64 * 1024;

// Where a package's header ends. It holds everything read here except an actor's own properties.
// Follows FPackageFileSummary: Unreal 5.6 moved the size before the custom versions.
function headerSize(head) {
  if (head.length < 32 || head.readUInt32LE(0) !== packageTag) return 0;
  const legacy = head.readInt32LE(4);
  let at = legacy === -4 ? 12 : 16;
  let engine5 = 0;
  if (legacy <= -8) {
    engine5 = head.readInt32LE(at);
    at += 4;
  }
  at += 4;
  if (engine5 >= 1016) return head.readInt32LE(at + 20);
  return head.readInt32LE(at + 4 + 20 * head.readInt32LE(at));
}

async function readHeader(file) {
  const handle = await open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(firstRead), 0, firstRead, 0);
    const head = buffer.subarray(0, bytesRead);
    const size = headerSize(head);
    if (size <= bytesRead) return head.subarray(0, size);
    const rest = await handle.read(Buffer.alloc(size - bytesRead), 0, size - bytesRead, bytesRead);
    return Buffer.concat([head, rest.buffer.subarray(0, rest.bytesRead)]);
  } finally {
    await handle.close();
  }
}

// Strings are stored as their length with the closing zero, the characters, then the zero.
function strings(buffer, pattern) {
  const text = buffer.latin1Slice();
  return [...text.matchAll(pattern)].filter(({ 0: found, index }) => index >= 4 && buffer.readInt32LE(index - 4) === found.length)
    .map(([found]) => found.slice(0, -1));
}

// shortcut: package names outside Latin-1 are stored as UTF-16 and not followed.
function parse(header) {
  return {
    uses: [...new Set(strings(header, /\/Game\/[^\0]+\0/g).map(name => name.replace(/\..*$/, '').toLowerCase()))],
    type: strings(header, /\/Script\/\w+\.\w+\0/g)[0]?.split('.')[1] ?? '',
  };
}

// Reading a project's packages takes a while the first time, so each is kept until its file changes.
const packages = new Map();
async function readPackage(file) {
  const { mtimeMs, size } = await stat(file);
  const known = packages.get(file);
  if (known?.mtimeMs === mtimeMs && known.size === size) return known;
  const read = { mtimeMs, size, ...parse(await readHeader(file)) };
  packages.set(file, read);
  return read;
}

export async function mapInBatches(items, run) {
  const results = [];
  for (let i = 0; i < items.length; i += 32) results.push(...await Promise.all(items.slice(i, i + 32).map(run)));
  return results;
}

async function readFolder(folder) {
  if (!existsSync(folder)) return [];
  const files = (await readdir(folder, { recursive: true })).filter(file => file.endsWith('.uasset'));
  return mapInBatches(files, file => readFile(join(folder, file)));
}

const lastTag = (text, name, value) => [...text.matchAll(new RegExp(`${name}\\0[\\s\\S]{4}(${value})\\0`, 'g'))].at(-1)?.[1];

// The outliner folders of World Partition levels, by the bytes an actor in one refers to it with.
async function outlinerFolders(content) {
  const folders = new Map();
  for (const file of await readFolder(join(content, '__ExternalObjects__'))) {
    const text = file.latin1Slice();
    const id = /ActorFolder_UID_([0-9A-F-]{35})\0/.exec(text)?.[1].replaceAll('-', '');
    if (id) folders.set(id, { label: lastTag(text, 'FolderLabel', '[^\\0]+'), parent: lastTag(text, 'ParentFolderGuid', '[0-9A-F]{32}') });
  }
  const path = id => folders.has(id) ? [...path(folders.get(id).parent), folders.get(id).label] : [];
  return [...folders.keys()].map(id => ({ path: path(id), bytes: Buffer.from(id, 'hex').swap32() }));
}

// Packages placed in each area.<name> outliner folder, and in each place folder right under one.
async function areaPackages(content) {
  const areas = new Map();
  const folders = await outlinerFolders(content);
  for (const actor of await readFolder(join(content, '__ExternalActors__'))) {
    const [area, place] = folders.find(({ bytes }) => actor.includes(bytes))?.path ?? [];
    if (!area?.startsWith('area.')) continue;
    const { uses } = parse(actor);
    for (const id of place ? [area, `${area}/${place}`] : [area]) areas.set(id, [...areas.get(id) ?? [], ...uses]);
  }
  return areas;
}

// These name a mesh only to preview themselves on.
const previewsOnMesh = /^(?:Anim|BlendSpace|PoseAsset$|Skeleton$|PhysicsAsset$)/;
const areaLabel = id => id.slice('area.'.length).split('/')
  .map(part => part === 'npcs' ? 'NPCs' : part.replaceAll('-', ' ').replace(/^./, letter => letter.toUpperCase())).join(' / ');

// What belongs together in a game, read from the game itself: its areas and places are the outliner folders area.<name>
// and area.<name>/<place>, its enemies the DA_<Name> data assets in an NPCs folder. A group has every catalog asset its
// packages lead to. files maps each package name to its file, matched each one in the catalog to its assets' ids.
export async function projectGroups(content, files, matched, kindOf) {
  const read = new Map(await mapInBatches([...files], async ([name, file]) => [name, await readPackage(join(content, file))]));
  const leaf = name => name.slice(name.lastIndexOf('/') + 1);
  // An animation retargeted inside the project keeps its original's name. Names several originals share say nothing.
  const originals = new Map();
  for (const [name, ids] of matched) {
    if (read.get(name).type === 'AnimSequence') originals.set(leaf(name), originals.has(leaf(name)) ? [] : ids);
  }
  const collect = roots => {
    const reached = new Set(roots.filter(name => read.has(name) && read.get(name).type !== 'World'));
    const ids = new Set();
    // A Set also visits what is added while going through it.
    for (const name of reached) {
      const { type, uses } = read.get(name);
      (matched.get(name) ?? (type === 'AnimSequence' ? originals.get(leaf(name)) : undefined) ?? []).forEach(id => ids.add(id));
      for (const used of uses) {
        const next = read.get(used)?.type;
        if (read.has(used) && next !== 'World' && !(next === 'SkeletalMesh' && previewsOnMesh.test(type))) reached.add(used);
      }
    }
    return ids;
  };
  const areas = [...await areaPackages(content)].map(([id, roots]) => ({ id, label: areaLabel(id), ids: collect(roots) }));
  const enemies = [...files].flatMap(([name, file]) => {
    const enemy = /(?:^|[\\/])NPCs[\\/]DA_([^\\/]+)\.uasset$/i.exec(file)?.[1];
    return enemy ? [{ id: `enemy.${enemy.toLowerCase()}`, label: enemy, ids: collect([name]) }] : [];
  });
  return [areas, enemies].flatMap(groups => groups.sort((a, b) => a.id.localeCompare(b.id)))
    .map(group => ({ ...group, assets: [...group.ids].filter(id => !['texture', 'material'].includes(kindOf(id))).length }))
    .filter(({ assets }) => assets);
}
