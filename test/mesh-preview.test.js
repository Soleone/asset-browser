import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Document, NodeIO } from '@gltf-transform/core';
import { useUnrealBones } from '../src/mesh-preview.js';

test('preview.manny: a character keeps the pose it was fitted in, in metres and on Unreal bone axes', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'asset-browser-preview-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'character.glb');
  const doc = new Document();
  const buffer = doc.createBuffer();
  const h = Math.SQRT1_2;
  const thigh = doc.createNode('thigh_l').setTranslation([0, 10, 20]);
  const pelvis = doc.createNode('pelvis').setTranslation([0, 96, 2]).setRotation([-h, 0, 0, h]).addChild(thigh);
  const armature = doc.createNode('root').setScale([0.01, 0.01, 0.01]).addChild(pelvis);
  // A joint's inverse bind undoes its place: in centimetres, turned a quarter about X.
  const binds = new Float32Array([100, 0, 0, 0, 0, 0, 100, 0, 0, -100, 0, 0, 0, 2, -96, 1, 100, 0, 0, 0, 0, 0, 100, 0, 0, -100, 0, 0, 0, -8, -116, 1]);
  const skin = doc.createSkin().addJoint(pelvis).addJoint(thigh)
    .setInverseBindMatrices(doc.createAccessor().setType('MAT4').setArray(binds).setBuffer(buffer));
  const corners = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer);
  const mesh = doc.createMesh('Body').addPrimitive(doc.createPrimitive().setAttribute('POSITION', corners));
  armature.addChild(doc.createNode('Body').setMesh(mesh).setSkin(skin));
  doc.createScene().addChild(armature);
  await new NodeIO().write(file, doc);
  const place = joint => joint.getWorldTranslation();
  const before = [pelvis, thigh].map(place);
  await useUnrealBones(file);
  const [fixed] = (await new NodeIO().read(file)).getRoot().listSkins();
  const near = (a, b) => a.forEach((value, i) => assert.ok(Math.abs(value - b[i]) < 1e-6, `${a} is not ${b}`));
  fixed.listJoints().forEach((joint, i) => {
    near(place(joint), before[i]);
    const bind = fixed.getInverseBindMatrices().getElement(i, []);
    near(bind.slice(12, 15), before[i].map(value => -value));
    near(joint.getWorldRotation(), [0, 0, 0, 1]);
  });
});
