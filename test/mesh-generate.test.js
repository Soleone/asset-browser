import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { links, openCatalog, store } from '../src/catalog.js';
import { briefStore } from '../src/briefs.js';
import { customPacks } from '../src/custom-packs.js';
import { creatureBuilds } from '../src/drafts.js';
import { addProject, planFetch } from '../src/fetch.js';
import { scanFolders } from '../src/folders.js';
import { meshJobs } from '../src/mesh-generate.js';
import { brief } from '../src/openai-images.js';
import { collection } from '../src/collection.js';
import sharp from 'sharp';

// A test that forgets to choose the local painter must fail, not draw or ask on someone's plan.
process.env.SUPPLYDROP_CODEX = '/no-codex-in-tests';
process.env.SUPPLYDROP_CLAUDE = '/no-claude-in-tests';
process.env.SUPPLYDROP_MESH_WORKER = fileURLToPath(new URL('./fake-mesh-worker.mjs', import.meta.url));

// The mesh service outlives its jobs, so each test ends the one it started.
function startJobs(t, db, previews, packs) {
  const meshes = meshJobs(db, previews, packs, {});
  t.after(() => meshes.shutdown());
  return meshes;
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'supplydrop-mesh-'));
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const packs = customPacks(db, file);
  const pack = packs.create('Dungeon Props');
  return { db, directory, previews: `${file}.previews`, packs, pack, meshes: startJobs(t, db, `${file}.previews`, packs) };
}

