import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { store } from '../src/catalog.js';
import { planFetch } from '../src/fetch.js';
import { scanFolders } from '../src/folders.js';
import { fixture, run, startJobs } from './mesh-fixture.js';
import sharp from 'sharp';

test('mesh.master: switch one delivery, restore after failure, reuse after restart and purge privately', async t => {
  const { db, meshes, pack, packs, previews } = fixture(t);
  const input = { kind: 'prop', prompt: 'Chest', size: 0.7, triangles: 5000, pack: pack.title };
  const [original] = (await run(meshes, input)).results;
  const glb = readFileSync(original.file);
  const receipt = readFileSync(`${original.file}.json`);
  const target = { pack: pack.title, path: original.path };
  const request = { ...target, action: 'export', route: 'direct', triangles: 75000 };
  assert.ok((await run(meshes, { ...target, action: 'inspect' })).results[0].bytes > 0);
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON assets BEGIN SELECT RAISE(ABORT, 'catalog failure'); END");
  assert.match((await run(meshes, request)).error, /catalog failure/);
  assert.equal(readFileSync(original.fbx, 'utf8'), 'fbx');
  assert.deepEqual(readFileSync(`${original.file}.json`), receipt);
  db.exec('DROP TRIGGER fail');
  const fresh = startJobs(t, db, previews, packs);
  const retry = await run(fresh, request);
  assert.equal(retry.state, 'done', retry.error);
  assert.equal(retry.results[0].reused, true);
  assert.equal(readFileSync(original.fbx, 'utf8'), 'export 75000 direct');
  assert.deepEqual(readFileSync(original.file), glb);
  assert.equal(db.prepare('SELECT count(*) AS n FROM assets').get().n, 1);
  assert.equal((await run(fresh, { ...request, route: 'grid', triangles: 5000 })).results[0].reused, true);
  assert.equal(readFileSync(original.fbx, 'utf8'), 'fbx');
  assert.match((await run(fresh, { ...request, triangles: 75001 })).error, /5000 to 75000/);
  writeFileSync(join(packs.masterRoot, original.master.id, 'inputs'), 'corrupt');
  assert.match((await run(fresh, request)).error, /checksum/);
  assert.equal((await run(fresh, { ...target, action: 'purge' })).results[0].available, false);
  assert.match((await run(fresh, request)).error, /still be fetched/);
  assert.equal(readFileSync(original.fbx, 'utf8'), 'fbx');
  assert.deepEqual(readdirSync(packs.masterRoot), []);
});

test('mesh.master: recover an interrupted swap and refuse to overwrite an external edit', async t => {
  const { db, meshes, pack, packs, previews } = fixture(t);
  const [asset] = (await run(meshes, { kind: 'character', prompt: 'Goblin', pack: pack.title })).results;
  const inspect = { pack: pack.title, path: asset.path, action: 'inspect' };
  const original = readFileSync(`${asset.file}.json`);
  const pending = join(packs.masterRoot, asset.master.id, 'pending');
  mkdirSync(pending);
  writeFileSync(join(pending, 'receipt'), original);
  writeFileSync(join(pending, 'old'), readFileSync(asset.fbx));
  const before = JSON.parse(original).delivery.sha256;
  const detailed = await run(meshes, { ...inspect, action: 'export', triangles: 60000 });
  assert.equal(detailed.state, 'done', detailed.error);
  // Simulate interruption after installing a new pair but before committing the catalog.
  mkdirSync(pending);
  writeFileSync(join(pending, 'receipt'), original);
  writeFileSync(join(pending, 'old'), 'fbx');
  writeFileSync(join(pending, 'ready'), JSON.stringify({ before, after: detailed.results[0].delivery.sha256 }));
  const restarted = startJobs(t, db, previews, packs);
  assert.equal((await run(restarted, inspect)).results[0].delivery.sha256, before);
  assert.deepEqual(readFileSync(`${asset.file}.json`), original);
  assert.equal(readFileSync(asset.fbx, 'utf8'), 'fbx');
  writeFileSync(asset.fbx, 'hand-edited');
  assert.match((await run(restarted, { ...inspect, action: 'export', triangles: 60000 })).error, /changed/);
  assert.equal(readFileSync(asset.fbx, 'utf8'), 'hand-edited');
});

