import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { openCatalog, saveAssets, search } from '../src/catalog.js';
import { setPackPreference } from '../src/pack-management.js';
import { groupsOfAsset, projectAssets, scanProject } from '../src/project-assets.js';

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
  put('data/world.json', JSON.stringify({ loot: { 'loot.crate': { 'item.cell-key': 100 } },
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
    ['item', 'Items', 1], ['item/*key', 'Every key', 1], ['item/box', 'Box', 1, 'unplaced'], ['item/cellkey', 'Cell key', 1],
    ['item/ironkey', 'Iron key', 1, 'unplaced'], ['weapon', 'Weapons', 1], ['weapon/club', 'Club', 1],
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