// Works on a master, or makes an asset in one go and saves it. Resolves to the job.
const run = async (meshes, { action, ...input }) => {
  const job = action ? meshes.master({ action, ...input })
    : await meshes.draft({ action: 'new', imageModel: 'flux2', takes: 1, ...(input.kind === 'prop' && { size: 1 }), auto: true, ...input })
      .then(({ id }) => meshes.list().jobs.find(job => job.draft === id));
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
fs.writeFileSync(${JSON.stringify(join(directory, 'asked.json'))}, JSON.stringify({ args: process.argv, images: fs.readdirSync('.').map(name => fs.readFileSync(name, 'base64')) }));
fs.mkdirSync(${JSON.stringify(join(home, 'generated_images'))}, { recursive: true });
try { fs.mkdirSync(${JSON.stringify(join(home, 'generated_images', 't1'))}); }
catch { console.error("You've hit your usage limit. Try again in 2 hours."); process.exit(1); }
fs.copyFileSync(${JSON.stringify(png)}, ${JSON.stringify(join(home, 'generated_images', 't1', 'a.png'))});
console.log(JSON.stringify({ type: 'thread.started', thread_id: 't1' }));`, { mode: 0o755 });
  const env = { SUPPLYDROP_CODEX: process.env.SUPPLYDROP_CODEX, CODEX_HOME: process.env.CODEX_HOME };
  t.after(() => Object.entries(env).forEach(([name, value]) => value === undefined ? delete process.env[name] : process.env[name] = value));
  Object.assign(process.env, { SUPPLYDROP_CODEX: codex, CODEX_HOME: home });
}

// A server for collections, without HTTP in between.
function collectionServer(meshes, packs) {
  const api = async (_, route, body) => route === 'drafts' ? body ? { draft: await meshes().draft(body) } : structuredClone({ ...meshes().list(), ...meshes().drafts(), models: offered.models })
    : body ? { pack: packs.create(body.name) } : { packs: packs.list() };
  return [api, (_, draft, take) => readFileSync(meshes().draftFile(draft, take, 'picture'))];
}
// Several designs are made at once, so they are found by name.
const named = (meshes, ...names) => names.map(name => meshes.drafts().drafts.find(({ prompt }) => prompt.startsWith(name)));
// Passes everything unless told otherwise.
const judge = ({ picture = () => true, mesh = () => true, prompts = ['Silver: a key', 'Gold: a key'] } = {}) => (question, schema, images) => {
  if (!images) return { style: 'Worn metal', assets: prompts.map(prompt => ({ prompt, size: 0.1 })) };
  if (!schema.properties.pick) { const usable = mesh(); return { usable, reason: usable ? 'fine' : 'a hole' }; }
  const usable = picture(question);
  return { pictures: images.map((_, i) => ({ image: i + 1, usable, reason: usable ? 'whole' : 'wrong part' })), pick: usable ? 1 : 0, redraw: usable ? '' : 'a flat slab' };
};
const offered = { collections: 'drafts', models: { image: [{ id: 'openai', on: true }, { id: 'flux2', on: true }], mesh: [] } };
const keys = ['two keys', '--kind', 'prop', '--pack', 'Keys', '--count', '2', '--images', 'local', '--auto'];
const savedMeshes = (packs, title) => readdirSync(packs.target(packs.list().find(pack => pack.title === title).pack).directory).filter(name => name.endsWith('.glb')).sort();

test('collection: a rejected mesh stays out of the pack, another is tried, and an interrupted run goes on', async t => {
  const { db, directory, packs, previews } = fixture(t);
  let meshes = startJobs(t, db, previews, packs);
  const [api, picture] = collectionServer(() => meshes, packs);
  let lost = true;
  const flaky = (port, route, body) => {
    if (body?.action === 'run' && lost) { lost = false; void api(port, route, body); throw new Error('Disconnected'); }
    return api(port, route, body);
  };
  let seen = 0;
  const decide = judge({ mesh: () => ++seen !== 1 });
  const invoke = () => collection(keys, directory, 4318, flaky, picture, { decide, poll: 5 });
  const first = await invoke();
  assert.deepEqual(first.items.map(item => item.error), ['Disconnected', undefined]);
  await meshes.wait();
  meshes = startJobs(t, db, previews, packs);
  const second = await invoke();
  assert.ok(second.items.every(item => item.done));
  assert.deepEqual(savedMeshes(packs, 'Keys'), ['gold_1.glb', 'silver_1.glb']);
  const [gold, silver] = named(meshes, 'Gold', 'Silver');
  assert.deepEqual([silver, gold].map(draft => draft.takes.mesh.length), [1, 2], 'the lost run went on, and the rejected mesh was redone');
  assert.deepEqual(gold.takes.finish.map(take => take.review), [{ ok: false, reason: 'a hole' }, { ok: true, reason: 'fine' }]);
  assert.equal(gold.style, 'Worn metal');
  assert.equal(meshes.draftOf(second.items[1].result.pack, 'gold_1.glb').id, gold.id);
  assert.deepEqual(await invoke(), second);
});

test('collection: parts of one prop are drawn from the same picture of the whole', async t => {
  const { directory, packs, meshes } = fixture(t);
  const [api, picture] = collectionServer(() => meshes, packs);
  const others = judge({ prompts: ['Lid: an oak lid', 'Body: an oak body'] });
  const decide = (...question) => {
    const answer = others(...question);
    answer.assets?.forEach(asset => { asset.whole = 'Chest: a closed oak chest'; });
    return answer;
  };
  await collection(keys, directory, 4318, api, picture, { decide, poll: 5 });
  const [chest, lid, body] = named(meshes, 'Chest', 'Lid', 'Body');
  assert.equal(chest.takes.cutout.length, 0, 'the whole is only drawn');
  assert.deepEqual([lid, body].map(({ partOf, saved }) => [partOf, saved.length]), [[chest.id, 1], [chest.id, 1]]);
  const wholes = [chest, lid, body].map(draft => readFileSync(join(directory, 'generated.drafts', draft.id, draft.whole ?? draft.takes.image[0].picture)));
  assert.ok(wholes.every(bytes => bytes.equals(wholes[0])));
});

test('collection: pictures that miss the design are redrawn in other words, then the design is left for the user', async t => {
  const { directory, packs, meshes } = fixture(t);
  const [api, picture] = collectionServer(() => meshes, packs);
  let rounds = 0;
  const decide = judge({ picture: question => question.includes('Chest Lid') && ++rounds === 2, prompts: ['Chest Lid: only a lid', 'Stool: three legs'] });
  const state = await collection(keys, directory, 4318, api, picture, { decide, poll: 5 });
  assert.equal(state.items[0].done, true);
  assert.match(state.items[1].error, /No picture passed.*wrong part/);
  const [stool, lid] = named(meshes, 'Stool', 'Chest Lid');
  assert.equal(lid.prompt, 'Chest Lid: only a lid');
  assert.deepEqual([...new Set(lid.takes.image.map(take => take.prompt))], ['Chest Lid: only a lid', 'a flat slab']);
  assert.equal(stool.takes.image.length, 12);
  assert.equal(stool.takes.mesh.length, 0);
  assert.deepEqual(savedMeshes(packs, 'Keys'), ['chest-lid_1.glb']);
});

test('collection: what glows is chosen from the colors of each mesh, and the game mesh is made again with it', async t => {
  const { directory, packs, meshes } = fixture(t);
  const [api, picture] = collectionServer(() => meshes, packs);
  const others = judge({ prompts: ['Torch: lit', 'Orb: dull'] });
  const decide = (prompt, schema, images) => {
    if (schema.properties.glows?.type === 'string') return { glows: 'the flame', colors: prompt.includes('Torch') ? [1] : [] };
    const answer = others(prompt, schema, images);
    answer.assets?.forEach(asset => { asset.glows = true; });
    return answer;
  };
  const state = await collection(keys, directory, 4318, api, picture, { decide, poll: 5 });
  assert.ok(state.items.every(item => item.done));
  const [orb, torch] = named(meshes, 'Orb', 'Torch');
  assert.deepEqual(torch.takes.finish.map(take => take.glow.colors), [['#40e0d0'], ['#202020']]);
  assert.deepEqual(orb.takes.finish.map(take => take.glow?.colors), [['#40e0d0'], undefined]);
  assert.deepEqual([torch, orb].map(draft => draft.saved[0].take), [torch, orb].map(draft => draft.takes.finish[1].id));
  assert.deepEqual([torch, orb].map(draft => draft.takes.mesh.length), [1, 1]);
});

test('collection: the underside in the plan is painted, and the game mesh is only made again for another one', async t => {
  const { directory, packs, meshes } = fixture(t);
  const [api, picture] = collectionServer(() => meshes, packs);
  const others = judge({ prompts: ['Lid: oak', 'Stool: oak'] });
  const decide = (...question) => {
    const answer = others(...question);
    if (answer.assets) [answer.assets[0].underside, answer.assets[1].underside] = ['plain planks', ''];
    return answer;
  };
  await collection(keys, directory, 4318, api, picture, { decide, poll: 5 });
  const [stool, lid] = named(meshes, 'Stool', 'Lid');
  assert.deepEqual([lid, stool].map(draft => draft.takes.finish[0].built.delivery.underside), ['plain planks', undefined]);
  const finish = async underside => {
    await meshes.draft({ action: 'set', id: lid.id, underside });
    await meshes.draft({ action: 'run', id: lid.id, step: 'finish' });
    await meshes.wait();
    return meshes.drafts().drafts.find(({ id }) => id === lid.id).takes.finish.map(take => take.underside);
  };
  assert.deepEqual(await finish('plain planks'), ['plain planks']);
  assert.deepEqual(await finish(''), ['plain planks', undefined]);
});

test('generate.colors: a new asset gets the colors of its picture until they are turned off', async t => {
  const { meshes } = fixture(t);
  const { id } = await meshes.draft({ action: 'new', kind: 'prop', prompt: 'Stool', size: 0.5, imageModel: 'flux2', auto: true });
  await meshes.wait();
  await meshes.draft({ action: 'set', id, match: false });
  for (let i = 0; i < 2; i++) { await meshes.draft({ action: 'run', id, step: 'finish' }); await meshes.wait(); }
  assert.deepEqual(meshes.drafts().drafts[0].takes.finish.map(take => take.match), [true, undefined]);
  await assert.rejects(meshes.draft({ action: 'set', id, match: 'yes' }), /true or false/);
});

test('generate.holes: a build in one go tries again while the mesh has holes and goes on with the most closed one', async t => {
  process.env.FAKE_OPEN_EDGES = '40,12,90,50';
  t.after(() => { delete process.env.FAKE_OPEN_EDGES; });
  const { meshes } = fixture(t);
  const start = async auto => {
    const { id } = await meshes.draft({ action: 'new', kind: 'prop', prompt: 'Crate', size: 1, imageModel: 'flux2', auto });
    await meshes.wait();
    return meshes.drafts().drafts.find(draft => draft.id === id);
  };
  const crate = await start(true);
  assert.deepEqual(crate.takes.mesh.map(take => take.openEdges), [12, 40, 90]);
  assert.equal(crate.takes.finish[0].from, crate.takes.mesh[0].id);
  assert.match(crate.takes.mesh[0].warnings[0], /^12 open edges/);
  const { id } = await start(false);
  await meshes.draft({ action: 'run', id });
  await meshes.wait();
  assert.equal(meshes.drafts().drafts[0].takes.mesh.length, 1, 'step by step, you decide');
});

// Codex answering questions: answers(n) is the JSON for the nth question, or an error message.
function seeingCodex(t, directory, answers) {
  const codex = join(directory, 'seeing-codex');
  writeFileSync(join(directory, 'answers.json'), JSON.stringify(answers));
  writeFileSync(codex, `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }
