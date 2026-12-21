import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Document, NodeIO } from '@gltf-transform/core';
import { assetAt, openCatalog, scene } from '../src/catalog.js';
import { customPacks } from '../src/custom-packs.js';
import { scanFolders } from '../src/folders.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function folder(t) {
  const directory = mkdtempSync(join(tmpdir(), 'asset-browser-motion-'));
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
