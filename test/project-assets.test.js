import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { openCatalog, saveAssets, search, setLabels, usedLabels } from '../src/catalog.js';
import { setPackPreference } from '../src/pack-management.js';
import { groupsOfAsset, projectAssets, projectLabels, scanProject, shownScan } from '../src/project-assets.js';
import { planRemoval, removeAssets, restoreRemoval } from '../src/project-removal.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'project-assets-'));
  const db = openCatalog(join(dir, 'catalog.sqlite'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const project = join(dir, 'Game', 'Game.uproject');
  const put = (file, text = '') => {
    mkdirSync(dirname(join(dir, 'Game', file)), { recursive: true });
    writeFileSync(join(dir, 'Game', file), text);
  };
  put('Game.uproject', '{}');
  const save = (pack, assets) => saveAssets(db, pack, assets.map(({ path, kind = 'static-mesh', source = {} }) => ({ path, kind,
    name: path.split(/[/.]/).at(-1), source: JSON.stringify(source), previews: '[]', previewKey: '', media: [] })));
  const names = async options => (await search(db, '', { limit: 50, offset: 0, ...options }, dir)).results.map(asset => asset.path).sort();
  return { dir, db, project, put, save, names };
}

test('browse.project-assets: finds pack assets, generated meshes and renamed sounds, and nothing else', async t => {
  const { dir, db, project, put, save, names } = fixture(t);
  const wav = join(dir, 'coin.wav');
  writeFileSync(wav, 'coin');
  save('ruins', [{ path: '/Game/Ruins/SM_Wall.SM_Wall' }, { path: '/Game/Ruins/SM_Arch.SM_Arch' }, { path: '/Game/Ruins/SM_Loose.SM_Loose' }]);
  save(join(dir, 'generated') + '/Dungeon Props', [{ path: 'iron-chest_1.glb' }, { path: 'iron-chest_2.glb' }]);
  save(join(dir, 'sounds'), [{ path: 'coin.wav', kind: 'sound', source: { file: wav, stamp: '1' } },
    { path: 'gone.wav', kind: 'sound', source: { file: join(dir, 'gone.wav'), stamp: '1' } }]);
  put('asset-browser.json', JSON.stringify({ packsFolder: '/Game/Packs' }));
  put('Content/Packs/Ruins/sm_wall.uasset');
  put('Content/Ruins/SM_Arch.uasset');
  put('Content/Packs/Ruins/SM_Arch.uasset');
  put('Content/Packs/Generated/Dungeon_Props/iron_chest_1/iron-chest_1.uasset');
  put('Content/Packs/Generated/Dungeon_Props/iron_chest_1/M_Chest.uasset');
  const md5 = createHash('md5').update('coin').digest('hex');
  put('Content/Audio/S_Pickup.uasset', `\0[{ "RelativeFilename" : "../coin.wav", "Timestamp" : "1", "FileMD5" : "${md5}", "DisplayLabelName" : "" }]`);
  put('Content/DA_Guard.uasset');
  put('Content/__ExternalActors__/Map/ABC.uasset');

  const { ids, uncataloged } = await scanProject(db, project);
  assert.equal(uncataloged, 1);
  const found = ['/Game/Ruins/SM_Arch.SM_Arch', '/Game/Ruins/SM_Wall.SM_Wall', 'coin.wav', 'iron-chest_1.glb'];
  assert.deepEqual(await names({ project: ids, onlyProject: true }), found);
  setPackPreference(db, { pack: 'ruins', key: 'hidden', value: true });
  assert.deepEqual(await names({ project: ids, onlyProject: true }), found);
  assert.deepEqual(await names({ project: ids, onlyProject: true, kind: 'sound' }), ['coin.wav']);
});

test('browse.in-project: marks what the project has as of its last scan', async t => {
  const { dir, db, project, put, save } = fixture(t);
  save('ruins', [{ path: '/Game/Ruins/SM_Arch.SM_Arch' }, { path: '/Game/Ruins/SM_Wall.SM_Wall' }]);
  const marks = async () => (await search(db, '', { limit: 50, offset: 0, project: await projectAssets(db, project) }, dir)).results.map(asset => asset.inProject);
  assert.deepEqual(await marks(), [false, false]);
  put('Content/Ruins/SM_Wall.uasset');
  await scanProject(db, project);
  assert.deepEqual(await marks(), [false, true]);
});

test('browse.label: keeps one label per project, found by search and suggested last used first', async t => {
  const { dir, db, save, names } = fixture(t);
  save('sounds', [{ path: 'a.wav', kind: 'sound' }, { path: 'b.wav', kind: 'sound' }, { path: 'c.wav', kind: 'sound' }]);
  const label = (project, path, text) => setLabels(db, project, [{ pack: 'sounds', path, label: text }], dir)[0];
  const labels = asset => Object.fromEntries(asset.labels.map(entry => [entry.project, entry.label]));
  const first = label('Game', 'a.wav', '  Key drop  sound ');
  assert.deepEqual(labels(first), { Game: 'Key drop sound' });
  assert.match(first.text, /^Label in Game: Key drop sound$/m);
  assert.deepEqual(labels(label('Sequel', 'a.wav', 'Coin')), { Game: 'Key drop sound', Sequel: 'Coin' });
  label('Game', 'b.wav', 'Punch');
  assert.deepEqual(await names({ labeled: true }), ['a.wav', 'b.wav']);
  assert.deepEqual((await search(db, 'coin', { fields: ['tags'], limit: 5, offset: 0 }, dir)).results.map(asset => asset.path), ['a.wav']);
  db.prepare("UPDATE asset_labels SET labeledAt = '2020' WHERE label != 'Coin'").run();
  assert.equal(label('Game', 'b.wav', 'Punch').labels[0].labeledAt, '2020', 'the same label again is not a new one');
  assert.deepEqual(usedLabels(db), ['Coin', 'Key drop sound', 'Punch']);
  assert.deepEqual(labels(label('Game', 'a.wav', '')), { Sequel: 'Coin' });
  assert.throws(() => label('Game', 'gone.wav', 'x'), /Unknown asset/);
});

test('browse.label-cli: lists what a project needs, with the file to import and where it already is', async t => {
  const { dir, db, project, put, save } = fixture(t);
  save('sounds', [{ path: 'drop.wav', kind: 'sound', source: { file: '/sounds/drop.wav' } }]);
  save('ruins', [{ path: '/Game/Ruins/SM_Wall.SM_Wall' }]);
  put('Content/Ruins/SM_Wall.uasset');
  const target = { name: 'Game', file: project };
  assert.deepEqual(await projectLabels(db, target), []);
  setLabels(db, 'Game', [{ pack: 'ruins', path: '/Game/Ruins/SM_Wall.SM_Wall', label: 'Boss arena' }], dir);
  setLabels(db, 'Other', [{ pack: 'sounds', path: 'drop.wav', label: 'Coin' }], dir);
  db.prepare("UPDATE asset_labels SET labeledAt = '2020-01-01T00:00:00.000Z'").run();
  setLabels(db, 'Game', [{ pack: 'sounds', path: 'drop.wav', label: 'Key drop' }], dir);

  const listed = await projectLabels(db, target);
  assert.deepEqual(listed.map(({ label, file, inProject }) => ({ label, file, inProject })),
    [{ label: 'Key drop', file: '/sounds/drop.wav', inProject: [] }, { label: 'Boss arena', file: null, inProject: ['/game/ruins/sm_wall'] }]);
  assert.deepEqual((await projectLabels(db, target, '2020-01-01T00:00:00.000Z')).map(({ label }) => label), ['Key drop']);
  assert.deepEqual(await projectLabels(db, target, listed[0].labeledAt), []);
  await assert.rejects(projectLabels(db, target, 'yesterday'), /Not a time/);
});

test('browse.project-refresh: shows the last scan until the project is read again, also after a restart', async t => {
  const { dir, db, project, put, save } = fixture(t);
  save('ruins', [{ path: '/Game/Ruins/SM_Arch.SM_Arch' }, { path: '/Game/Ruins/SM_Wall.SM_Wall' }]);
  put('Content/Ruins/SM_Wall.uasset', 'wall');
  assert.equal(await shownScan(db, project), undefined);
  const first = await scanProject(db, project);
  assert.equal((await scanProject(db, project)).revision, first.revision);

  put('Content/Ruins/SM_Arch.uasset');
  const script = `import { openCatalog } from ${JSON.stringify(new URL('../src/catalog.js', import.meta.url).href)};
    import { scanProject, shownScan } from ${JSON.stringify(new URL('../src/project-assets.js', import.meta.url).href)};
    const db = openCatalog(process.argv[1]);
    const shown = await shownScan(db, process.argv[2]);
    const read = await scanProject(db, process.argv[2]);
    console.log(JSON.stringify([shown, read].map(({ revision, ids }) => [revision, ids.size])));`;
  const [shown, read] = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script, join(dir, 'catalog.sqlite'), project], { encoding: 'utf8' }));
  assert.deepEqual(shown, [first.revision, 1]);
  assert.equal(read[1], 2);
  assert.notEqual(read[0], first.revision);
});

