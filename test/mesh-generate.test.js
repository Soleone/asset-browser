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
import { collection } from '../src/collection.js';
import sharp from 'sharp';

// A test that forgets to choose the local painter must fail, not draw on someone's ChatGPT plan.
process.env.ASSET_BROWSER_CODEX = '/no-codex-in-tests';
process.env.ASSET_BROWSER_MESH_WORKER = fileURLToPath(new URL('./fake-mesh-worker.mjs', import.meta.url));

// The mesh service outlives its jobs, so each test ends the one it started.
function startJobs(t, db, previews, packs) {
  const meshes = meshJobs(db, previews, packs, {});
  t.after(() => meshes.shutdown());
  return meshes;
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'asset-browser-mesh-'));
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const packs = customPacks(db, file);
  const pack = packs.create('Dungeon Props');
  return { db, directory, previews: `${file}.previews`, packs, pack, meshes: startJobs(t, db, `${file}.previews`, packs) };
}

const run = async (meshes, input) => {
  const job = meshes.enqueue({ ...(!input.action && !input.image && !input.imageData && { imageOrigin: 'local' }), ...input });
  await meshes.wait();
  return job;
};

// Draws one picture, then is at its usage limit.
async function fakeCodex(t, directory) {
  const home = join(directory, 'codex-home');
  const png = join(directory, 'drawn.png');
  writeFileSync(png, await sharp({ create: { width: 64, height: 64, channels: 3, background: '#888' } }).png().toBuffer());
  const codex = join(directory, 'codex');
  writeFileSync(codex, `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }
if (fs.existsSync(${JSON.stringify(join(home, 'generated_images', 't1'))})) { console.error("You've hit your usage limit. Try again in 2 hours."); process.exit(1); }
fs.mkdirSync(${JSON.stringify(join(home, 'generated_images', 't1'))}, { recursive: true });
fs.copyFileSync(${JSON.stringify(png)}, ${JSON.stringify(join(home, 'generated_images', 't1', 'a.png'))});
console.log(JSON.stringify({ type: 'thread.started', thread_id: 't1' }));`, { mode: 0o755 });
  const env = { ASSET_BROWSER_CODEX: process.env.ASSET_BROWSER_CODEX, CODEX_HOME: process.env.CODEX_HOME };
  t.after(() => Object.entries(env).forEach(([name, value]) => value === undefined ? delete process.env[name] : process.env[name] = value));
  Object.assign(process.env, { ASSET_BROWSER_CODEX: codex, CODEX_HOME: home });
}

test('collection: retry the next take, recover a lost response after restart and skip completed items', async t => {
  const { db, directory, packs, previews } = fixture(t);
  const args = ['two keys', '--kind', 'prop', '--pack', 'Keys', '--count', '2', '--auto'];
  let meshes = startJobs(t, db, previews, packs);
  const api = (_, route, body) => route === 'meshes' ? meshes.list() : body ? { pack: packs.create(body.name) } : { packs: packs.list() };
  let lost = true;
  let plans = 0;
  let reviews = 0;
  const decide = (_, schema, images, recordUsage) => {
    recordUsage({ input_tokens: 15, cached_input_tokens: 10, output_tokens: 3 });
    if (!images) { plans++; return { assets: ['Silver', 'Gold'].map(prompt => ({ prompt, height: 0.1 })) }; }
    if (schema.properties.pick) return { pick: 1, reason: 'whole' };
    return { usable: ++reviews > 1, reason: 'visual check' };
  };
  const invoke = () => collection(args, directory, 4318, api, async (_, input) => {
    const job = await run(meshes, input);
    if (input.pack && lost) { lost = false; throw new Error('Disconnected'); }
    return job;
  }, { decide });
  const first = await invoke();
  assert.equal(first.items[0].error, 'Disconnected');
  assert.equal(first.items[1].done, true);
  assert.equal(first.items[1].attempts.length, 2);
  assert.notEqual(...first.items[1].attempts.map(a => a.choice.name));
  meshes = startJobs(t, db, previews, packs);
  const second = await invoke();
  assert.ok(second.items.every(item => item.done));
  assert.equal(plans, 1);
  assert.equal(reviews, 3);
  assert.deepEqual(second.usage.map(u => u.stage), ['plan', 'reference', 'reference', 'preview', 'reference', 'preview', 'preview']);
  assert.equal(second.usage.at(-1).item, 1);
  assert.equal(second.usage.at(-1).cached_input_tokens, 10);
  assert.equal(db.prepare('SELECT count(*) AS n FROM assets').get().n, 3);
  assert.deepEqual(await invoke(), second);
  assert.equal(meshes.list().jobs.length, 1);
});