test('mesh.build: a description becomes a mesh in the pack, with its picture, FBX and reference', async t => {
  const { db, previews, meshes, pack, packs } = fixture(t);
  const job = await run(meshes, { kind: 'prop', prompt: 'An iron-bound chest', pack: pack.title, size: 0.6, triangles: 5000 });
  assert.equal(job.state, 'done', job.error);
  const [result] = job.results;
  assert.equal(result.kind, 'static-mesh');
  assert.deepEqual(JSON.parse(db.prepare('SELECT source FROM assets WHERE path = ?').get(result.path).source).sizeCm, [100, 0, 100]);
  const { directory } = packs.target(pack.pack);
  assert.deepEqual(readdirSync(directory).sort(), ['an-iron-bound-chest_1-preview.png', 'an-iron-bound-chest_1-reference.png',
    'an-iron-bound-chest_1.fbx', 'an-iron-bound-chest_1.glb', 'an-iron-bound-chest_1.glb.json']);
  const meta = JSON.parse(readFileSync(join(directory, 'an-iron-bound-chest_1.glb.json'), 'utf8'));
  assert.deepEqual([meta.kind, meta.size, meta.openEdges], ['prop', 0.6, 3]);
  assert.equal(meta.imageOrigin, 'local');
  assert.equal(meta.imageSeed, 0);
  assert.equal(meta.delivery.triangles, 1);
  assert.deepEqual(result.warnings, ['Test warning']);
  // A rescan after Unreal import must not split the embedded FBX maps into more assets.
  const extracted = result.fbx.replace(/\.fbx$/, '.fbm');
  mkdirSync(extracted);
  writeFileSync(join(extracted, 'T_reference-s42_5000_BaseColor.png'), readFileSync(result.file.replace('.glb', '-reference.png')));
  await scanFolders(db, previews, { log: () => {}, signal: new AbortController().signal });
  const rows = db.prepare('SELECT path, kind, source, previews, media FROM assets WHERE pack = ?').all(pack.pack);
  assert.deepEqual(rows.map(row => [row.path, row.kind]), [['an-iron-bound-chest_1.glb', 'static-mesh']]);
  assert.equal(JSON.parse(rows[0].previews).length, 1);
  assert.equal(JSON.parse(rows[0].media)[0].role, 'model');
  assert.equal(JSON.parse(rows[0].source).generated.prompt, 'An iron-bound chest');
});

test('browse.mesh-picture: a mesh shows only its front, filling the picture, also when it was cataloged with four views', async t => {
  const { db, previews, meshes, pack, packs } = fixture(t);
  const [{ path }] = (await run(meshes, { kind: 'prop', prompt: 'Old chest', pack: pack.title, size: 1 })).results;
  const box = (left, top, background) => ({ left, top, input: { create: { width: 100, height: 100, channels: 3, background } } });
  const sheet = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#a0a0a0' } })
    .composite([box(200, 200, '#ff0000'), box(700, 200, '#ff0000'), box(200, 700, '#ff0000'), box(700, 700, '#0000ff')]).png().toBuffer();
  writeFileSync(join(packs.target(pack.pack).directory, path.replace('.glb', '-preview.png')), sheet);
  const old = store(previews, sheet, '.png');
  db.prepare("UPDATE assets SET previews = ?, previewKey = ?, caption = 'A chest' WHERE path = ?").run(JSON.stringify([old]), old, path);
  const scan = () => scanFolders(db, previews, { log: () => {}, signal: new AbortController().signal });
  await scan();
  const row = () => db.prepare('SELECT previews, caption FROM assets WHERE path = ?').get(path);
  const shown = row();
  assert.equal(shown.caption, 'A chest');
  const { data, info } = await sharp(join(previews, JSON.parse(shown.previews)[0])).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [512, 512]);
  for (const [x, y] of [[40, 40], [256, 256], [470, 470]]) {
    const [red, , blue] = data.subarray((y * 512 + x) * 3);
    assert.ok(blue > 200 && red < 60, `the front fills ${x},${y}`);
  }
  await scan();
  assert.deepEqual(row(), shown);
});

test('mesh.publish: a broken GLB fails indexing without leaving a partial pack', async t => {
  const { meshes, pack, packs, db } = fixture(t);
  process.env.FAKE_INVALID_GLB = '1';
  t.after(() => { delete process.env.FAKE_INVALID_GLB; });
  const job = await run(meshes, { kind: 'character', prompt: 'Goblin', pack: pack.title });
  assert.equal(job.state, 'failed');
  assert.deepEqual(readdirSync(packs.target(pack.pack).directory), []);
  assert.deepEqual(readdirSync(packs.masterRoot), []);
  assert.equal(db.prepare('SELECT count(*) AS n FROM assets').get().n, 0);
});

test('mesh.character: without an image it draws one, builds and rigs into a skeletal mesh', async t => {
  const { meshes, pack } = fixture(t);
  const job = await run(meshes, { kind: 'character', prompt: 'A goblin warrior', pack: pack.title });
  assert.equal(job.state, 'done', job.error);
  assert.equal(job.results[0].kind, 'skeletal-mesh');
  const meta = JSON.parse(readFileSync(job.results[0].file + '.json', 'utf8'));
  assert.equal(meta.referenceDetail, false);
  assert.equal(meta.pose.stretched_edges, 16);
  assert.deepEqual(meta.rig, { spanRatio: 1.01, limbOffsetCm: { lowerarm_l: 0.8 } });
});