const file = ${JSON.stringify(join(directory, 'answers.json'))};
const [answer, ...rest] = JSON.parse(fs.readFileSync(file));
fs.writeFileSync(file, JSON.stringify(rest));
if (!answer) { console.error('No answer left'); process.exit(1); }
fs.writeFileSync('answer.json', JSON.stringify(answer));`, { mode: 0o755 });
  const before = process.env.SUPPLYDROP_CODEX;
  t.after(() => { process.env.SUPPLYDROP_CODEX = before; });
  process.env.SUPPLYDROP_CODEX = codex;
}
const seen = (usable, more) => ({ pictures: [{ image: 1, shows: '', usable, reason: usable ? 'whole' : 'cropped' }], pick: Number(usable), redraw: usable ? '' : 'a flat slab', glows: false, ...more });
const mesh = (usable, colors = '') => ({ usable, reason: usable ? 'fine' : 'a hole', colors });
const lid = { action: 'new', kind: 'prop', prompt: 'Chest Lid', size: 1, pivot: 'lid', imageModel: 'flux2', takes: 1, check: true };

test('generate.check, generate.estimate: in one go, a wrong picture is drawn again and a wrong mesh is built again', async t => {
  const { directory, meshes, pack } = fixture(t);
  seeingCodex(t, directory, [seen(false), seen(true, { glows: true }), { glows: 'the runes', colors: [1] }, mesh(false),
    { glows: 'the runes', colors: [1] }, mesh(true, 'The handle is far paler')]);
  await meshes.draft({ ...lid, auto: true, pack: pack.pack });
  await meshes.wait();
  const [draft] = meshes.drafts().drafts;
  assert.equal(draft.error, undefined);
  assert.deepEqual(draft.takes.image.map(take => [take.prompt, take.review.ok]), [['Chest Lid', false], ['a flat slab', true]]);
  assert.equal(draft.prompt, 'Chest Lid');
  assert.equal(draft.takes.mesh.length, 2);
  assert.deepEqual(draft.takes.finish.at(-1).review, { ok: true, reason: 'fine', colors: 'The handle is far paler' });
  assert.deepEqual(draft.settings.glow.colors, ['#202020']);
  assert.equal(draft.saved.length, 1);
  const { steps } = meshes.list().jobs[0];
  assert.ok(steps.every(({ endedAt }) => endedAt), 'nothing it planned is left over');
});

test('generate.check: a build in one go still finishes when nothing can check it, and says so', async t => {
  const { directory, meshes } = fixture(t);
  seeingCodex(t, directory, []);
  await meshes.draft({ ...lid, auto: true });
  await meshes.wait();
  const [draft] = meshes.drafts().drafts;
  assert.equal(draft.error, undefined);
  assert.match(draft.takes.finish[0].warnings.at(-1), /^Nothing checked this: .*No answer left/);
});

test('generate.check: without an answer about its colors, nothing glows', async t => {
  const { directory, meshes } = fixture(t);
  seeingCodex(t, directory, [seen(true, { glows: true })]);
  await meshes.draft({ ...lid, auto: true });
  await meshes.wait();
  const [draft] = meshes.drafts().drafts;
  const finish = draft.takes.finish.find(({ id }) => id === draft.pick.finish);
  assert.equal(finish.glow, null);
  assert.match(finish.warnings.at(-1), /^Nothing checked this, and nothing glows/);
});

test('generate.check: when only the meshes of the last picture failed, the error is about a mesh', async t => {
  const { directory, meshes } = fixture(t);
  seeingCodex(t, directory, [seen(false), seen(false), seen(true), mesh(false), mesh(false)]);
  await meshes.draft({ ...lid, auto: true });
  await meshes.wait();
  assert.match(meshes.drafts().drafts[0].error.message, /^No mesh passed the check. The last one: a hole/);
});

test('generate.check: a picture the user picked stays, and step by step the check is only a hint', async t => {
  const { directory, meshes } = fixture(t);
  seeingCodex(t, directory, [seen(false, { glows: true }), mesh(false), mesh(false)]);
  const { id } = await meshes.draft(lid);
  await meshes.wait();
  while (meshes.drafts().checking.length) await new Promise(done => setTimeout(done, 10));
  const [hinted] = meshes.drafts().drafts;
  assert.deepEqual([hinted.takes.image[0].review, hinted.settings.glow, hinted.takes.cutout.length], [{ ok: false, reason: 'cropped' }, { strength: 3 }, 0]);
  await meshes.draft({ action: 'set', id, glow: null });
  await meshes.draft({ action: 'run', id, step: 'cutout', auto: true });
  await meshes.wait();
  const [draft] = meshes.drafts().drafts;
  assert.match(draft.error.message, /No mesh of this picture passed the check. The last one: a hole/);
  assert.deepEqual([draft.takes.image.length, draft.takes.mesh.length], [1, 2]);
});

test('generate.lanes: a picture is drawn online while the GPU builds another asset', async t => {
  const { directory, meshes } = fixture(t);
  await fakeCodex(t, directory);
  await meshes.draft({ ...lid, check: false, prompt: 'wait. forever' });
  const { id } = await meshes.draft({ ...lid, check: false, imageModel: 'openai' });
  while (!meshes.drafts().drafts.find(draft => draft.id === id).takes.image.length) await new Promise(done => setTimeout(done, 10));
  const [drawn, stuck] = meshes.list().jobs;
  assert.equal(stuck.state, 'running');
  meshes.stop(stuck.id);
  await meshes.wait();
  assert.deepEqual([drawn.state, stuck.state], ['done', 'stopped']);
});

test('collection: meshes that never pass are given up after four, from two pictures', async t => {
  const { directory, packs, meshes } = fixture(t);
  const [api, picture] = collectionServer(() => meshes, packs);
  const state = await collection(keys, directory, 4318, api, picture, { decide: judge({ mesh: () => false }), poll: 5 });
  assert.match(state.items[0].error, /No mesh passed.*a hole/);
  const [draft] = meshes.drafts().drafts;
  assert.equal(draft.takes.mesh.length, 4);
  assert.equal(draft.takes.cutout.length, 2);
  assert.deepEqual(savedMeshes(packs, 'Keys'), []);
});

test('collection: reject an old server, unknown models or an invalid plan before generating', async t => {
  const { directory } = fixture(t);
  const invoke = (server, args = keys) => collection(args, directory, 4318, () => server, null, { decide: () => ({ assets: [] }) });
  await assert.rejects(invoke({ collections: true }), /too old/);
  await assert.rejects(invoke(offered, [...keys, '--images', 'hidream']), /installed and on/);
  await assert.rejects(invoke(offered), /incomplete collection/);
});

test('collection: a judge at its usage limit hands the question to the next vision lane', async t => {
  const { directory } = fixture(t);
  const bin = join(directory, 'bin');
  mkdirSync(bin);
  const fake = (name, body) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
    return join(bin, name);
  };
  const env = { codex: process.env.SUPPLYDROP_CODEX, claude: process.env.SUPPLYDROP_CLAUDE };
  t.after(() => Object.entries(env).forEach(([name, value]) => value === undefined
    ? delete process.env[`SUPPLYDROP_${name.toUpperCase()}`] : process.env[`SUPPLYDROP_${name.toUpperCase()}`] = value));
  process.env.SUPPLYDROP_CODEX = fake('codex', `if (process.argv[2] === 'login') console.log('Logged in using ChatGPT');