test('collection: reject an old backend or invalid plan before generating', async t => {
  const { directory } = fixture(t);
  const args = ['keys', '--kind', 'prop', '--pack', 'Keys', '--count', '2', '--auto'];
  const invoke = collections => collection(args, directory, 4318, () => ({ collections }), null, { decide: () => ({ assets: [] }) });
  await assert.rejects(invoke(false), /collection-aware/);
  await assert.rejects(invoke(true), /incomplete collection/);
});

test('collection: a judge at its usage limit hands the question to the next vision lane', async t => {
  const { directory } = fixture(t);
  const bin = join(directory, 'bin');
  mkdirSync(bin);
  const fake = (name, body) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
    return join(bin, name);
  };
  const env = { codex: process.env.ASSET_BROWSER_CODEX, claude: process.env.ASSET_BROWSER_CLAUDE };
  t.after(() => Object.entries(env).forEach(([name, value]) => value === undefined
    ? delete process.env[`ASSET_BROWSER_${name.toUpperCase()}`] : process.env[`ASSET_BROWSER_${name.toUpperCase()}`] = value));
  process.env.ASSET_BROWSER_CODEX = fake('codex', `if (process.argv[2] === 'login') console.log('Logged in using ChatGPT');
else { console.error("You've hit your usage limit. Try again in 2 hours."); process.exit(1); }`);
  process.env.ASSET_BROWSER_CLAUDE = fake('claude', `if (process.argv[2] === 'auth') console.log(JSON.stringify({ authMethod: 'claude.ai' }));
else console.log(JSON.stringify({ is_error: false, usage: { input_tokens: 7 }, structured_output: { assets: [{ prompt: 'Barrel', height: 1 }] } }));`);
  const args = ['a barrel', '--kind', 'prop', '--pack', 'Barrels', '--count', '1', '--auto',
    '--vision', 'codex:gpt-6-luna:medium', '--vision', 'claude:claude-sonnet-5-5:medium'];
  const api = (_, route) => { if (route === 'meshes') return { collections: true }; throw new Error('Planned'); };
  await assert.rejects(collection(args, directory, 4318, api, null), /Planned/);
  const state = await collection([...args.slice(0, -5), '--status'], directory, 4318);
  assert.deepEqual(state.items, [{ prompt: 'Barrel', height: 1, attempts: [] }]);
  assert.equal(state.usage[0].input_tokens, 7);
});

test('collection: draw references with OpenAI, then local takes once Codex is at its usage limit', async t => {
  const { db, directory, packs, previews } = fixture(t);
  await fakeCodex(t, directory);
  const meshes = startJobs(t, db, previews, packs);
  const api = (_, route, body) => route === 'meshes' ? meshes.list() : body ? { pack: packs.create(body.name) } : { packs: packs.list() };
  const decide = (_, schema, images) => !images ? { assets: ['Silver', 'Gold'].map(prompt => ({ prompt, height: 0.1 })) }
    : schema.properties.pick ? { pick: 1, reason: 'whole' } : { usable: true, reason: 'fine' };
  const state = await collection(['two keys', '--kind', 'prop', '--pack', 'Keys', '--count', '2', '--auto'],
    directory, 4318, api, (_, input) => run(meshes, input), { decide });
  assert.ok(state.items.every(item => item.done));
  assert.deepEqual(state.items.map(item => item.attempts[0].choice.imageOrigin), ['openai', 'local']);
});

