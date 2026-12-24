import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Document, NodeIO } from '@gltf-transform/core';
import { assetAt, openCatalog, scene } from '../src/catalog.js';
import { motionCommand } from '../src/draft-cli.js';
import { customPacks } from '../src/custom-packs.js';
import { planFetch } from '../src/fetch.js';
import { scanFolders } from '../src/folders.js';
import { meshJobs } from '../src/mesh-generate.js';
import { saveMotion } from '../src/motion.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function folder(t) {
  const directory = mkdtempSync(join(tmpdir(), 'supplydrop-motion-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const triangle = (doc, buffer) => doc.createMesh('Body').addPrimitive(doc.createPrimitive()
  .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer)));

async function motion(file, bones = ['root', 'pelvis', 'spine_05', 'head', 'hand_l', 'hand_r', 'ball_l', 'ball_r']) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const joints = bones.map(name => doc.createNode(name));
  const skin = doc.createSkin();
  joints.forEach((joint, i) => { skin.addJoint(joint); if (i) joints[0].addChild(joint); });
  const body = doc.createNode('Body').setMesh(triangle(doc, buffer)).setSkin(skin);
  doc.createScene().addChild(joints[0]).addChild(body);
  const sampler = doc.createAnimationSampler()
    .setInput(doc.createAccessor().setArray(new Float32Array([0, 1])).setBuffer(buffer))
    .setOutput(doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 0, 0, 1])).setBuffer(buffer));
  doc.createAnimation('Walk').addSampler(sampler)
    .addChannel(doc.createAnimationChannel().setTargetNode(joints[0]).setTargetPath('translation').setSampler(sampler));
  await new NodeIO().write(file, doc);
}

test('preview.motion: a saved motion is an animation without its preview body, and survives a rescan', async t => {
  const directory = folder(t);
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => db.close());
  const { pack } = customPacks(db, file).create('Guard');
  const take = join(directory, 'take.glb');
  await motion(take);
  const save = (...args) => promisify(execFile)(process.execPath, [...process.execArgv, cli, 'generated', 'motion', take, '--pack', 'Guard', '--db', file, ...args]);
  const saved = JSON.parse((await save('--prompt', 'Step forward slowly', '--seed', '83')).stdout);
  assert.equal(saved.path, 'step-forward-slowly_83.glb');
  const previews = `${file}.previews`;
  const asset = assetAt(db, pack, saved.path, previews);
  assert.equal(asset.kind, 'animation');
  assert.equal(asset.metadata.generated.prompt, 'Step forward slowly');
  const stored = (await new NodeIO().read(saved.file)).getRoot();
  assert.equal(stored.listMeshes().length, 0);
  assert.equal(stored.listAccessors().length, 2, 'only the clip keeps data');
  assert.equal(stored.listAnimations().length, 1);
  assert.ok(scene(db, pack, saved.path, previews).animation);

  db.prepare('DELETE FROM assets').run();
  await scanFolders(db, previews, { log: () => {}, signal: new AbortController().signal });
  assert.equal(assetAt(db, pack, saved.path, previews).kind, 'animation');

  await motion(take, ['root', 'tail']);
  await assert.rejects(save('--prompt', 'Wag', '--seed', '1'), /UE5 mannequin skeleton/);
  assert.equal(readdirSync(join(directory, 'generated', 'Guard')).length, 2);
});