test('mesh.fetch: generated meshes plan an import into a fresh folder; characters need the project skeleton', async t => {
  const { db, directory, meshes, pack } = fixture(t);
  const project = join(directory, 'Game', 'Game.uproject');
  mkdirSync(join(directory, 'Game'));
  writeFileSync(project, JSON.stringify({ EngineAssociation: '5.9' }));
  writeFileSync(join(directory, 'Game', 'supplydrop.json'), JSON.stringify({ packsFolder: '/Game/Packs' }));
  const prop = (await run(meshes, { kind: 'prop', prompt: 'An iron-bound chest', pack: pack.title, size: 0.6 })).results[0];
  const character = (await run(meshes, { kind: 'character', prompt: 'A goblin warrior', pack: pack.title })).results[0];
  const plan = planFetch(db, [{ pack: prop.pack, path: prop.path }], project);
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(plan.packs, []);
  assert.equal(plan.generated[0].to, '/Game/Packs/Generated/Dungeon_Props/an_iron_bound_chest_1');
  assert.equal(plan.generated[0].fbx, prop.fbx);
  assert.equal(plan.generated[0].masterId, prop.master.id);
  assert.equal(plan.generated[0].nanite, 'inherit');
  assert.match(plan.generated[0].sha256, /^[a-f0-9]{64}$/);
  assert.equal(planFetch(db, [prop], project, 'off').generated[0].nanite, 'off');
  assert.equal(planFetch(db, [prop, character], project, 'on').generated[1].nanite, undefined);
  assert.throws(() => planFetch(db, [character], project, 'on'), /generated static mesh/);
  assert.match(planFetch(db, [{ pack: character.pack, path: character.path }], project).blockers[0], /characterSkeleton/);
  writeFileSync(join(directory, 'Game', 'supplydrop.json'), JSON.stringify({ characterSkeleton: '/Game/Mannequin/SK_Mannequin' }));
  mkdirSync(join(directory, 'Game', 'Content', 'Generated', 'Dungeon_Props', 'an_iron_bound_chest_1'), { recursive: true });
  const again = planFetch(db, [{ pack: prop.pack, path: prop.path }, { pack: character.pack, path: character.path }], project);
  assert.equal(again.generated[1].skeleton, '/Game/Mannequin/SK_Mannequin');
  assert.match(again.blockers.join(), /already imported/);
});

const loaded = meshes => meshes.drafts().loaded.model?.id;

test('mesh.model: the service stays loaded between jobs, unloads on request and survives a stopped job', async t => {
  const { meshes, pack } = fixture(t);
  const input = { kind: 'character', prompt: 'Goblin', pack: pack.title };
  const start = async prompt => {
    const { id } = await meshes.draft({ action: 'new', imageModel: 'flux2', auto: true, ...input, prompt });
    return meshes.list().jobs.find(job => job.draft === id);
  };
  assert.equal(loaded(meshes), undefined);
  await meshes.changeLoaded({ load: 'trellis2' });
  assert.equal(loaded(meshes), 'trellis2');
  assert.equal((await run(meshes, input)).state, 'done');
  assert.equal(loaded(meshes), 'trellis2');
  await meshes.unload();
  assert.equal(loaded(meshes), undefined);
  const stopped = await start('wait');
  const next = await start('Goblin');
  while (stopped.progress !== 'Waiting') await new Promise(done => setTimeout(done, 5));
  await assert.rejects(() => meshes.unload(), /Stop mesh generation/);
  meshes.stop(stopped.id);
  await meshes.wait();
  assert.equal(stopped.state, 'stopped');
  assert.equal(next.state, 'done', next.error);
});

test('mesh.publish: an existing file is never overwritten', async t => {
  const { meshes, pack, packs } = fixture(t);
  const { directory } = packs.target(pack.pack);
  writeFileSync(join(directory, 'goblin_1.glb'), 'prior');
  const job = await run(meshes, { kind: 'character', prompt: 'Goblin', pack: pack.title });
  assert.equal(job.results[0].path, 'goblin_2.glb');
  assert.equal(readFileSync(join(directory, 'goblin_1.glb'), 'utf8'), 'prior');
  assert.deepEqual(readdirSync(directory).filter(name => name.startsWith('goblin_1')), ['goblin_1.glb']);
});

test('mesh.request: rejects impossible sizes and unknown kinds; reports pipeline failures', async t => {
  const { meshes, pack } = fixture(t);
  await assert.rejects(run(meshes, { kind: 'prop', prompt: 'A stool', pack: pack.title, size: 0 }), /up to 100 meters/);
  await assert.rejects(run(meshes, { kind: 'vehicle', prompt: 'A cart' }), /kind/);
  await assert.rejects(run(meshes, { kind: 'prop', prompt: 'An urn', quality: 'ultra' }), /draft or standard/);
  await assert.rejects(run(meshes, { kind: 'prop', prompt: 'An urn', triangles: 100 }), /5000 to 75000/);
  const job = await run(meshes, { kind: 'prop', prompt: 'fail' });
  assert.equal(job.state, 'failed');
  assert.match(job.error, /Fake model failure/);
});
