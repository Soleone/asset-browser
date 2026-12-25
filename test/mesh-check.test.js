import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fakeCodex, fixture, lid } from './mesh-fixture.js';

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
