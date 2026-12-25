import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Document, NodeIO } from '@gltf-transform/core';
import { socketsOf } from '../src/gear/sockets.js';

// Boxes as [size, middle], each one moving with the bone of its own number when there are bones: [name, where, parent].
async function model(t, boxes, bones = []) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const points = [], indices = [], joints = [], weights = [];
  boxes.forEach(([size, middle], bone) => {
    for (const [axis, side] of [0, 1, 2].flatMap(axis => [[axis, 1], [axis, -1]])) {
      const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
      const start = points.length / 3;
      for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
        const at = [0, 0, 0];
        at[axis] = side; at[u] = i / 4 - 1; at[v] = j / 4 - 1;
        points.push(...at.map((n, k) => middle[k] + n * size[k] / 2));
        joints.push(bone, 0, 0, 0);
        weights.push(1, 0, 0, 0);
        if (i < 8 && j < 8) indices.push(...[0, 9, 10, 0, 10, 1].map(step => start + i * 9 + j + step));
      }
    }
  });
  const accessor = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const part = doc.createPrimitive().setAttribute('POSITION', accessor('VEC3', new Float32Array(points))).setIndices(accessor('SCALAR', new Uint32Array(indices)));
  const node = doc.createNode('Mesh').setMesh(doc.createMesh().addPrimitive(part));
  const scene = doc.createScene().addChild(node);
  if (bones.length) {
    part.setAttribute('JOINTS_0', accessor('VEC4', new Uint16Array(joints))).setAttribute('WEIGHTS_0', accessor('VEC4', new Float32Array(weights)));
    const skin = doc.createSkin().setInverseBindMatrices(accessor('MAT4', new Float32Array(bones.flatMap(([, [x, y, z]]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1]))));
    for (const [name, where, parent] of bones) {
      const above = skin.listJoints().find(joint => joint.getName() === parent);
      const from = above?.getWorldTranslation() ?? [0, 0, 0];
      const joint = doc.createNode(name).setTranslation(where.map((n, k) => n - from[k]));
      skin.addJoint(joint);
      (above ?? scene).addChild(joint);
    }
    node.setSkin(skin);
  }
  const directory = mkdtempSync(join(tmpdir(), 'supplydrop-gear-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'model.glb');
  await new NodeIO().write(file, doc);
  return file;
}

const sword = [[[0.03, 0.2, 0.03], [0, 0.1, 0]], [[0.2, 0.03, 0.03], [0, 0.21, 0]], [[0.06, 0.7, 0.01], [0, 0.57, 0]]];

test('browse.adding-gear: a sword has a socket in its grip with the blade up, and hangs blade down on a hip and a back', async t => {
  const file = await model(t, sword);
  const sockets = await socketsOf(file, 'static-mesh', 'old-iron-sword_1');
  assert.deepEqual(sockets.map(({ name }) => name), ['Gear_hand', 'Gear_hip', 'Gear_back']);
  const [hand, hip] = sockets;
  assert.ok(hand.at[2] > 5 && hand.at[2] < 16, `held at ${hand.at[2]} cm`);
  assert.ok(hand.up[2] > 0.99);
  assert.ok(Math.abs(hand.out[0]) > 0.99, 'its edge looks out past the knuckles');
  assert.ok(hip.up[2] < -0.99);
});

test('browse.adding-gear: what an item is worn as goes by its name, and other props get no sockets', async t => {
  const file = await model(t, [[[0.3, 0.4, 0.15], [0, 0.2, 0]]]);
  const places = async name => (await socketsOf(file, 'static-mesh', name)).map(socket => socket.name);
  assert.deepEqual(await places('heater-wooden-shield-b-kite_1'), ['Gear_arm', 'Gear_back']);
  assert.deepEqual(await places('a-leather-backpack_1'), ['Gear_back']);
  assert.deepEqual(await places('iron-helmet_1'), ['Gear_head']);
  assert.deepEqual(await places('wooden-crate_1'), []);
  const [lantern] = await socketsOf(file, 'static-mesh', 'iron-lantern_1');
  assert.ok(Math.abs(lantern.at[2] - 39.4) < 0.1, 'a lantern hangs by its top');
  assert.ok(lantern.out[2] < -0.99, 'and down past the knuckles');
});

test('browse.adding-gear: a person and a creature get a socket on the bone each place moves with', async t => {
  const person = [['pelvis', [0, 0.95, 0]], ['spine_05', [0, 1.3, 0]], ['head', [0, 1.6, 0]],
    ...[['l', 1], ['r', -1]].flatMap(([side, x]) => [[`upperarm_${side}`, [x * 0.2, 1.45, 0]], [`lowerarm_${side}`, [x * 0.45, 1.45, 0]],
      [`hand_${side}`, [x * 0.7, 1.45, 0]], [`thigh_${side}`, [x * 0.1, 0.8, 0]]])];
  const at = (bones, size) => bones.map(([, where]) => [[size, size, size], where]);
  const worn = Object.fromEntries((await socketsOf(await model(t, at(person, 0.2), person), 'skeletal-mesh', 'guard')).map(s => [s.name, s]));
  assert.deepEqual(Object.keys(worn).sort(), ['Gear_arm_l', 'Gear_arm_r', 'Gear_back', 'Gear_hand_l', 'Gear_hand_r', 'Gear_head', 'Gear_hip_l', 'Gear_hip_r']);
  assert.equal(worn.Gear_hand_r.bone, 'hand_r');
  assert.ok(worn.Gear_back.out[1] < -0.99, 'a character faces +Y in Unreal, so its back looks the other way');
  assert.ok(worn.Gear_hip_l.out[0] > 0.99);
  assert.ok(Math.abs(worn.Gear_head.at[2] - 170) < 0.1);

  const wolf = [['Spine', [0, 0.6, 0]], ['Neck', [0, 0.7, 0.4], 'Spine'], ['Head', [0, 0.8, 0.6], 'Neck']];
  const places = await socketsOf(await model(t, at(wolf, 0.3), wolf), 'skeletal-mesh', 'wolf');
  assert.deepEqual(places.map(({ name, bone }) => `${name} ${bone}`).sort(), ['Gear_back Spine', 'Gear_head Head', 'Gear_mouth Head', 'Gear_neck Neck', 'Gear_side_l Spine', 'Gear_side_r Spine']);
  assert.ok(places.find(({ name }) => name === 'Gear_mouth').out[2] < -0.99);
});