test('browse.add-motion: a saved motion is planned onto the project skeleton, once, and needs no FBX', async t => {
  const directory = folder(t);
  const db = openCatalog(join(directory, 'catalog.sqlite'));
  t.after(() => db.close());
  const packs = customPacks(db, join(directory, 'catalog.sqlite'));
  const pack = packs.create('Guard').title;
  const take = join(directory, 'take.glb');
  await motion(take);
  const { path } = await saveMotion(db, join(directory, 'previews'), packs, { data: readFileSync(take, 'base64'), pack, prompt: 'Walk', seed: 83 });
  const { pack: id } = db.prepare("SELECT pack FROM assets WHERE path = ?").get(path);
  const project = join(directory, 'Game', 'Game.uproject');
  mkdirSync(join(directory, 'Game'));
  writeFileSync(project, JSON.stringify({ EngineAssociation: '5.9' }));
  const plan = () => planFetch(db, [{ pack: id, path }], project);
  assert.match(plan().blockers.join(), /Set characterSkeleton/);
  writeFileSync(join(directory, 'Game', 'supplydrop.json'), JSON.stringify({ characterSkeleton: '/Game/Mannequin/SK_Mannequin' }));
  const { blockers, generated: [item] } = plan();
  assert.deepEqual(blockers, []);
  assert.equal(item.kind, 'animation');
  assert.equal(item.skeleton, '/Game/Mannequin/SK_Mannequin');
  mkdirSync(join(directory, 'Game', 'Content', item.to.replace('/Game/', '')), { recursive: true });
  assert.deepEqual(plan().blockers, ['Generated asset already imported. Normal fetch cannot overwrite it.']);
  const kept = planFetch(db, [{ pack: id, path }], project, 'inherit', undefined, { keepExisting: true });
  assert.deepEqual([kept.present, kept.conflicts, kept.blockers], [1, [], ['Everything here is already in the project']]);
});

test('generate.motion: takes stay to pick from, also after a restart, and saved ones outlive the motion', async t => {
  process.env.SUPPLYDROP_MESH_WORKER = fileURLToPath(new URL('./fake-mesh-worker.mjs', import.meta.url));
  const directory = folder(t);
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => db.close());
  const packs = customPacks(db, file);
  const { pack } = packs.create('Guard');
  const previews = `${file}.previews`;
  const open = () => { const meshes = meshJobs(db, previews, packs, {}); t.after(() => meshes.shutdown()); return meshes; };
  const meshes = open();
  await assert.rejects(meshes.motion({ action: 'new', prompt: 'Walk. Then run', duration: 4 }), /single sentence/);
  await assert.rejects(meshes.motion({ action: 'new', prompt: 'Walk', duration: 9 }), /2 to 6/);

  const { id } = await meshes.motion({ action: 'new', prompt: 'Walk slowly.', duration: 4, takes: 2 });
  await assert.rejects(meshes.motion({ action: 'run', id }), /until its takes are done/);
  await meshes.wait();
  await meshes.motion({ action: 'run', id, takes: 1 });
  await meshes.wait();
  const reopened = open();
  const [{ prompt, takes }] = reopened.drafts().motions;
  assert.equal(prompt, 'Walk slowly');
  assert.deepEqual(takes.map(({ seed }) => seed - takes[0].seed), [0, 1, 2], 'every take has its own seed');
  assert.deepEqual(takes.map(({ warnings }) => warnings.length), [0, 1, 0]);

  const { takes: [saved] } = await reopened.motion({ action: 'save', id, take: takes[0].id, pack });
  assert.equal(assetAt(db, pack, saved.saved.path, previews).metadata.generated.seed, takes[0].seed);
  await assert.rejects(reopened.motion({ action: 'save', id, take: takes[0].id, pack }), /already in a pack/);
  await reopened.motion({ action: 'delete', id });
  assert.deepEqual(reopened.drafts().motions, []);
  assert.equal(assetAt(db, pack, saved.saved.path, previews).kind, 'animation');
});

test('generate motion: the command waits for its takes and saves the best one to a pack', async t => {
  process.env.SUPPLYDROP_MESH_WORKER = fileURLToPath(new URL('./fake-mesh-worker.mjs', import.meta.url));
  const file = join(folder(t), 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => db.close());
  const packs = customPacks(db, file);
  packs.create('Guard');
  const meshes = meshJobs(db, `${file}.previews`, packs, {});
  t.after(() => meshes.shutdown());
  const api = async (port, route, body) => route === 'motions' ? { motion: await meshes.motion(body) }
    : route === 'custom-packs' ? { packs: packs.list() } : { ...meshes.list(), ...meshes.drafts() };
  await assert.rejects(motionCommand(['Walk slowly', '--pack', 'Elsewhere'], 4317, api), /No custom pack/);
  const { takes } = await motionCommand(['Walk slowly', '--takes', '2', '--pack', 'guard'], 4317, api);
  assert.deepEqual(takes.map(take => [take.warnings.length, Boolean(take.saved)]), [[0, true], [1, false]]);
});

