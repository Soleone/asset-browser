// Blender's FBX import turns every bone but the root by the same quarter turn about X, and measures in centimetres
// while the mesh is already in metres. Undoing both gives Unreal's bone axes, so mannequin animations play on the
// character. It keeps the pose the character was bound in, which rig.py fits to its own limbs.
const unrealAxes = ([x, y, z]) => [x, z, -y];
const unturned = ([x, y, z, w]) => [x + w, y + z, z - y, w - x].map(n => n * Math.SQRT1_2);
const toMetres = v => v.map(n => n / 100);

export async function useUnrealBones(file) {
  const { NodeIO } = await import('@gltf-transform/core');
  const io = new NodeIO();
  const doc = await io.read(file);
  const root = doc.getRoot();
  const [skin] = root.listSkins();
  const model = root.listNodes().find(n => n.getMesh() && n.getSkin());
  const armature = model?.getParentNode();
  const joints = skin?.listJoints() ?? [];
  if (armature?.getName() !== 'root' || !joints.some(joint => joint.getName() === 'pelvis')) {
    throw new Error('Expected a generated character on the UE5 mannequin skeleton');
  }
  const binds = skin.getInverseBindMatrices();
  for (const [i, joint] of joints.entries()) {
    const [move, turn] = [joint.getTranslation(), joint.getRotation()];
    if (joint.getParentNode() === armature) joint.setTranslation(toMetres(move)).setRotation(unturned(turn));
    else joint.setTranslation(toMetres(unrealAxes(move))).setRotation([...unrealAxes(turn), turn[3]]);
    const bind = binds.getElement(i, []);
    binds.setElement(i, [0, 4, 8, 12].flatMap(column => [...toMetres(unrealAxes(bind.slice(column, column + 3))), bind[column + 3]]));
  }
  armature.setScale([1, 1, 1]);
  armature.removeChild(model);
  root.listScenes()[0].addChild(model);
  model.setScale([1, 1, 1]);
  await io.write(file, doc);
}
