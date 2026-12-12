import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openCatalog } from '../src/catalog.js';
import { customPacks } from '../src/custom-packs.js';
import { planFetch } from '../src/fetch.js';
import { scanFolders } from '../src/folders.js';
import { meshJobs } from '../src/mesh-generate.js';

process.env.ASSET_BROWSER_MESH_WORKER = fileURLToPath(new URL('./fake-mesh-worker.mjs', import.meta.url));

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'asset-browser-mesh-'));
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const packs = customPacks(db, file);
  const pack = packs.create('Dungeon Props');
  return { db, directory, previews: `${file}.previews`, packs, pack, meshes: meshJobs(db, `${file}.previews`, packs, {}) };
}

const run = async (meshes, input) => {
  const job = meshes.enqueue(input);
  await meshes.wait();
  return job;
};

test('mesh.images: a prompt without a pack gives image takes to pick from', async t => {
  const { meshes } = fixture(t);
  const job = await run(meshes, { kind: 'prop', prompt: 'An iron-bound chest', takes: 3 });
  assert.equal(job.state, 'done', job.error);
  assert.equal(job.results.length, 3);
  for (const { image } of job.results) assert.ok(existsSync(image));
  assert.equal(meshes.image(job.id, 1), job.results[1].image);
});

test('mesh.build: a picked image becomes a mesh in the pack, with its picture, FBX and reference', async t => {
  const { db, previews, meshes, pack, packs } = fixture(t);
  const [{ image }] = (await run(meshes, { kind: 'prop', prompt: 'An iron-bound chest', takes: 1 })).results;
  const job = await run(meshes, { kind: 'prop', prompt: 'An iron-bound chest', pack: pack.title, image, height: 0.6 });
  assert.equal(job.state, 'done', job.error);
  const [result] = job.results;
  assert.equal(result.kind, 'static-mesh');
  const { directory } = packs.target(pack.pack);
  assert.deepEqual(readdirSync(directory).sort(), ['an-iron-bound-chest_1-preview.png', 'an-iron-bound-chest_1-reference.png',
    'an-iron-bound-chest_1.fbx', 'an-iron-bound-chest_1.glb', 'an-iron-bound-chest_1.glb.json']);
  const meta = JSON.parse(readFileSync(join(directory, 'an-iron-bound-chest_1.glb.json'), 'utf8'));
  assert.deepEqual([meta.kind, meta.height, meta.pick], ['prop', 0.6, 'fake-s42']);
  assert.equal(meta.imageOrigin, 'local');
  assert.equal(meta.imageSeed, 0);
  assert.equal(meta.delivery.triangles, 1);
  assert.deepEqual(result.warnings, ['Test warning']);
  // A rescan after Unreal import must not split the embedded FBX maps into more assets.
  const extracted = result.fbx.replace(/\.fbx$/, '.fbm');
  mkdirSync(extracted);
  writeFileSync(join(extracted, 'T_reference-s42_5000_BaseColor.png'), readFileSync(image));
  await scanFolders(db, previews, { log: () => {}, signal: new AbortController().signal });
  const rows = db.prepare('SELECT path, kind, source, previews, media FROM assets WHERE pack = ?').all(pack.pack);
  assert.deepEqual(rows.map(row => [row.path, row.kind]), [['an-iron-bound-chest_1.glb', 'static-mesh']]);
  assert.equal(JSON.parse(rows[0].previews).length, 1);
  assert.equal(JSON.parse(rows[0].media)[0].role, 'model');
  assert.equal(JSON.parse(rows[0].source).generated.prompt, 'An iron-bound chest');
});

test('generate.reference: queued images keep their bytes, not a path or an inferred provider', async t => {
  const { meshes, pack, directory } = fixture(t);
  const input = { kind: 'prop', prompt: 'Old chest', pack: pack.title, height: 1 };
  const [{ image }] = (await run(meshes, { kind: 'prop', prompt: 'Chest', takes: 1 })).results;
  const bytes = readFileSync(image);
  const path = join(directory, 'openai.png');
  writeFileSync(path, bytes);
  const first = meshes.enqueue({ ...input, image: path });
  writeFileSync(path, 'replaced');
  const imageData = bytes.toString('base64');
  const second = meshes.enqueue({ ...input, imageData, imageOrigin: 'openai' });
  assert.ok(!JSON.stringify(meshes.list()).includes(imageData));
  await meshes.wait();
  for (const job of [first, second]) {
    assert.equal(job.state, 'done', job.error);
    const [{ file }] = job.results;
    assert.deepEqual(readFileSync(file.replace(/\.glb$/, '-reference.png')), bytes);
    const meta = JSON.parse(readFileSync(file + '.json'));
    assert.equal(meta.imageOrigin, job === first ? 'supplied' : 'openai');
    assert.equal(meta.imageModel, null);
    assert.equal(meta.imageSeed, undefined);
  }
});

