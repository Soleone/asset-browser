// Khronos Fox: convert centimetres to metres and isolate the walk and the blind test input.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { prune } from '@gltf-transform/functions';

const folder = process.argv[2];
const bytes = await readFile(join(folder, 'Fox.glb'));
assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
  '1ef5c0d05658caea339680fe581aa2c8302b3365');
const io = new NodeIO();
const doc = await io.readBinary(bytes);
const root = doc.getRoot();
const primitive = root.listMeshes()[0].listPrimitives()[0];
const skin = root.listSkins()[0];
const walk = root.listAnimations().find(a => a.getName() === 'Walk');
function removeAnimation(animation) {
  for (const channel of animation.listChannels()) channel.dispose();
  for (const sampler of animation.listSamplers()) sampler.dispose();
  animation.dispose();
}
for (const animation of root.listAnimations()) if (animation !== walk) removeAnimation(animation);
for (const node of root.listNodes()) node.setTranslation(node.getTranslation().map(v => v / 100));
const translations = new Set([primitive.getAttribute('POSITION')]);
for (const channel of walk.listChannels()) {
  if (channel.getTargetPath() === 'translation') translations.add(channel.getSampler().getOutput());
}
for (const accessor of translations) accessor.setArray(accessor.getArray().map(v => v / 100));
const binds = skin.getInverseBindMatrices();
binds.setArray(binds.getArray().map((v, i) => i % 16 >= 12 && i % 16 <= 14 ? v / 100 : v));
primitive.setMaterial(null);
async function save(name) {
  await doc.transform(prune({ keepLeaves: true }));
  await writeFile(join(folder, name), await io.writeBinary(doc), { flag: 'wx' });
}
await save('walk.glb');
removeAnimation(walk);
// A rigid root placeholder keeps glTF importers from dropping the armature.
assert.equal(skin.listJoints()[0].getName(), '_rootJoint');
primitive.getAttribute('JOINTS_0').getArray().fill(0);
const weights = primitive.getAttribute('WEIGHTS_0');
for (let i = 0; i < weights.getCount(); i++) weights.setElement(i, [1, 0, 0, 0]);
await save('blind.glb');
assert.equal(root.listAccessors().length, 5); // Position, UV, joint, weight, inverse bind only.