else { console.error("You've hit your usage limit. Try again in 2 hours."); process.exit(1); }`);
  process.env.SUPPLYDROP_CLAUDE = fake('claude', `if (process.argv[2] === 'auth') console.log(JSON.stringify({ authMethod: 'claude.ai' }));
else console.log(JSON.stringify({ is_error: false, usage: { input_tokens: 7 }, structured_output: { style: 'Worn', assets: [{ prompt: 'Barrel', size: 1 }] } }));`);
  const args = ['a barrel', '--kind', 'prop', '--pack', 'Barrels', '--count', '1', '--auto',
    '--vision', 'codex:gpt-6-luna:medium', '--vision', 'claude:claude-sonnet-5-5:medium'];
  const api = (_, route) => { if (route === 'drafts') return offered; throw new Error('Planned'); };
  await assert.rejects(collection(args, directory, 4318, api, null), /Planned/);
  const state = await collection([...args.slice(0, -5), '--status'], directory, 4318);
  assert.deepEqual(state.items, [{ prompt: 'Barrel', size: 1 }]);
  assert.equal(state.usage[0].input_tokens, 7);
});

test('collection: draw with OpenAI, then locally once it is at its usage limit', async t => {
  const { directory, packs, meshes } = fixture(t);
  await fakeCodex(t, directory);
  const [api, picture] = collectionServer(() => meshes, packs);
  const state = await collection([...keys, '--images', 'openai', '--images', 'local'].filter((arg, i) => i !== 7 && i !== 8),
    directory, 4318, api, picture, { decide: judge(), poll: 5 });
  assert.ok(state.items.every(item => item.done));
  assert.deepEqual(meshes.drafts().drafts.map(draft => draft.takes.image[0].model).sort(), ['flux2', 'openai']);
});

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

test('generate.steps: stop after the pictures and the mesh, keep every take, and redo only what follows a change', async t => {
  const { db, meshes, pack, packs } = fixture(t);
  const draft = async input => { const made = await meshes.draft(input); await meshes.wait(); return made.id && meshes.drafts().drafts.find(({ id }) => id === made.id); };
  let asset = await draft({ action: 'new', kind: 'prop', prompt: 'an old chest', size: 0.6, style: 'Bright cartoon', imageModel: 'flux2', takes: 3 });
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
  assert.deepEqual([saved.style, saved.imageModel, saved.size], ['Bright cartoon', 'FLUX.2 klein', 0.6]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM assets').get().n, 1);

  // The last style carries over. An automatic asset waits to be saved, unless a pack was given.
  const waiting = await draft({ action: 'new', kind: 'prop', prompt: 'a bench', size: 0.5, imageModel: 'flux2', auto: true });
  assert.ok(waiting.pick.finish);
  assert.equal(waiting.saved.length, 0);
  await draft({ action: 'delete', id: waiting.id });
  const next = await draft({ action: 'new', kind: 'prop', prompt: 'a stool', pack: pack.pack, size: 0.5, imageModel: 'flux2', auto: true });
  assert.equal(next.style, 'Bright cartoon');
  assert.equal(next.saved.length, 1);
  await draft({ action: 'delete', id });
  assert.deepEqual(meshes.drafts().drafts.map(({ id }) => id), [next.id]);
});

test('generate.creature: a creature is drawn over its own pose, rigged by its build, and saved with its clips', async t => {
  const { db, directory, meshes, pack, packs } = fixture(t);
  const creature = { kind: 'creature', prompt: 'a gaunt wolf', size: 1.6, imageModel: 'flux2' };
  await assert.rejects(meshes.draft({ action: 'new', ...creature, build: 'kraken' }), /built like/);
  await assert.rejects(meshes.draft({ action: 'new', ...creature, kind: 'prop', build: 'bear' }), /Only creatures/);
  const { id } = await meshes.draft({ action: 'new', ...creature, build: 'bear', auto: true });
  await meshes.wait();
  const asset = () => meshes.drafts().drafts.find(draft => draft.id === id);
  assert.equal(asset().error, undefined);
  assert.deepEqual([asset().takes.finish[0].build, asset().takes.finish[0].clips], ['bear', ['Idle', 'Walk']]);

  // Another build only redoes the game mesh, unless it has a body the picture wasn't drawn for.
  await assert.rejects(meshes.draft({ action: 'set', id, build: 'snake' }), /Make a new creature/);
  await meshes.draft({ action: 'set', id, build: 'horse' });
  await meshes.draft({ action: 'run', id, step: 'finish' });
  await meshes.wait();
  assert.deepEqual(Object.values(asset().takes).map(takes => takes.length), [asset().takes.image.length, 1, 1, 2]);
  await meshes.draft({ action: 'save', id, pack: pack.pack });
  await meshes.wait();
  const [{ path }] = asset().saved;
  const saved = JSON.parse(readFileSync(join(packs.target(pack.pack).directory, `${path}.json`), 'utf8'));
  assert.deepEqual([saved.kind, saved.delivery.build, Object.keys(saved.clips)], ['creature', 'horse', ['Idle', 'Walk']]);
  assert.match(saved.credit, /CC BY 4\.0/);
  assert.equal(db.prepare('SELECT kind FROM assets').get().kind, 'skeletal-mesh');

  // More heads are copied from the one in the picture, so they only redo the game mesh.
  await meshes.draft({ action: 'set', id, heads: 3 });
  await meshes.draft({ action: 'run', id, step: 'finish' });
  await meshes.wait();
  assert.deepEqual([asset().takes.mesh.length, asset().takes.finish.length, asset().takes.finish[2].heads], [1, 3, 3]);
  await assert.rejects(meshes.draft({ action: 'set', id, heads: 4 }), /how many heads/);
  await assert.rejects(meshes.draft({ action: 'new', ...creature, build: 'spider', heads: 2 }), /how many heads/);

  // A snake's skeleton and movements are our own, so nobody needs credit.
  const { id: snake } = await meshes.draft({ action: 'new', ...creature, prompt: 'a viper', build: 'snake', auto: true, pack: pack.pack });
  await meshes.wait();
  const [viper] = meshes.drafts().drafts.find(draft => draft.id === snake).saved;
  assert.equal(JSON.parse(readFileSync(join(packs.target(pack.pack).directory, `${viper.path}.json`), 'utf8')).credit, undefined);

  // Unreal gets its skeleton and clips from its own FBX, so the project needs no character skeleton.
  mkdirSync(join(directory, 'Game', 'Content'), { recursive: true });
  const project = join(directory, 'Game', 'Game.uproject');
  writeFileSync(project, JSON.stringify({ EngineAssociation: '5.9' }));
  const plan = planFetch(db, [{ pack: pack.pack, path }], project);
  assert.deepEqual([plan.blockers, plan.generated[0].clips, plan.generated[0].skeleton], [[], ['Idle', 'Walk'], undefined]);
});

test('generate.creature: every animal has a body to be drawn over', () => {
  for (const body of new Set(Object.values(creatureBuilds))) {
    assert.ok(existsSync(new URL(`../mesh/creature/pose-${body}.png`, import.meta.url)), body);
    assert.doesNotMatch(brief.creature('a beast', 'plain', body), /undefined/, body);
  }
});

test('generate.size, generate.pivot: a prop without a size is estimated once, and one made with a height keeps the size it has', async t => {
  const { db, directory, meshes, packs, previews } = fixture(t);
  const env = process.env.SUPPLYDROP_CODEX;
  t.after(() => { process.env.SUPPLYDROP_CODEX = env; });
  const prop = { kind: 'prop', prompt: 'a key', imageModel: 'flux2' };
  const { id } = await meshes.draft({ action: 'new', ...prop, auto: true });
  await meshes.wait();
  const asset = () => meshes.drafts().drafts.find(draft => draft.id === id);
  assert.match(asset().error.message, /Couldn't estimate the size/);

  process.env.SUPPLYDROP_CODEX = join(directory, 'codex-size');
  writeFileSync(process.env.SUPPLYDROP_CODEX, `#!/usr/bin/env node