test('browse.project-assets: finds assets the catalog gained since the last scan', async t => {
  const { db, project, put, save } = fixture(t);
  put('Content/Ruins/SM_Arch.uasset');
  save('ruins', [{ path: '/Game/Ruins/SM_Wall.SM_Wall' }]);
  assert.equal((await scanProject(db, project)).ids.size, 0);
  save('more', [{ path: '/Game/Ruins/SM_Arch.SM_Arch' }]);
  assert.equal((await scanProject(db, project)).ids.size, 1);
});

// A package as Unreal 5.6 and later saves it, as far as it is read: a header with the names of the packages it uses and its class.
function unrealPackage(type, uses = [], { header = [], numbered = [], body = Buffer.alloc(0) } = {}) {
  const ints = (...values) => {
    const bytes = Buffer.alloc(4 * values.length);
    values.forEach((value, i) => bytes.writeInt32LE(value, 4 * i));
    return bytes;
  };
  const string = text => Buffer.concat([ints(text.length + 1), Buffer.from(`${text}\0`)]);
  const names = [...numbered.map(([name]) => name), ...uses, `/Script/Engine.${type}`];
  const table = Buffer.concat(names.flatMap(name => [string(name), ints(0)]));
  const rest = Buffer.concat([ints(...numbered.flatMap(([, number], index) => [index, number + 1])), ...header.map(string)]);
  const packageName = string('None');
  const namesAt = 52 + packageName.length + 12;
  const summary = Buffer.concat([ints(-0x61d57c3f, -9, 0, 0, 1018, 0, 0, 0, 0, 0, 0, namesAt + table.length + rest.length, 0),
    packageName, ints(0, names.length, namesAt)]);
  return Buffer.concat([summary, table, rest, body]);
}

