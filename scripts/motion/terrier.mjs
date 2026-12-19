// Manual landmarks on the frozen M13 mesh, glTF metres (height Y, forward Z).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { Matrix4, Quaternion, Vector3 } = createRequire(new URL('../../web/package.json', import.meta.url))('three');

export function fitTerrier(root, skin, primitive) {
  const fore = x => [[x,.24,.185], [x,.13,.177], [x,.038,.20]];
  const hind = x => [[x,.244,-.19], [x,.137,-.143], [x,.075,-.217], [x,.022,-.198]];
  const target = [[0,0,0], [0,0,0], [0,.211,-.175], [0,.278,-.14], [0,.275,.032],
    [0,.284,.213], [0,.365,.311], ...fore(-.065), ...fore(.065),
    [0,.265,-.245], [0,.338,-.332], [0,.425,-.36], ...hind(.065), ...hind(-.065)]
    .map(p => new Vector3(...p));
  const joints = skin.listJoints();
  const old = joints.map(j => new Vector3(...j.getWorldTranslation()));
  const hip = joints[2];
  const oldHip = new Vector3(...hip.getTranslation());
  const scale = target[2].y / old[2].y;
  for (const [i, joint] of joints.entries()) {
    const parent = new Matrix4().fromArray(joint.getParentNode().getWorldMatrix());
    joint.setTranslation(target[i].clone().applyMatrix4(parent.invert()).toArray());
    const world = new Matrix4().fromArray(joint.getWorldMatrix());
    skin.getInverseBindMatrices().setElement(i, world.invert().toArray());
  }
  for (const channel of root.listAnimations().flatMap(a => a.listChannels())) {
    if (channel.getTargetPath() !== 'translation') continue;
    assert.equal(channel.getTargetNode(), hip);
    const positions = channel.getSampler().getOutput();
    const center = new Vector3(...hip.getTranslation());
    for (let i = 0; i < positions.getCount(); i++) {
      const delta = new Vector3(...positions.getElement(i, [])).sub(oldHip);
      positions.setElement(i, delta.multiplyScalar(scale).add(center).toArray());
    }
  }

  // Fit a transfer cage, not the test mesh. Map each weighted segment onto its
  // new direction and length, retaining more width than a uniform height fit.
  const maps = joints.map((joint, i) => {
    const next = joints.indexOf(joint.listChildren()[0]);
    const q = new Quaternion();
    const axis = new Vector3();
    let stretch = .72;
    if (next >= 0 && old[i].distanceTo(old[next]) > 1e-5) {
      axis.subVectors(old[next], old[i]);
      const to = target[next].clone().sub(target[i]);
      stretch = to.length() / axis.length();
      q.setFromUnitVectors(axis.normalize(), to.normalize());
    }
    return p => {
      const v = p.clone().sub(old[i]);
      const along = v.dot(axis);
      return v.multiplyScalar(.72).addScaledVector(axis, along * (stretch - .72)).applyQuaternion(q).add(target[i]);
    };
  });
  const vertices = primitive.getAttribute('POSITION');
  for (let i = 0; i < vertices.getCount(); i++) {
    const p = new Vector3(...vertices.getElement(i, []));
    const indices = primitive.getAttribute('JOINTS_0').getElement(i, []);
    const weights = primitive.getAttribute('WEIGHTS_0').getElement(i, []);
    const fitted = new Vector3();
    indices.forEach((j, k) => fitted.addScaledVector(maps[j](p), weights[k]));
    vertices.setElement(i, fitted.toArray());
  }
}
