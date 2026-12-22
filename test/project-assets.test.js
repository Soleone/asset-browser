import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { openCatalog, saveAssets, search } from '../src/catalog.js';
import { setPackPreference } from '../src/pack-management.js';
import { projectAssets, scanProject } from '../src/project-assets.js';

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
function unrealPackage(type, uses = [], { header = [], body = Buffer.alloc(0) } = {}) {
  const string = text => {
    const bytes = Buffer.from(`${text}\0`);
    const length = Buffer.alloc(4);
    length.writeInt32LE(bytes.length);
    return Buffer.concat([length, bytes]);
  };
  const strings = Buffer.concat([...uses, `/Script/Engine.${type}`, ...header].map(string));
  const summary = Buffer.alloc(48);
  summary.writeUInt32LE(0x9e2a83c1, 0);
  summary.writeInt32LE(-9, 4);
  summary.writeInt32LE(1018, 16);
  summary.writeInt32LE(summary.length + strings.length, 44);
  return Buffer.concat([summary, strings, body]);
}

test('browse.project-groups: areas, places and enemies have the catalog assets they lead to', async t => {
  const { db, project, put, save, names } = fixture(t);
  save('ruins', [{ path: '/Game/Ruins/SM_Crate.SM_Crate' }, { path: '/Game/Ruins/M_Wood.M_Wood', kind: 'material' },
    { path: '/Game/Ruins/SM_Unused.SM_Unused' }, { path: '/Game/Ruins/SK_Bat.SK_Bat', kind: 'skeletal-mesh' },
    { path: '/Game/Ruins/SK_Dummy.SK_Dummy', kind: 'skeletal-mesh' }, { path: '/Game/Ruins/A_Fly.A_Fly', kind: 'animation' }]);
  put('Content/Ruins/SM_Crate.uasset', unrealPackage('StaticMesh', ['/Game/Ruins/M_Wood']));
  put('Content/Ruins/M_Wood.uasset', unrealPackage('Material'));
  put('Content/Ruins/SM_Unused.uasset', unrealPackage('StaticMesh'));
  put('Content/Ruins/SK_Bat.uasset', unrealPackage('SkeletalMesh'));
  put('Content/Ruins/SK_Dummy.uasset', unrealPackage('SkeletalMesh'));
  put('Content/Ruins/A_Fly.uasset', unrealPackage('AnimSequence', ['/Game/Ruins/SK_Dummy']));
  put('Content/Bat/A_Fly.uasset', unrealPackage('AnimSequence', ['/Game/Ruins/SK_Dummy']));
  put('Content/NPCs/DA_Bat.uasset', unrealPackage('CreatureTuning', ['/Game/Ruins/SK_Bat', '/Game/Bat/A_Fly']));
  put('Content/Maps/World.umap', unrealPackage('World', ['/Game/Ruins/SM_Unused']));

  const folder = (id, label, parent) => put(`Content/__ExternalObjects__/${label}.uasset`, unrealPackage('ActorFolder', [], { header:
    [`ActorFolder_UID_${id.match(/.{8}/g).join('-')}`, 'FolderLabel', label, ...parent ? ['ParentFolderGuid', parent] : []] }));
  const [prison, cell, props] = ['0123456789ABCDEF0123456789ABCDEF', '1123456789ABCDEF0123456789ABCDEF', '2123456789ABCDEF0123456789ABCDEF'];
  folder(prison, 'area.prison');
  folder(cell, 'dark-cell', prison);
  folder(props, 'dressing', cell);
  const place = (name, id, uses) => put(`Content/__ExternalActors__/${name}.uasset`,
    unrealPackage('Actor', ['/Game/Maps/World', ...uses], { body: Buffer.from(id, 'hex').swap32() }));
  place('crate', props, ['/Game/Ruins/SM_Crate']);
  place('bat', prison, ['/Game/NPCs/DA_Bat']);

  const { groups } = await scanProject(db, project);
  assert.deepEqual(groups.map(({ id, label, assets }) => [id, label, assets]), [
    ['area.prison', 'Prison', 3], ['area.prison/dark-cell', 'Prison / Dark cell', 1], ['enemy.bat', 'Bat', 2]]);
  const inGroup = async group => names({ project: await projectAssets(db, project, group), onlyProject: true });
  assert.deepEqual(await inGroup('area.prison/dark-cell'), ['/Game/Ruins/M_Wood.M_Wood', '/Game/Ruins/SM_Crate.SM_Crate']);
  assert.deepEqual(await inGroup('enemy.bat'), ['/Game/Ruins/A_Fly.A_Fly', '/Game/Ruins/SK_Bat.SK_Bat']);
  await assert.rejects(projectAssets(db, project, 'area.gone'), /Unknown project group/);
});