test('mesh.master: switch one delivery, restore after failure, reuse after restart and purge privately', async t => {
  const { db, meshes, pack, packs, previews } = fixture(t);
  const input = { kind: 'prop', prompt: 'Chest', height: 0.7, pack: pack.title };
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
  const portable = (await run(fresh, { ...input, retain: false })).results[0];
  assert.equal(portable.master, undefined);
  assert.equal((await run(fresh, { ...target, path: portable.path, action: 'inspect' })).results[0].bytes, 0);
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

test('generate.models: OpenAI draws takes that keep their origin when picked, and its failure names the local painter', async t => {
  const { meshes, pack, directory } = fixture(t);
  await fakeCodex(t, directory);
  const input = { kind: 'prop', prompt: 'Old chest', imageOrigin: 'openai' };
  const [take] = (await run(meshes, input)).results;
  assert.equal(take.imageOrigin, 'openai');
  assert.equal(meshes.list().model, 'off');
  const [{ file }] = (await run(meshes, { kind: 'prop', prompt: 'Old chest', pack: pack.title, height: 1, image: take.image })).results;
  assert.equal(JSON.parse(readFileSync(file + '.json')).imageOrigin, 'openai');
  assert.match((await run(meshes, input)).error, /usage limit.*FLUX\.2 klein/);
  assert.throws(() => meshes.enqueue({ ...input, takes: 5 }), /up to 4/);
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
  const drawn = { ...input, imageOrigin: 'local' };
  assert.throws(() => meshes.enqueue({ ...input, imageData: 'a'.repeat(23_000_000) }), /16 MiB/);
  assert.throws(() => meshes.enqueue({ ...input, imageOrigin: 'supplied' }), /Choose an image/);
  const broken = meshes.enqueue({ ...input, imageData: 'iVBORw0KGgo=' });
  const stopped = meshes.enqueue(drawn);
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
  assert.equal(plan.generated[0].masterId, prop.master.id);
  assert.equal(plan.generated[0].nanite, 'inherit');
  assert.match(plan.generated[0].sha256, /^[a-f0-9]{64}$/);
  assert.equal(planFetch(db, [prop], project, 'off').generated[0].nanite, 'off');
  assert.equal(planFetch(db, [prop, character], project, 'on').generated[1].nanite, undefined);
  assert.throws(() => planFetch(db, [character], project, 'on'), /generated static mesh/);
  assert.match(planFetch(db, [{ pack: character.pack, path: character.path }], project).blockers[0], /characterSkeleton/);
  writeFileSync(join(directory, 'Game', 'asset-browser.json'), JSON.stringify({ characterSkeleton: '/Game/Mannequin/SK_Mannequin' }));
  mkdirSync(join(directory, 'Game', 'Content', 'Generated', 'Dungeon_Props', 'an_iron_bound_chest_1'), { recursive: true });
  const again = planFetch(db, [{ pack: prop.pack, path: prop.path }, { pack: character.pack, path: character.path }], project);
  assert.equal(again.generated[1].skeleton, '/Game/Mannequin/SK_Mannequin');
  assert.match(again.blockers.join(), /already imported/);
});

test('mesh.model: the service stays loaded between jobs, unloads on request and survives a stopped job', async t => {
  const { meshes, pack } = fixture(t);
  const input = { kind: 'character', prompt: 'Goblin', pack: pack.title, imageOrigin: 'local' };
  assert.equal(meshes.list().model, 'off');
  await meshes.load();
  assert.equal(meshes.list().model, 'ready');
  assert.equal((await run(meshes, input)).state, 'done');
  assert.equal(meshes.list().model, 'ready');
  await meshes.unload();
  assert.equal(meshes.list().model, 'off');
  const stopped = meshes.enqueue({ ...input, prompt: 'wait' });
  const next = meshes.enqueue(input);
  while (stopped.progress !== 'Waiting') await new Promise(done => setTimeout(done, 5));
  await assert.rejects(() => meshes.unload(), /Stop mesh generation/);
  meshes.stop(stopped.id);
  await meshes.wait();
  assert.equal(stopped.state, 'stopped');
  assert.equal(next.state, 'done', next.error);
});

test('mesh.quality: the chosen quality, takes and triangles reach the service and are checked first', async t => {
  const { meshes, pack } = fixture(t);
  const input = { kind: 'prop', prompt: 'An urn', pack: pack.title, height: 0.5 };
  assert.throws(() => meshes.enqueue({ ...input, quality: 'ultra' }), /draft or standard/);
  assert.throws(() => meshes.enqueue({ ...input, triangles: 100 }), /5000 to 75000/);
  assert.throws(() => meshes.enqueue({ ...input, takes: 7 }), /1 to 6 mesh takes/);
  const job = await run(meshes, { ...input, quality: 'draft', takes: 2, triangles: 20000 });
  assert.equal(job.state, 'done', job.error);
  const { delivery } = JSON.parse(readFileSync(job.results[0].file + '.json', 'utf8'));
  assert.deepEqual([delivery.quality, delivery.requestedTriangles, delivery.takes], ['draft', 20000, 2]);
});

test('generate.steps: stop after the pictures and the mesh, keep every take, and redo only what follows a change', async t => {
  const { db, meshes, pack, packs } = fixture(t);
  const draft = async input => { const made = await meshes.draft(input); await meshes.wait(); return made.id && meshes.drafts().drafts.find(({ id }) => id === made.id); };
  let asset = await draft({ action: 'new', kind: 'prop', prompt: 'an old chest', height: 0.6, style: 'Bright cartoon', imageModel: 'flux2', takes: 3 });
  assert.deepEqual(Object.values(asset.takes).map(takes => takes.length), [3, 0, 0, 0]);
  assert.equal(readFileSync(meshes.draftFile(asset.id, asset.pick.image, 'picture')).subarray(1, 4).toString(), 'PNG');

  const { id } = asset;
  asset = await draft({ action: 'run', id });
  assert.deepEqual(Object.values(asset.takes).map(takes => takes.length), [3, 1, 1, 0]);
  asset = await draft({ action: 'run', id });
  const [first, second] = asset.takes.image;
  const finished = asset.pick;
  assert.ok(finished.finish);

  // Another picture leaves everything after it open; going back brings it all back without running anything.
  asset = await draft({ action: 'pick', id, step: 'image', take: second.id });
  assert.deepEqual(asset.pick, { image: second.id, cutout: null, mesh: null, finish: null });
  asset = await draft({ action: 'pick', id, step: 'image', take: first.id });
  assert.deepEqual(asset.pick, finished);

  // Other triangles only redo the last step, and the same ones again make nothing new.
  await draft({ action: 'set', id, triangles: 20000 });
  for (let i = 0; i < 2; i++) asset = await draft({ action: 'run', id, step: 'finish' });
  assert.deepEqual(Object.values(asset.takes).map(takes => takes.length), [3, 1, 1, 2]);
  await assert.rejects(meshes.draft({ action: 'save', id }), /Choose a pack/);
  asset = await draft({ action: 'save', id, pack: pack.pack });
  assert.equal(asset.error, undefined);
  const saved = JSON.parse(readFileSync(join(packs.target(pack.pack).directory, `${asset.saved[0].path}.json`), 'utf8'));
  assert.equal(saved.delivery.requestedTriangles, 20000);
  assert.deepEqual([saved.style, saved.imageModel, saved.height], ['Bright cartoon', 'FLUX.2 klein', 0.6]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM assets').get().n, 1);

  // The last style carries over. An automatic asset waits to be saved, unless a pack was given.
  const waiting = await draft({ action: 'new', kind: 'prop', prompt: 'a bench', height: 0.5, imageModel: 'flux2', auto: true });
  assert.ok(waiting.pick.finish);
  assert.equal(waiting.saved.length, 0);
  await draft({ action: 'delete', id: waiting.id });
  const next = await draft({ action: 'new', kind: 'prop', prompt: 'a stool', pack: pack.pack, height: 0.5, imageModel: 'flux2', auto: true });
  assert.equal(next.style, 'Bright cartoon');
  assert.equal(next.saved.length, 1);
  await draft({ action: 'delete', id });
  assert.deepEqual(meshes.drafts().drafts.map(({ id }) => id), [next.id]);
});

test('generate.steps: a failed step says where, and running again goes on from there', async t => {
  const { meshes } = fixture(t);
  const { id } = await meshes.draft({ action: 'new', kind: 'prop', prompt: 'fail', height: 1, imageModel: 'openai' });
  await meshes.wait();
  const [failed] = meshes.drafts().drafts;
  assert.equal(failed.error.step, 'image');
  await assert.rejects(meshes.draft({ action: 'run', id, step: 'mesh' }), /image step comes first/);
  await meshes.draft({ action: 'set', id, imageModel: 'flux2', prompt: 'a chest' });
  await meshes.draft({ action: 'run', id });
  await assert.rejects(meshes.draft({ action: 'delete', id }), /finished its step/);
  await meshes.wait();
  const [asset] = meshes.drafts().drafts;
  assert.equal(asset.error, undefined);
  assert.equal(asset.takes.image.length, 4);
  await assert.rejects(meshes.draft({ action: 'delete', id: '../x' }), /no longer exists/);
});