test('browse.project-groups: areas, places, enemies, items, weapons and things have the catalog assets they lead to', async t => {
  const { db, project, put, save, names } = fixture(t);
  save('ruins', [{ path: '/Game/Ruins/SM_Crate.SM_Crate' }, { path: '/Game/Ruins/M_Wood.M_Wood', kind: 'material' },
    { path: '/Game/Ruins/SM_Unused.SM_Unused' }, { path: '/Game/Ruins/SM_Spare.SM_Spare' }, { path: '/Game/Ruins/SM_Named.SM_Named' },
    { path: '/Game/Ruins/SM_Lid.SM_Lid' }, { path: '/Game/Ruins/SM_Lamp.SM_Lamp' },
    { path: '/Game/Ruins/SM_Club_1.SM_Club_1' }, { path: '/Game/Ruins/SM_Club_2.SM_Club_2' }, { path: '/Game/Ruins/SK_Bat.SK_Bat', kind: 'skeletal-mesh' },
    { path: '/Game/Ruins/SK_Dummy.SK_Dummy', kind: 'skeletal-mesh' }, { path: '/Game/Ruins/A_Fly.A_Fly', kind: 'animation' }]);
  put('Content/Ruins/SM_Crate.uasset', unrealPackage('StaticMesh', ['/Game/Ruins/M_Wood']));
  put('Content/Ruins/M_Wood.uasset', unrealPackage('Material'));
  put('Content/Ruins/SM_Unused.uasset', unrealPackage('StaticMesh'));
  put('Content/Ruins/SM_Club_1.uasset', unrealPackage('StaticMesh'));
  put('Content/Ruins/SM_Club_2.uasset', unrealPackage('StaticMesh'));
  put('Content/Ruins/SK_Bat.uasset', unrealPackage('SkeletalMesh'));
  put('Content/Ruins/SK_Dummy.uasset', unrealPackage('SkeletalMesh'));
  put('Content/Ruins/A_Fly.uasset', unrealPackage('AnimSequence', ['/Game/Ruins/SK_Dummy']));
  put('Content/Bat/A_Fly.uasset', unrealPackage('AnimSequence', ['/Game/Ruins/SK_Dummy']));
  put('Content/NPCs/DA_Bat.uasset', unrealPackage('CreatureTuning', ['/Game/Ruins/SK_Bat', '/Game/Bat/A_Fly']));
  put('Content/Items/DA_CellKey.uasset', unrealPackage('ItemLook', ['/Game/Ruins/SM_Unused']));
  put('Content/Items/DA_IronKey.uasset', unrealPackage('ItemLook', ['/Game/Ruins/SM_Unused']));
  put('Content/Items/DA_Box.uasset', unrealPackage('ItemLook', ['/Game/Ruins/SM_Unused']));
  put('Content/World/BP_Chest.uasset', unrealPackage('Blueprint', ['/Game/Ruins/SM_Lid'], { header: ['NativeParentClass', "/Script/CoreUObject.Class'/Script/Game.Chest'"] }));
  put('Content/World/DA_LightSourceKit.uasset', unrealPackage('LightSourceKit', ['/Game/Ruins/SM_Lamp']));
  put('Content/Ruins/SM_Lid.uasset', unrealPackage('StaticMesh'));
  put('Content/Ruins/SM_Lamp.uasset', unrealPackage('StaticMesh'));
  put('data/world.json', JSON.stringify({ items: { 'item.cell-key': { kind: 'key' }, 'item.iron-key': { kind: 'key' } }, loot: { 'loot.crate': { 'item.cell-key': 100 } },
    npcs: { 'npc.bat': { weapon: 'weapon.club' } }, weapons: { 'weapon.club': { recoil: 1 } } }));
  put('Content/Player/Weapons/DA_Club.uasset', unrealPackage('WeaponLook', [], { numbered: [['/Game/Ruins/SM_Club', 1]] }));
  put('Content/Ruins/SM_Spare.uasset', unrealPackage('StaticMesh'));
  put('Content/Ruins/BP_Demo.uasset', unrealPackage('Blueprint', ['/Game/Ruins/SM_Spare']));
  put('Content/Ruins/SM_Named.uasset', unrealPackage('StaticMesh'));
  put('Source/Game/Game.Build.cs');
  put('Source/Game/Hands.cpp', 'TEXT("/Game/Ruins/SM_Named.SM_Named")');
  put('Content/Maps/World.umap', unrealPackage('World', ['/Game/Ruins/SM_Unused']));

  const folder = (id, label, parent) => put(`Content/__ExternalObjects__/${label}.uasset`, unrealPackage('ActorFolder', [], { header:
    [`ActorFolder_UID_${id.match(/.{8}/g).join('-')}`, 'FolderLabel', label, ...parent ? ['ParentFolderGuid', parent] : []] }));
  const [prison, cell, props] = ['0123456789ABCDEF0123456789ABCDEF', '1123456789ABCDEF0123456789ABCDEF', '2123456789ABCDEF0123456789ABCDEF'];
  folder(prison, 'area.prison');
  folder(cell, 'dark-cell', prison);
  folder(props, 'dressing', cell);
  const place = (name, id, uses, type = '/Script/Engine.StaticMeshActor', holds = []) => put(`Content/__ExternalActors__/${name}.uasset`,
    unrealPackage('Actor', ['/Game/Maps/World', ...uses], { header: ['ActorMetaDataClass', type, ...holds], body: Buffer.from(id, 'hex').swap32() }));
  place('crate', props, ['/Game/Ruins/SM_Crate'], '/Script/Game.LightSource', ['loot.crate']);
  place('wall', props, ['/Game/Ruins/SM_Crate']);
  place('bat', prison, ['/Game/NPCs/DA_Bat'], '/Script/Game.Creature', ['npc.bat']);

  const { groups } = await scanProject(db, project);
  assert.deepEqual(groups.map(({ id, label, assets, unplaced }) => [id, label, assets, ...unplaced ? ['unplaced'] : []]), [
    ['area.prison', 'Prison', 5], ['area.prison/dark-cell', 'Dark cell', 2], ['enemy', 'Enemies', 2], ['enemy/bat', 'Bat', 2],
    ['item', 'Items', 1], ['item/box', 'Box', 1, 'unplaced'], ['item/key', 'Key', 1],
    ['weapon', 'Weapons', 1], ['weapon/club', 'Club', 1],
    ['thing', 'Things', 3], ['thing/chest', 'Chest', 1, 'unplaced'], ['thing/lightsource', 'Light source', 2],
    ['rest.elsewhere', 'Used elsewhere', 2], ['rest.unused', 'Not used', 2]]);
  assert.deepEqual(groups.slice(0, 2).map(({ name }) => name), ['Prison', 'Prison / Dark cell']);
  const inGroup = async group => names({ project: await projectAssets(db, project, group), onlyProject: true });
  assert.deepEqual(await inGroup('area.prison/dark-cell'), ['/Game/Ruins/M_Wood.M_Wood', '/Game/Ruins/SM_Crate.SM_Crate', '/Game/Ruins/SM_Unused.SM_Unused']);
  assert.deepEqual(await inGroup('enemy/bat'), ['/Game/Ruins/A_Fly.A_Fly', '/Game/Ruins/SK_Bat.SK_Bat']);
  assert.deepEqual(await inGroup('weapon/club'), ['/Game/Ruins/SM_Club_1.SM_Club_1']);
  assert.deepEqual(await inGroup('rest.elsewhere'), ['/Game/Ruins/SK_Dummy.SK_Dummy', '/Game/Ruins/SM_Named.SM_Named']);
  assert.deepEqual(await inGroup('rest.unused'), ['/Game/Ruins/SM_Club_2.SM_Club_2', '/Game/Ruins/SM_Spare.SM_Spare']);
  assert.deepEqual(await groupsOfAsset(db, project, 'ruins', '/Game/Ruins/SM_Crate.SM_Crate'), ['area.prison', 'area.prison/dark-cell', 'thing', 'thing/lightsource']);
  await assert.rejects(projectAssets(db, project, 'area.gone'), /Unknown project group/);
});

