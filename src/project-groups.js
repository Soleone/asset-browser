import { existsSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const packageTag = 0x9e2a83c1;
const firstRead = 64 * 1024;

// Where a package's header ends, and where its table of names is. The header holds everything read here except an
// actor's own properties. Follows FPackageFileSummary: Unreal 5.6 moved the size before the custom versions.
function summary(head) {
  if (head.length < 32 || head.readUInt32LE(0) !== packageTag) return { size: 0, names: 0, namesAt: 0 };
  const legacy = head.readInt32LE(4);
  let at = legacy === -4 ? 12 : 16;
  let engine5 = 0;
  if (legacy <= -8) {
    engine5 = head.readInt32LE(at);
    at += 4;
  }
  at += 4;
  const versions = engine5 >= 1016 ? at + 24 : at;
  const afterVersions = versions + 4 + 20 * head.readInt32LE(versions);
  const sizeAt = engine5 >= 1016 ? at + 20 : afterVersions;
  const nameAt = engine5 >= 1016 ? afterVersions : afterVersions + 4;
  const flags = nameAt + 4 + stringBytes(head.readInt32LE(nameAt));
  return { size: head.readInt32LE(sizeAt), names: head.readInt32LE(flags + 4), namesAt: head.readInt32LE(flags + 8) };
}

// A negative length counts UTF-16 characters.
const stringBytes = length => length < 0 ? -2 * length : length;

async function readHeader(file) {
  const handle = await open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(firstRead), 0, firstRead, 0);
    const head = buffer.subarray(0, bytesRead);
    const { size } = summary(head);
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

const packageName = name => name.replace(/\..*$/, '').toLowerCase();

// Unreal keeps the number of a name like SM_Sword_1 out of the table: each use is the name's index, then the number plus
// one. Any such pair of integers counts, so this can also find a numbered package that isn't used.
function numberedPackages(buffer) {
  const { names, namesAt } = summary(buffer);
  const found = [];
  for (let index = 0, at = namesAt; index < names; index++) {
    const length = buffer.readInt32LE(at);
    const name = buffer.latin1Slice(at + 4, at + 3 + stringBytes(length));
    // Each name is followed by its hash.
    at += 4 + stringBytes(length) + 4;
    if (!name.startsWith('/Game/')) continue;
    const key = Buffer.alloc(4);
    key.writeInt32LE(index);
    for (let use = buffer.indexOf(key); use >= 0 && use + 8 <= buffer.length; use = buffer.indexOf(key, use + 1)) {
      const number = buffer.readInt32LE(use + 4);
      if (number > 0 && number < 10_000) found.push(`${packageName(name)}_${number - 1}`);
    }
  }
  return found;
}

// shortcut: package names outside Latin-1 are stored as UTF-16 and not followed.
export function parse(buffer) {
  return {
    uses: [...new Set([...strings(buffer, /\/Game\/[^\0]+\0/g).map(packageName), ...numberedPackages(buffer)])],
    type: strings(buffer, /\/Script\/\w+\.\w+\0/g)[0]?.split('.')[1] ?? '',
    // Of a Blueprint, the C++ class it is made from.
    parent: /\/Script\/\w+\.\w+(?='$)/.exec(lastTag(buffer.latin1Slice(), 'NativeParentClass', '[^\\0]+') ?? '')?.[0],
  };
}

// Reading a project's files takes a while the first time, so what read finds in each is kept until the file changes.
export function untilChanged(read) {
  const files = new Map();
  return async file => {
    const { mtimeMs, size } = await stat(file);
    const known = files.get(file);
    if (known?.mtimeMs === mtimeMs && known.size === size) return known.found;
    const found = await read(file);
    files.set(file, { mtimeMs, size, found });
    return found;
  };
}
export const readPackage = untilChanged(async file => parse(await readHeader(file)));

// A few run at once, each starting as soon as another ends.
export async function mapInBatches(items, run) {
  const results = [];
  const queue = items.entries();
  await Promise.all(Array.from({ length: 64 }, async () => {
    for (const [i, item] of queue) results[i] = await run(item);
  }));
  return results;
}

export async function filesIn(folder, named) {
  if (!existsSync(folder)) return [];
  return (await readdir(folder, { recursive: true })).filter(file => named.test(file)).map(file => join(folder, file));
}
const readFolder = async (folder, named, read) => mapInBatches(await filesIn(folder, named), read);

export const lastTag = (text, name, value) => [...text.matchAll(new RegExp(`${name}\\0[\\s\\S]{4}(${value})\\0`, 'g'))].at(-1)?.[1];

const readOutlinerFolder = untilChanged(async file => {
  const text = (await readFile(file)).latin1Slice();
  const id = /ActorFolder_UID_([0-9A-F-]{35})\0/.exec(text)?.[1].replaceAll('-', '');
  return id && { id, label: lastTag(text, 'FolderLabel', '[^\\0]+'), parent: lastTag(text, 'ParentFolderGuid', '[0-9A-F]{32}') };
});

// The outliner folders of World Partition levels, by the bytes an actor in one refers to it with.
async function outlinerFolders(files) {
  const found = await mapInBatches(files, readOutlinerFolder);
  const folders = new Map(found.filter(Boolean).map(folder => [folder.id, folder]));
  const path = id => folders.has(id) ? [...path(folders.get(id).parent), folders.get(id).label] : [];
  return [...folders.keys()].map(id => ({ path: path(id), bytes: Buffer.from(id, 'hex').swap32() }));
}

// item.cell-key is DA_CellKey.
const plainId = id => id.replaceAll('-', '');

// From data/world.json: what each id leads to, a crate's loot table to its items or an enemy to its weapon and loot, and
// the kind an item has there, such as key.
async function readWorld(root) {
  const file = join(root, 'data', 'world.json');
  const world = existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : {};
  const entries = Object.assign({}, ...Object.values(world));
  const leadTo = ids => {
    const reached = new Set(ids);
    for (const id of reached) (JSON.stringify(entries[id])?.match(/(?:item|weapon|loot)\.[\w-]+/g) ?? []).forEach(led => reached.add(led));
    return [...reached];
  };
  return { leadTo, itemKinds: new Map(Object.entries(world.items ?? {}).map(([id, { kind }]) => [plainId(id), kind])) };
}

// Tells the game's own actor class in a path like /Script/Game.Chest.
async function gameClasses(root) {
  const source = join(root, 'Source');
  const modules = new Set((existsSync(source) ? await readdir(source) : []).filter(name => existsSync(join(source, name, `${name}.Build.cs`))));
  return path => {
    const [, module, type] = /^\/Script\/(\w+)\.(\w+)$/.exec(path) ?? [];
    return modules.has(module) ? type : undefined;
  };
}

const readActor = untilChanged(async file => {
  const bytes = await readFile(file);
  // Of a Blueprint, the type is the C++ class it is made from.
  return { bytes, uses: parse(bytes).uses, names: strings(bytes, /(?:item|weapon|loot|npc)\.[\w-]+\0/g),
    type: lastTag(bytes.latin1Slice(), 'ActorMetaDataClass', '[^\\0]+') };
});

// Packages placed in any level, in each area.<name> outliner folder, in each place folder right under one, and by each of
// the game's own actor classes in an area. An area also has the items and weapons its actors name by id, such as
// item.cell-key for a pickup or lock, or lead to through data/world.json. looks maps each id to its data asset. A class is
// a kind of thing when blueprints has it or an actor of it is in a things or dressing folder; others, such as exits, aren't.
async function placedPackages({ actors, outliner }, looks, blueprints, leadTo, gameClass) {
  const areas = new Map();
  const things = new Map();
  const thingTypes = new Set(blueprints);
  const anywhere = new Set();
  const add = (groups, id, uses) => {
    let list = groups.get(id);
    if (!list) { list = []; groups.set(id, list); }
    list.push(...uses);
  };
  const [folders, placed] = await Promise.all([outlinerFolders(outliner), mapInBatches(actors, readActor)]);
  for (const { bytes: actor, uses, names, type: path } of placed) {
    uses.forEach(name => anywhere.add(name));
    const [area, place, ...inside] = folders.find(({ bytes }) => actor.includes(bytes))?.path ?? [];
    if (!area?.startsWith('area.')) continue;
    const holds = leadTo(names).flatMap(id => looks.get(plainId(id)) ?? []);
    add(areas, area, [...uses, ...holds]);
    if (place) add(areas, `${area}/${place}`, [...uses, ...holds]);
    const type = gameClass(path);
    if (!type) continue;
    add(things, type, uses);
    if (['things', 'dressing'].includes(inside[0])) thingTypes.add(type);
  }
  return { areas, things: new Map([...things].filter(([type]) => thingTypes.has(type))), anywhere };
}

// Every package path in a file's text, wherever it is.
export const mentioned = text => (text.latin1Slice().match(/\/Game\/[\w/-]+/g) ?? []).map(packageName);

const readMentions = untilChanged(async file => mentioned(await readFile(file)));

// Packages the game names in its code and settings.
async function namedPackages(root) {
  return (await Promise.all([readFolder(join(root, 'Source'), /\.(?:cpp|h)$/i, readMentions), readFolder(join(root, 'Config'), /\.ini$/i, readMentions)])).flat(2);
}

// These name a mesh only to preview themselves on.
export const previewsOnMesh = /^(?:Anim|BlendSpace|PoseAsset$|Skeleton$|PhysicsAsset$)/;
// LightSource reads Light source.
const nameLabel = name => name.replace(/(?<=[a-z\d])[A-Z]/g, letter => ` ${letter.toLowerCase()}`);
const areaLabel = name => name === 'npcs' ? 'NPCs' : name.replace(/^area\./, '').replaceAll('-', ' ').replace(/^./, letter => letter.toUpperCase());

// What belongs together in a game, read from the game itself. Areas and their places are the outliner folders area.<name>
// and area.<name>/<place>. The inventory is what the game defines, placed or not: enemies, items and weapons are the
// DA_<Name> data assets in an NPCs, Items or Weapons folder, things the C++ classes of placed actors and of the BP_<Name>
// Blueprints in a World folder. Items are grouped by their kind in data/world.json. A part of a group has the id
// <group>/<part>. A group has every catalog asset its packages lead to. The rest is split by whether anything of the game
// leads to it. files maps each package name to its file, read to what was read of it, matched each one in the catalog to its assets' ids; inPack tells
// whether a package is a pack's rather than the game's own.
export async function projectGroups(content, { files, read, ...external }, matched, kindOf, inPack) {
  const leaf = name => name.slice(name.lastIndexOf('/') + 1);
  // An animation retargeted inside the project keeps its original's name. Names several originals share say nothing.
  const originals = new Map();
  for (const [name, ids] of matched) {
    if (read.get(name).type === 'AnimSequence') originals.set(leaf(name), originals.has(leaf(name)) ? [] : ids);
  }
  const isWorld = name => read.get(name)?.type === 'World';
  // The packages the roots lead to, themselves included.
  const reach = (roots, skips = (type, used) => isWorld(used) || (read.get(used).type === 'SkeletalMesh' && previewsOnMesh.test(type))) => {
    const reached = new Set(roots.filter(name => read.has(name)));
    // A Set also visits what is added while going through it.
    for (const name of reached) {
      const { type, uses } = read.get(name);
      for (const used of uses) if (read.has(used) && !skips(type, used)) reached.add(used);
    }
    return reached;
  };
  const assetsOf = reached => new Set([...reached].flatMap(name =>
    matched.get(name) ?? (read.get(name).type === 'AnimSequence' ? originals.get(leaf(name)) : undefined) ?? []));
  const named = (folder, pattern) => {
    const matcher = new RegExp(`(?:^|[\\\\/])${folder}[\\\\/]${pattern}\\.uasset$`, 'i');
    return [...files].flatMap(([name, file]) => {
      const found = matcher.exec(file)?.[1];
      return found && !inPack(name) ? [{ name, found }] : [];
    });
  };
  const dataAssets = (folder, group) => named(folder, 'DA_([^\\\\/]+)')
    .map(({ name, found }) => ({ id: `${group}/${found.toLowerCase()}`, label: nameLabel(found), dataAsset: name, ids: assetsOf(reach([name])) }));
  const [enemies, items, weapons] = [dataAssets('NPCs', 'enemy'), dataAssets('Items', 'item'), dataAssets('Weapons', 'weapon')];
  const gameClass = await gameClasses(join(content, '..'));
  const blueprints = Map.groupBy(named('World', 'BP_([^\\\\/]+)').map(({ name }) => ({ name, type: gameClass(read.get(name).parent) }))
    .filter(({ type }) => type), ({ type }) => type);
  const { leadTo, itemKinds } = await readWorld(join(content, '..'));
  const placed = await placedPackages(external, new Map([...items, ...weapons].map(({ id, dataAsset }) => [id.replace('/', '.'), dataAsset])), blueprints.keys(), leadTo, gameClass);
  // Every placed actor also names the level it is in.
  const reachPlaced = roots => reach(roots.filter(name => !isWorld(name)));
  const reachedAreas = [...placed.areas].map(([id, roots]) => ({ id, label: areaLabel(id.split('/').at(-1)), reached: reachPlaced(roots) }));
  const areas = reachedAreas.map(({ id, label, reached }) => ({ id, label, ids: assetsOf(reached) }));
  // DA_LightSourceKit has the presets a LightSource can be set to.
  const kits = Map.groupBy(named('World', 'DA_([^\\\\/]+)Kit'), ({ found }) => found);
  const things = [...new Set([...placed.things.keys(), ...blueprints.keys()])].map(type => ({ id: `thing/${type.toLowerCase()}`, label: nameLabel(type),
    unplaced: !placed.things.has(type),
    ids: assetsOf(reachPlaced([...placed.things.get(type) ?? [], ...[...blueprints.get(type) ?? [], ...kits.get(type) ?? []].map(({ name }) => name)])) }));
  const defined = found => found.map(part => ({ ...part, unplaced: !reachedAreas.some(({ reached }) => reached.has(part.dataAsset)) }));
  const together = parts => new Set(parts.flatMap(({ ids }) => [...ids]));
  // An item without a kind is one of its own.
  const itemParts = [...Map.groupBy(defined(items), ({ id, label }) => itemKinds.get(id.replace('/', '.')) ?? label)]
    .map(([kind, alike]) => ({ id: `item/${kind.toLowerCase()}`, label: nameLabel(kind).replace(/^./, letter => letter.toUpperCase()),
      ids: together(alike), unplaced: alike.every(({ unplaced }) => unplaced) }));
  const inventory = (id, label, parts) => [{ id, label, ids: together(parts) }, ...parts.sort((a, b) => a.id.localeCompare(b.id))];
  const groups = [...areas.sort((a, b) => a.id.localeCompare(b.id)),
    ...inventory('enemy', 'Enemies', defined(enemies)), ...inventory('item', 'Items', itemParts),
    ...inventory('weapon', 'Weapons', defined(weapons)), ...inventory('thing', 'Things', things)];
  if (!groups.some(({ ids }) => ids.size)) return [];
  // What the game made itself counts as in use, a sound it only imported from the catalog doesn't. Every use counts here,
  // so an asset called not used is one nothing of the game names.
  const own = [...files.keys()].filter(name => !inPack(name) && !matched.has(name));
  const inUse = assetsOf(reach([...own, ...placed.anywhere, ...await namedPackages(join(content, '..'))], () => false));
  const grouped = together(groups);
  const rest = [...new Set([...matched.values()].flat())].filter(id => !grouped.has(id));
  const labels = new Map(groups.map(({ id, label }) => [id, label]));
  return [...groups,
    { id: 'rest.elsewhere', label: 'Used elsewhere', ids: new Set(rest.filter(id => inUse.has(id))) },
    { id: 'rest.unused', label: 'Not used', ids: new Set(rest.filter(id => !inUse.has(id))) }]
    .map(group => ({ ...group, name: group.id.includes('/') ? `${labels.get(group.id.split('/')[0])} / ${group.label}` : group.label,
      assets: [...group.ids].filter(id => !['texture', 'material'].includes(kindOf(id))).length }))
    .filter(({ assets }) => assets);
}
