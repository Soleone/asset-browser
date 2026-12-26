// Read-only audit of a creature bake or the exported showcase library. See docs/generative-quality.md.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { MeshoptDecoder } from 'meshoptimizer';

const web = createRequire(new URL('../web/package.json', import.meta.url));
const { AnimationMixer, LoopOnce, MeshBasicMaterial, Vector3 } = web('three/src/Three.js');
const { GLTFLoader } = web('three/addons/loaders/GLTFLoader.js');
const source = process.argv[2];
if (!source) throw new Error('Usage: node scripts/creature-floor.mjs <showcase library folder | path/to/rigged.glb>');
// Skip browser image decoding. Keep the skin, transforms and animations as the viewer loads them.
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  .register(() => ({ name: 'SkipTextures', loadMaterial: () => Promise.resolve(new MeshBasicMaterial()) }));

function measure(scene, meshes, clip) {
  const mixer = new AnimationMixer(scene);
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  const point = new Vector3();
  let lowest = Infinity, worstFrame, worstMesh, worstVertex, below = 0, maxVertices = 0;
  // creature/bake.py exports 24 fps, including the end pose.
  for (let frame = 0; frame <= Math.round(clip.duration * 24); frame++) {
    mixer.setTime(frame / 24);
    scene.updateMatrixWorld(true);
    let count = 0;
    for (const mesh of meshes) {
      for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
        mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
        if (!Number.isFinite(point.y)) throw new Error(`Invalid surface in ${clip.name} at frame ${frame}`);
        if (point.y < -0.02) count++;
        if (point.y < lowest) {
          lowest = point.y;
          worstFrame = frame;
          worstMesh = mesh;
          worstVertex = i;
        }
      }
    }
    if (count) below++;
    maxVertices = Math.max(maxVertices, count);
  }
  mixer.stopAllAction();
  if (!worstMesh) throw new Error(`No skinned surface in ${clip.name}`);
  const { skinIndex, skinWeight } = worstMesh.geometry.attributes;
  const weights = [0, 1, 2, 3].map(k => skinWeight.getComponent(worstVertex, k));
  const weight = Math.max(...weights);
  const bone = worstMesh.skeleton.bones[skinIndex.getComponent(worstVertex, weights.indexOf(weight))];
  return { lowestMm: lowest * 1000, worstFrame, framesBelowMinus20mm: below,
    maxVerticesBelowMinus20mm: maxVertices, dominantBone: bone.name, weight };
}

async function audit(asset, file, clips) {
  const bytes = await readFile(file);
  const { scene, animations } = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '');
  const meshes = [];
  scene.traverse(node => {
    if (!node.isSkinnedMesh) return;
    if (node.geometry.attributes.weights_1) throw new Error(`More than four skin influences in ${asset}`);
    meshes.push(node);
  });
  if (!animations.length) throw new Error(`No clips in ${asset}`);
  for (const clip of animations) {
    const { lowest_mm, stretched } = clips[clip.name];
    console.log(JSON.stringify({ asset, clip: clip.name, reportedMm: lowest_mm, stretched,
      ...measure(scene, meshes, clip) }));
  }
}

await MeshoptDecoder.ready;
if (source.endsWith('.glb')) {
  const { clips } = JSON.parse(await readFile(source.replace(/\.glb$/, '.json'), 'utf8'));
  await audit(source, source, clips);
} else {
  const { assets } = JSON.parse(await readFile(join(source, 'catalog.json'), 'utf8'));
  for (const asset of assets) {
    const generated = asset.metadata.generated;
    if (generated?.kind !== 'creature') continue;
    const model = asset.media.find(item => item.role === 'model');
    await audit(asset.name, join(source, model.file), generated.clips);
  }
}