test('browse.remove: takes what nothing else uses, refuses what is used, and undoes it', async t => {
  const { dir, db, project, put, save } = fixture(t);
  save('ruins', ['SM_Crate', 'SM_Key', 'SM_Door', 'SM_Lamp', 'A_Wave'].map(name => ({ path: `/Game/Ruins/${name}.${name}`, kind: name === 'A_Wave' ? 'animation' : 'static-mesh' })));
  put('Content/Ruins/SM_Crate.uasset', unrealPackage('StaticMesh', ['/Game/Ruins/Wood/M_Crate', '/Game/Ruins/M_Shared', '/Game/Own/M_Mine']));
  put('Content/Ruins/Wood/M_Crate.uasset', unrealPackage('Material', ['/Game/Ruins/T_Crate']));
  put('Content/Ruins/T_Crate.uasset', unrealPackage('Texture2D'));
  put('Content/Ruins/M_Shared.uasset', unrealPackage('Material'));
  put('Content/Own/M_Mine.uasset', unrealPackage('Material'));
  put('Content/Ruins/SM_Key.uasset', unrealPackage('StaticMesh', ['/Game/Ruins/M_Shared']));
  put('Content/Own/DA_Key.uasset', unrealPackage('ItemLook', [], { body: Buffer.from('/Game/Ruins/SM_Key.SM_Key') }));
  put('Content/Ruins/SM_Door.uasset', unrealPackage('StaticMesh'));
  put('Content/Ruins/BP_Demo.uasset', unrealPackage('Blueprint', ['/Game/Ruins/SM_Door']));
  put('Content/Ruins/SM_Lamp.uasset', unrealPackage('StaticMesh'));
  put('Content/__ExternalActors__/Map/A.uasset', unrealPackage('Actor', ['/Game/Ruins/SM_Lamp'], { header: ['ActorLabel', 'lamp_01'] }));
  // Two animations preview on one mesh.
  put('Content/Ruins/A_Wave.uasset', unrealPackage('AnimSequence', ['/Game/Ruins/SK_Dummy']));
  put('Content/Ruins/A_Bow.uasset', unrealPackage('AnimSequence', ['/Game/Ruins/SK_Dummy']));
  put('Content/Ruins/SK_Dummy.uasset', unrealPackage('SkeletalMesh'));
  const plan = (name, withUsers) => planRemoval(db, project, [asset(name)], withUsers);
  const asset = name => ({ pack: 'ruins', path: `/Game/Ruins/${name}.${name}` });
  const crate = ['Ruins/SM_Crate.uasset', 'Ruins/T_Crate.uasset', 'Ruins/Wood/M_Crate.uasset'];

  assert.deepEqual((await plan('SM_Crate')).files, crate);
  // A chosen texture isn't held by a material that leaves with a chosen mesh.
  save('wood', [{ path: '/Game/Ruins/T_Crate.T_Crate', kind: 'texture' }]);
  const texture = { pack: 'wood', path: '/Game/Ruins/T_Crate.T_Crate' };
  const both = await planRemoval(db, project, [asset('SM_Crate'), texture]);
  assert.deepEqual([both.files, both.stays], [crate, []]);
  assert.deepEqual((await plan('A_Wave')).files, ['Ruins/A_Wave.uasset']);
  assert.deepEqual((await plan('SM_Lamp')).stays, [{ name: 'SM_Lamp', usedBy: ['lamp_01 (placed in a level)'] }]);
  const key = await plan('SM_Key', true);
  assert.deepEqual([key.files, key.stays, key.packsHold], [[], [{ name: 'SM_Key', usedBy: ['Own/DA_Key'] }], false]);
  await assert.rejects(removeAssets(db, project, { assets: [asset('SM_Key')], files: key.files }), /Still used by Own\/DA_Key/);
  const door = await plan('SM_Door');
  assert.deepEqual([door.files, door.stays, door.packsHold], [[], [{ name: 'SM_Door', usedBy: ['Ruins/BP_Demo'] }], true]);
  assert.deepEqual((await plan('SM_Door', true)).files, ['Ruins/BP_Demo.uasset', 'Ruins/SM_Door.uasset']);
  // Used ones stay without holding up the rest, and so does the demo that would have gone along with one.
  put('Content/Ruins/BP_KeyDemo.uasset', unrealPackage('Blueprint', ['/Game/Ruins/SM_Key']));
  const several = await planRemoval(db, project, ['SM_Crate', 'SM_Key', 'SM_Door'].map(asset), true);
  assert.deepEqual([several.files, several.stays.map(({ name }) => name)], [['Ruins/BP_Demo.uasset', 'Ruins/SM_Crate.uasset', 'Ruins/SM_Door.uasset', 'Ruins/T_Crate.uasset', 'Ruins/Wood/M_Crate.uasset'], ['SM_Key']]);

  const content = join(dir, 'Game', 'Content');
  await assert.rejects(removeAssets(db, project, { assets: [asset('SM_Crate')], files: crate.slice(1) }), /changed since/);
  const { id } = await removeAssets(db, project, { assets: [asset('SM_Crate')], files: crate });
  assert.deepEqual([...crate, 'Ruins/Wood', 'Ruins/M_Shared.uasset', 'Own/M_Mine.uasset'].map(file => existsSync(join(content, file))), [false, false, false, false, true, true]);
  put('Content/Ruins/SM_Crate.uasset');
  await assert.rejects(restoreRemoval(project, id), /in the project again/);
  rmSync(join(content, 'Ruins/SM_Crate.uasset'));
  await restoreRemoval(project, id);
  assert.deepEqual(crate.map(file => existsSync(join(content, file))), [true, true, true]);
  assert.equal(existsSync(join(dir, 'Game', 'Saved', 'AssetBrowserRemoved', id)), false);
  await assert.rejects(restoreRemoval(project, '../..'), /no longer kept/);
});