if (process.argv[2] === 'login') console.log('Logged in using ChatGPT');
else require('node:fs').writeFileSync('answer.json', JSON.stringify({ object: 'door key', longest: 'shaft', meters: 0.1, use: 'hangs' }));`, { mode: 0o755 });
  await meshes.draft({ action: 'run', id });
  await meshes.wait();
  assert.deepEqual([asset().size, asset().takes.finish[0].size, asset().settings.pivot, asset().takes.finish[0].pivot, asset().error], [0.1, 0.1, 'hangs', 'hangs', undefined]);
  await meshes.draft({ action: 'set', id, size: 0.2 });
  assert.equal(asset().size, 0.2);

  const stored = join(packs.draftRoot, id, 'draft.json');
  const { size, ...old } = JSON.parse(readFileSync(stored, 'utf8'));
  writeFileSync(stored, JSON.stringify({ ...old, height: 0.1 }));
  const [upgraded] = startJobs(t, db, previews, packs).drafts().drafts;
  assert.deepEqual([upgraded.size, upgraded.takes.finish[0].size, upgraded.height], [1, 1, undefined]);
});

test('generate.skins: a new look goes through the same steps, also after its mesh is gone, and joins the other looks', async t => {
  const { db, meshes, pack, previews } = fixture(t);
  const draft = async input => { const { id } = await meshes.draft(input); await meshes.wait(); return meshes.drafts().drafts.find(draft => draft.id === id); };
  const { results: [key] } = await run(meshes, { kind: 'prop', prompt: 'Iron key: a single key', size: 1, pack: pack.title, triangles: 20000 });
  const skin = { action: 'new', skinOf: { pack: pack.title, path: key.path }, prompt: 'polished gold' };
  let gold = await draft(skin);
  assert.deepEqual([gold.error, gold.settings.imageModel, gold.settings.triangles, gold.size], [undefined, 'flux2', 20000, 1]);
  assert.ok(gold.pick.image && !gold.pick.cutout, 'it waits for a look at the picture');
  await assert.rejects(meshes.draft({ action: 'set', id: gold.id, imageModel: 'openai' }), /flux2/);
  await run(meshes, { pack: pack.title, path: key.path, action: 'purge' });
  gold = await draft({ action: 'run', id: gold.id, auto: true, pack: pack.title });
  assert.equal(gold.saved[0].path, 'iron-key-polished-gold_1.glb');
  await assert.rejects(meshes.draft(skin), /were removed/);

  // A skin of a skin belongs to the same original.
  const bloody = await draft({ ...skin, skinOf: gold.saved[0], prompt: 'bloody', auto: true, pack: pack.title });
  for (const { path } of [key, gold.saved[0], bloody.saved[0]]) {
    assert.deepEqual(links(db, pack.pack, path, previews).skins.map(look => look.path), [key.path, gold.saved[0].path, 'iron-key-bloody_1.glb']);
  }
});

test('generate.change: one thing about the picked picture is changed, as another take', async t => {
  const { directory, meshes } = fixture(t);
  await fakeCodex(t, directory);
  const { id } = await meshes.draft({ ...lid, check: false });
  await meshes.wait();
  for (const [imageModel, change] of [['flux2', 'a flatter lid'], ['openai', 'gold bands ']]) {
    await meshes.draft({ action: 'set', id, imageModel });
    await meshes.draft({ action: 'change', id, change });
    await meshes.wait();
  }
  const [{ error, takes, pick }] = meshes.drafts().drafts;
  assert.equal(error, undefined);
  assert.deepEqual(takes.image.map(({ prompt, changes }) => [prompt, changes]), [['Chest Lid', undefined], ['Chest Lid', ['a flatter lid']], ['Chest Lid', ['a flatter lid', 'gold bands']]]);
  assert.equal(pick.image, takes.image[2].id);
  await assert.rejects(meshes.draft({ action: 'change', id, change: ' ' }), /Say what to change/);
});

test('generate.part: a part of a picture becomes an asset of its own, in the size and style of the whole', async t => {
  const { directory, meshes } = fixture(t);
  await fakeCodex(t, directory);
  const { id } = await meshes.draft({ ...lid, check: false, size: 0.9, style: 'Hand-painted' });
  await assert.rejects(meshes.draft({ action: 'new', partOf: id, prompt: 'the lid' }), /needs a prop with a picture/);
  await meshes.wait();
  const part = await meshes.draft({ action: 'new', partOf: id, prompt: 'the lid' });
  await meshes.wait();
  const { error, takes, ...made } = meshes.drafts().drafts.find(draft => draft.id === part.id);
  assert.equal(error, undefined);
  assert.deepEqual([made.partOf, made.size, made.style, takes.image[0].prompt], [id, 0.9, 'Hand-painted', 'the lid']);
});

test('generate.back: a character is drawn from behind too, and a back that fails is left to the mesh model', async t => {
  const { directory, meshes } = fixture(t);
  await fakeCodex(t, directory);
  const { id } = await meshes.draft({ action: 'new', kind: 'character', prompt: 'A guard', check: false, imageModel: 'flux2' });
  await meshes.wait();
  await meshes.draft({ action: 'run', id });
  await meshes.wait();
  const [{ takes }] = meshes.drafts().drafts;
  assert.ok(existsSync(meshes.draftFile(id, takes.cutout[0].id, 'back')));
  assert.equal(takes.mesh.length, 1);
  writeFileSync(process.env.SUPPLYDROP_CODEX, '#!/usr/bin/env node\nprocess.exit(1);');
  await meshes.draft({ action: 'set', id, imageModel: 'openai' });
  await meshes.draft({ action: 'run', id, step: 'cutout' });
  await meshes.wait();
  const [after] = meshes.drafts().drafts;
  assert.equal(after.error, undefined);
  assert.match(after.takes.cutout[1].warnings[0], /back will be made up/);
  assert.equal(after.takes.mesh.length, 2);
});

test('generate.project: a project draws its assets in its style, with its notes and beside its examples', async t => {
  const { db, directory, packs, meshes } = fixture(t);
  await fakeCodex(t, directory);
  const briefs = briefStore(db, packs.briefRoot);
  writeFileSync(join(directory, 'Breakwater.uproject'), '{}');
  addProject(db, directory);
  const picture = briefs.addPicture(readFileSync(join(directory, 'drawn.png')));
  const fort = { project: 'Breakwater', general: 'Coastal fortress', cues: {} };
  briefs.saveProject({ ...fort, style: 'Hand-painted', pictures: [picture] });
  await meshes.draft({ ...lid, check: false, project: 'Breakwater' });
  await meshes.wait();
  // An asset keeps the examples it was drawn with.
  briefs.saveProject(fort);
  const [{ id }] = meshes.drafts().drafts;
  await meshes.draft({ action: 'set', id, imageModel: 'openai', takes: 1 });
  await meshes.draft({ action: 'run', id, step: 'image' });
  await meshes.wait();
  const [draft] = meshes.drafts().drafts;
  assert.equal(draft.error, undefined);
  assert.deepEqual([draft.style, draft.examples.length, draft.takes.image.map(take => take.prompt)], ['Hand-painted', 1, Array(2).fill('Chest Lid\nGame: Coastal fortress')]);
  const { args } = JSON.parse(readFileSync(join(directory, 'asked.json')));
  assert.match(args.at(-1), /Image 1 shows another asset of the same game.*style: Hand-painted/s);
  assert.equal(args[args.indexOf('-i') + 1], 'image-1.png');
});

test('generate.human-assembly: an outfit for a MetaHuman is drawn on a bare mannequin', async t => {
  const { meshes } = fixture(t);
  const knight = { action: 'new', kind: 'character', prompt: 'a knight', imageModel: 'flux2', takes: 1, check: false };
  const drawn = [];
  for (const assembly of ['freeform', 'metahuman-garment']) {
    const { id } = await meshes.draft({ ...knight, prompt: 'tell. a knight', assembly });
    await meshes.wait();
    drawn.push(meshes.drafts().drafts.find(draft => draft.id === id).error.message);
  }
  assert.match(drawn[0], /Turn the grey mannequin into tell. a knight.*all five fingers/);
  assert.match(drawn[1], /Dress the grey mannequin in the outfit of tell. a knight.*no face, hair/);
});

test('generate.cutout: a cutout made by hand replaces the automatic one', async t => {
  const { meshes } = fixture(t);
  const { id } = await meshes.draft({ ...lid, check: false });
  await meshes.wait();
  const png = background => sharp({ create: { width: 8, height: 8, channels: 4, background } }).png().toBuffer();
  await assert.rejects(meshes.draft({ action: 'cutout', id, imageData: (await png('#fff')).toString('base64') }), /transparent background/);
  const own = await png({ r: 0, g: 0, b: 0, alpha: 0.5 });
  await meshes.draft({ action: 'cutout', id, imageData: own.toString('base64') });
  await meshes.draft({ action: 'run', id });
  await meshes.wait();
  const [{ takes, pick }] = meshes.drafts().drafts;
  assert.deepEqual(readFileSync(meshes.draftFile(id, pick.cutout, 'picture')), own);
  assert.deepEqual([takes.cutout.length, takes.mesh[0].from], [1, pick.cutout]);
});

test('generate.steps: a failed step says where, and running again goes on from there', async t => {
  const { meshes } = fixture(t);
  const { id } = await meshes.draft({ action: 'new', kind: 'prop', prompt: 'fail', size: 1, imageModel: 'openai' });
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

test('generate.direction: a changed description keeps the notes of its brief and drops wording edited by hand', async t => {
  const { meshes } = fixture(t);
  const make = async effective => {
    const direction = { medium: 'Prop', raw: 'an oak chest', effective, resolver: 'medium-note-1', overridden: false, layers: [{ layer: 'Project', id: 'p', revision: 1 }] };
    const { id } = await meshes.draft({ action: 'new', kind: 'prop', prompt: 'an oak chest', size: 1, imageModel: 'flux2', takes: 1, direction });
    await meshes.wait();
    await meshes.draft({ action: 'set', id, prompt: 'a red sofa' });
    await meshes.draft({ action: 'run', id, step: 'image' });
    await meshes.wait();
    const draft = meshes.drafts().drafts.find(draft => draft.id === id);
    return [draft.takes.image.map(take => take.prompt), draft.direction?.raw];
  };
  assert.deepEqual(await make('an oak chest\nrusty iron'), [['an oak chest\nrusty iron', 'a red sofa\nrusty iron'], 'a red sofa']);
  assert.deepEqual(await make('a chest of oak, rusted'), [['a chest of oak, rusted', 'a red sofa'], undefined]);
});

test('generate.quality: a mesh model without a rough mode is refused before anything is drawn', async t => {
  const { meshes } = fixture(t);
  const prop = { action: 'new', kind: 'prop', prompt: 'a chest', size: 1, imageModel: 'flux2', meshModel: 'pixal3d' };
  await assert.rejects(meshes.draft({ ...prop, quality: 'draft' }), /Pixal3D has no rough detail/);
  assert.deepEqual(meshes.drafts().drafts, []);
  const { id } = await meshes.draft(prop);
  await meshes.wait();
  await assert.rejects(meshes.draft({ action: 'set', id, quality: 'draft' }), /no rough detail/);
});

test('generate.models: a picture OpenAI refuses does not take the others with it', async t => {
  const { meshes, directory } = fixture(t);
  await fakeCodex(t, directory);
  const { id } = await meshes.draft({ action: 'new', kind: 'prop', prompt: 'a chest', size: 1, imageModel: 'openai', takes: 3 });
  await meshes.wait();
  const { takes, error } = meshes.drafts().drafts.find(draft => draft.id === id);
  assert.equal(error, undefined);
  assert.equal(takes.image.length, 1);
});

test('generate.reference: OpenAI looks at the picture while drawing a prop, and nothing else draws from one', async t => {
  const { meshes, directory } = fixture(t);
  await fakeCodex(t, directory);
  const picture = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#274' } }).png().toBuffer();
  const input = { action: 'new', kind: 'prop', prompt: 'A lantern for this room', imageModel: 'openai', takes: 1, referenceData: picture.toString('base64') };
  await assert.rejects(meshes.draft({ ...input, kind: 'character' }), /only props/);
  await assert.rejects(meshes.draft({ ...input, imageModel: 'flux2' }), /Only OpenAI/);
  await assert.rejects(meshes.draft({ ...input, referenceData: 'SGVsbG8=' }), /readable PNG/);
  const { id } = await meshes.draft(input);
  await meshes.wait();
  const [made] = meshes.drafts().drafts;
  assert.equal(made.error, undefined);
  assert.equal(made.takes.image[0].model, 'openai');
  assert.deepEqual(readFileSync(meshes.draftReferenceFile(id)), picture);
  const asked = JSON.parse(readFileSync(join(directory, 'asked.json')));
  assert.deepEqual(asked.images, [picture.toString('base64')]);
  assert.match(asked.args.at(-1), /Image 1 is only a reference.*A lantern for this room/);
  await assert.rejects(meshes.draft({ action: 'set', id, imageModel: 'flux2' }), /Only OpenAI/);
});

test('generate.picture: a picture brought along is built from as it is, and a broken one starts nothing', async t => {
  const { meshes, pack } = fixture(t);
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#246' } }).png().toBuffer();
  const input = { kind: 'prop', prompt: 'Old chest', pack: pack.title, imageData: bytes.toString('base64') };
  const [{ file }] = (await run(meshes, input)).results;
  assert.deepEqual(readFileSync(file.replace(/\.glb$/, '-reference.png')), bytes);
  assert.equal(JSON.parse(readFileSync(file + '.json')).imageOrigin, 'supplied');
  await assert.rejects(run(meshes, { ...input, imageData: 'iVBORw0KGgo=' }), /readable PNG/);
  await assert.rejects(run(meshes, { ...input, imageData: 'a'.repeat(23_000_000) }), /16 MiB/);
  assert.equal(meshes.drafts().drafts.length, 1);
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
