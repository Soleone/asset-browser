// Combine one matched catalog mesh/clip pair without touching either source.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { copyToDocument, dequantize, prune, unpartition } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';

const [model, clip, output] = process.argv.slice(2);
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(model);
const motion = await io.read(clip);
const root = doc.getRoot();
const [skin] = root.listSkins();
const [source] = motion.getRoot().listSkins();
const joints = skin.listJoints();
const targets = new Map(joints.map(j => [j.getName(), j]));
assert.equal(targets.size, joints.length);
assert.equal(source.listJoints().length, joints.length);

// Meshopt folds position scale and offset into each inverse bind. Bake them
// into positions before Blender interprets the matrices as joint rest poses.
function multiply(a, b) {
  return a.map((_, i) => [0, 1, 2, 3].reduce((s, k) => s + a[i % 4 + 4 * k] * b[i - i % 4 + k], 0));
}
function check(a, b, label) {
  assert(a.every((x, i) => Math.abs(x - b[i]) < 1e-5), label);
}
const binds = skin.getInverseBindMatrices();
const decode = multiply(joints[0].getWorldMatrix(), binds.getElement(0, []));
for (const [i, joint] of source.listJoints().entries()) {
  const target = targets.get(joint.getName());
  assert.equal(target.getParentNode()?.getName(), joint.getParentNode()?.getName());
  check(target.getWorldMatrix(), joint.getWorldMatrix(), joint.getName());
  const bind = source.getInverseBindMatrices().getElement(i, []);
  const index = joints.indexOf(target);
  check(binds.getElement(index, []), multiply(bind, decode), joint.getName());
  binds.setElement(index, bind);
}
for (const material of root.listMaterials()) material.dispose();
for (const ext of root.listExtensionsUsed()) if (ext.extensionName === 'EXT_meshopt_compression') ext.dispose();
await doc.transform(dequantize());
const positions = new Set(root.listMeshes().flatMap(m => m.listPrimitives().map(p => p.getAttribute('POSITION'))));
for (const pos of positions) {
  for (let i = 0; i < pos.getCount(); i++) {
    const [x, y, z] = pos.getElement(i, []);
    pos.setElement(i, [0, 1, 2].map(k => decode[k] * x + decode[k + 4] * y + decode[k + 8] * z + decode[k + 12]));
  }
}
const [animation] = motion.getRoot().listAnimations();
const copies = copyToDocument(doc, motion, [animation]);
const copy = copies.get(animation);
for (const channel of copy.listChannels()) {
  const target = targets.get(channel.getTargetNode().getName());
  assert(target);
  channel.setTargetNode(target);
}
for (const node of motion.getRoot().listNodes()) copies.get(node)?.dispose();
await doc.transform(prune(), unpartition());
await writeFile(output, await io.writeBinary(doc), { flag: 'wx' });
