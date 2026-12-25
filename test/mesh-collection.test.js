import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { collection } from '../src/collection.js';
import { fakeCodex, fixture, startJobs } from './mesh-fixture.js';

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
const offered = { collections: 'drafts', painter: 'flux2', models: { image: [{ id: 'openai', on: true }, { id: 'flux2', on: true }], mesh: [] } };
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

test('collection: after a rejected mesh the back is drawn too, and four meshes from two pictures are the end', async t => {
  const { directory, packs, meshes } = fixture(t);
  const [api, picture] = collectionServer(() => meshes, packs);
  const state = await collection(keys, directory, 4318, api, picture, { decide: judge({ mesh: () => false }), poll: 5 });
  assert.match(state.items[0].error, /No mesh passed.*a hole/);
  const [draft] = meshes.drafts().drafts;
  assert.equal(draft.takes.mesh.length, 4);
  assert.deepEqual(draft.takes.cutout.map(({ back }) => Boolean(back)), [false, true, true]);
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

test('collection: without a choice, it draws with what drew last, and never with OpenAI on its own', async t => {
  const { directory, packs, meshes } = fixture(t);
  const [api, picture] = collectionServer(() => meshes, packs);
  const usual = async (...args) => ({ ...await api(...args), ...(!args[2] && args[1] === 'drafts' && { painter: 'flux2' }) });
  await collection(keys.filter(arg => !['--images', 'local'].includes(arg)), directory, 4318, usual, picture, { decide: judge(), poll: 5 });
  assert.deepEqual(meshes.drafts().drafts.map(draft => draft.takes.image[0].model), ['flux2', 'flux2']);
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