test('generate.motion-progress: a take is there before the rest, survives a stop, and is not made twice after a restart', async t => {
  process.env.SUPPLYDROP_MESH_WORKER = fileURLToPath(new URL('./fake-mesh-worker.mjs', import.meta.url));
  const file = join(folder(t), 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => db.close());
  const open = () => { const meshes = meshJobs(db, `${file}.previews`, customPacks(db, file), {}); t.after(() => meshes.shutdown()); return meshes; };
  const takes = meshes => meshes.drafts().motions[0].takes;
  const firstTake = async meshes => {
    while (meshes.list().jobs[0].progress !== 'Waiting' || !takes(meshes).length) await sleep(20);
  };
  const meshes = open();
  const { id } = await meshes.motion({ action: 'new', prompt: 'wait after one', duration: 4, takes: 2 });
  await firstTake(meshes);
  const [load, generate, fit] = meshes.list().jobs[0].steps;
  assert.deepEqual([load.loads, generate.id, fit.id], ['kimodo', 'generate', 'fit']);
  assert.ok(load.endedAt && generate.startedAt && !generate.endedAt && !fit.startedAt);
  await meshes.shutdown();

  const next = open();
  next.resume();
  while (next.list().jobs[0].progress !== 'Waiting') await sleep(20);
  next.stop(next.list().jobs[0].id);
  await next.wait();
  assert.equal(takes(next).length, 1);
  assert.equal(next.list().jobs[0].steps.find(({ id }) => id === 'generate').usual, undefined);
  await next.motion({ action: 'delete', id });

  await next.motion({ action: 'new', prompt: 'Walk', duration: 4, takes: 2 });
  await next.wait();
  assert.equal(next.list().jobs[0].steps.find(({ id }) => id === 'generate').usual, undefined, 'a stopped job says nothing about the usual time');
  await next.motion({ action: 'new', prompt: 'Run', duration: 4, takes: 2 });
  await next.wait();
  assert.ok(next.list().jobs[0].steps.every(({ usual, endedAt }) => usual >= 0 && endedAt));
});

test('generate.motion-loop: a loop is made as one, and saved as one', async t => {
  process.env.SUPPLYDROP_MESH_WORKER = fileURLToPath(new URL('./fake-mesh-worker.mjs', import.meta.url));
  const directory = folder(t);
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => db.close());
  const packs = customPacks(db, file);
  const { pack } = packs.create('Guard');
  const meshes = meshJobs(db, `${file}.previews`, packs, {});
  t.after(() => meshes.shutdown());
  const { id } = await meshes.motion({ action: 'new', prompt: 'Loop', duration: 4, loop: true, takes: 1 });
  await meshes.wait();
  const [{ takes: [take], error }] = meshes.drafts().motions;
  assert.equal(error, undefined);
  const { takes: [{ saved }] } = await meshes.motion({ action: 'save', id, take: take.id, pack });
  assert.equal(assetAt(db, pack, saved.path, `${file}.previews`).metadata.generated.loop, true);
});

test('generate.motion: a failed or stopped motion stays and can go on', async t => {
  process.env.SUPPLYDROP_MESH_WORKER = fileURLToPath(new URL('./fake-mesh-worker.mjs', import.meta.url));
  const directory = folder(t);
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => db.close());
  const meshes = meshJobs(db, `${file}.previews`, customPacks(db, file), {});
  t.after(() => meshes.shutdown());
  await meshes.motion({ action: 'new', prompt: 'fail', duration: 2 });
  await meshes.wait();
  assert.match(meshes.drafts().motions[0].error, /Fake motion failure/);
  const { id } = await meshes.motion({ action: 'new', prompt: 'wait', duration: 2 });
  while (meshes.list().jobs[0].progress !== 'Waiting') await new Promise(done => setTimeout(done, 20));
  await assert.rejects(meshes.motion({ action: 'delete', id }), /Stop it first/);
  await meshes.draft({ action: 'new', kind: 'prop', prompt: 'A crate', size: 1, imageModel: 'flux2', check: false });
  await meshes.motion({ action: 'new', prompt: 'Queued behind both', duration: 2 });
  meshes.stop(meshes.list().jobs.find(job => job.motion === id).id);
  await meshes.wait();
  assert.deepEqual(meshes.list().jobs.slice(0, 3).map(job => job.state), ['done', 'done', 'stopped']);
  assert.equal(meshes.drafts().motions.find(motion => motion.id === id).error, undefined);
});