test('mesh.failure: invalid or stopped uploads leave the pack alone and the queue usable', async t => {
  const { meshes, pack, packs } = fixture(t);
  const input = { kind: 'character', prompt: 'Goblin', pack: pack.title };
  assert.throws(() => meshes.enqueue({ ...input, imageData: 'a'.repeat(23_000_000) }), /16 MiB/);
  assert.throws(() => meshes.enqueue({ ...input, imageOrigin: 'openai' }), /need an image/);
  const broken = meshes.enqueue({ ...input, imageData: 'iVBORw0KGgo=' });
  const stopped = meshes.enqueue(input);
  meshes.stop(stopped.id);
  await meshes.wait();
  assert.match(broken.error, /readable PNG/);
  assert.equal(stopped.state, 'stopped');
  const { directory } = packs.target(pack.pack);
  assert.deepEqual(readdirSync(directory), []);
  writeFileSync(join(directory, 'goblin_1.glb'), 'prior');
  const next = await run(meshes, input);
  assert.equal(next.results[0].path, 'goblin_2.glb');
  assert.equal(readFileSync(join(directory, 'goblin_1.glb'), 'utf8'), 'prior');
  assert.deepEqual(readdirSync(directory).filter(name => name.startsWith('goblin_1')), ['goblin_1.glb']);
});

test('mesh.publish: a broken GLB fails indexing without leaving a partial pack', async t => {
  const { meshes, pack, packs, db } = fixture(t);
  process.env.FAKE_INVALID_GLB = '1';
  t.after(() => { delete process.env.FAKE_INVALID_GLB; });
  const job = await run(meshes, { kind: 'character', prompt: 'Goblin', pack: pack.title });
  assert.equal(job.state, 'failed');
  assert.deepEqual(readdirSync(packs.target(pack.pack).directory), []);
  assert.equal(db.prepare('SELECT count(*) AS n FROM assets').get().n, 0);
});

test('mesh.character: without an image it draws one, builds and rigs into a skeletal mesh', async t => {
  const { meshes, pack } = fixture(t);
  const job = await run(meshes, { kind: 'character', prompt: 'A goblin warrior', pack: pack.title });
  assert.equal(job.state, 'done', job.error);
  assert.equal(job.results[0].kind, 'skeletal-mesh');
  const meta = JSON.parse(readFileSync(job.results[0].file + '.json', 'utf8'));
  assert.equal(meta.referenceDetail, false);
  assert.equal(meta.candidates[meta.pick].stretched_edges, 16);
  assert.deepEqual(meta.rig, { spanRatio: 1.01, limbOffsetCm: { lowerarm_l: 0.8 } });
});

test('mesh.request: rejects props without a height, unknown kinds and missing images; reports pipeline failures', async t => {
  const { meshes, pack } = fixture(t);
  assert.throws(() => meshes.enqueue({ kind: 'prop', prompt: 'A stool', pack: pack.title }), /height/);
  assert.throws(() => meshes.enqueue({ kind: 'vehicle', prompt: 'A cart' }), /kind/);
  assert.throws(() => meshes.enqueue({ kind: 'prop', prompt: 'A stool', pack: pack.title, height: 1, image: '/nope.png' }), /No image/);
  const job = await run(meshes, { kind: 'prop', prompt: 'fail' });
  assert.equal(job.state, 'failed');
  assert.match(job.error, /Fake model failure/);
});

test('mesh.fetch: generated meshes plan an import into a fresh folder; characters need the project skeleton', async t => {
  const { db, directory, meshes, pack } = fixture(t);
  const project = join(directory, 'Game', 'Game.uproject');
  mkdirSync(join(directory, 'Game'));
  writeFileSync(project, JSON.stringify({ EngineAssociation: '5.9' }));
  writeFileSync(join(directory, 'Game', 'asset-browser.json'), JSON.stringify({ packsFolder: '/Game/Packs' }));
  const prop = (await run(meshes, { kind: 'prop', prompt: 'An iron-bound chest', pack: pack.title, height: 0.6 })).results[0];
  const character = (await run(meshes, { kind: 'character', prompt: 'A goblin warrior', pack: pack.title })).results[0];
  const plan = planFetch(db, [{ pack: prop.pack, path: prop.path }], project);
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(plan.packs, []);
  assert.equal(plan.generated[0].to, '/Game/Packs/Generated/Dungeon_Props/an_iron_bound_chest_1');
  assert.equal(plan.generated[0].fbx, prop.fbx);
  assert.match(planFetch(db, [{ pack: character.pack, path: character.path }], project).blockers[0], /characterSkeleton/);
  writeFileSync(join(directory, 'Game', 'asset-browser.json'), JSON.stringify({ characterSkeleton: '/Game/Mannequin/SK_Mannequin' }));
  mkdirSync(join(directory, 'Game', 'Content', 'Generated', 'Dungeon_Props', 'an_iron_bound_chest_1'), { recursive: true });
  const again = planFetch(db, [{ pack: prop.pack, path: prop.path }, { pack: character.pack, path: character.path }], project);
  assert.equal(again.generated[1].skeleton, '/Game/Mannequin/SK_Mannequin');
  assert.match(again.blockers.join(), /already imported/);
});
