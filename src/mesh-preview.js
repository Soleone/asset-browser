import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

// Blender's FBX import yields centimetres and different local bone axes. The mesh positions
// are already metres. Keep its weights, but use the catalog animation's rest transforms and
// inverse binds in the original joint order. No animation or mannequin geometry is copied.
export async function matchMannequin(file, clip) {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const doc = await io.read(file);
  const template = (await io.read(clip)).getRoot().listSkins()[0];
  const joints = template?.listJoints() ?? [];
  const byName = new Map(joints.map((bone, i) => [bone.getName(), i]));
  const root = doc.getRoot();
  const [skin] = root.listSkins();
  const model = root.listNodes().find(n => n.getMesh() && n.getSkin());
  const armature = model?.getParentNode();
  if (!skin || !template?.getInverseBindMatrices() || armature?.getName() !== 'root' || !byName.has('pelvis')) {
    throw new Error('Expected a generated character and a UE5 mannequin animation');
  }
  for (const [i, joint] of skin.listJoints().entries()) {
    const index = byName.get(joint.getName());
    const from = joints[index];
    if (!from || from.getParentNode()?.getName() !== joint.getParentNode()?.getName()) {
      throw new Error(`Incompatible mannequin joint: ${joint.getName()}`);
    }
    joint.setMatrix(from.getMatrix());
    skin.getInverseBindMatrices().setElement(i, template.getInverseBindMatrices().getElement(index, []));
  }
  armature.setMatrix(joints[byName.get('root')].getMatrix());
  armature.removeChild(model);
  root.listScenes()[0].addChild(model);
  model.setScale([1, 1, 1]);
  await io.write(file, doc);
}
