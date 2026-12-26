// Read-only audit of the exported showcase library. See docs/generative-quality.md.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { MeshoptDecoder } from 'meshoptimizer';

const web = createRequire(new URL('../web/package.json', import.meta.url));
const { AnimationMixer, LoopOnce, MeshBasicMaterial, Vector3 } = web('three/src/Three.js');
const { GLTFLoader } = web('three/addons/loaders/GLTFLoader.js');
const folder = process.argv[2];
if (!folder) throw new Error('Usage: node scripts/creature-floor.mjs <showcase library folder>');
const { assets } = JSON.parse(await readFile(join(folder, 'catalog.json'), 'utf8'));
// Skip browser image decoding. Keep the skin, transforms and animations as the viewer loads them.
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  .register(() => ({ name: 'SkipTextures', loadMaterial: () => Promise.resolve(new MeshBasicMaterial()) }));

function measure(scene, meshes, clip) {
  const mixer = new AnimationMixer(scene);
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  const point = new Vector3();
  let lowest = Infinity, worstFrame, below = 0;
  // creature/bake.py exports 24 fps, including the end pose.
  for (let frame = 0; frame <= Math.round(clip.duration * 24); frame++) {
    mixer.setTime(frame / 24);
    scene.updateMatrixWorld(true);
    let low = Infinity;
    for (const mesh of meshes) {
      for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
        mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
        low = Math.min(low, point.y);
      }
    }
    if (!Number.isFinite(low)) throw new Error(`No valid surface in ${clip.name} at frame ${frame}`);
    if (low < -0.02) below++;
    if (low < lowest) {
      lowest = low;
      worstFrame = frame;
    }
  }
  mixer.stopAllAction();
  return { lowestMm: lowest * 1000, worstFrame, framesBelowMinus20mm: below };
}

await MeshoptDecoder.ready;
for (const asset of assets) {
  const generated = asset.metadata.generated;
  if (generated?.kind !== 'creature') continue;
  const model = asset.media.find(item => item.role === 'model');
  const bytes = await readFile(join(folder, model.file));
  const { scene, animations } = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '');
  const meshes = [];
  scene.traverse(node => {
    if (!node.isSkinnedMesh) return;
    if (node.geometry.attributes.weights_1) throw new Error(`More than four skin influences in ${asset.name}`);
    meshes.push(node);
  });
  if (!animations.length) throw new Error(`No clips in ${asset.name}`);
  for (const clip of animations) {
    const { lowest_mm, stretched } = generated.clips[clip.name];
    console.log(JSON.stringify({ asset: asset.name, clip: clip.name, reportedMm: lowest_mm, stretched,
      ...measure(scene, meshes, clip) }));
  }
}
