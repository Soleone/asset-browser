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
