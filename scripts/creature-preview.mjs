// Makes the grey model that shows what a build looks like from a finished creature of that build:
// node scripts/creature-preview.mjs wolf path/to/rigged.glb
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { joinPrimitives, meshopt, prune, resample, simplify, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { creatureBuilds, foxBodies } from '../src/drafts.js';

const [build, input] = process.argv.slice(2);
if (!creatureBuilds[build] || !input) throw new Error(`Give a build and a GLB. Builds: ${Object.keys(creatureBuilds).join(', ')}`);
const folder = fileURLToPath(new URL('../web/src/creature-previews/', import.meta.url));
const triangles = 5000;
// How it gets around. The first one a creature has is what the preview starts with.
const moves = ['Walk', 'Slither', 'Run', 'Dash', 'Fly'];

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(input);
const root = doc.getRoot();

for (const clip of root.listAnimations()) if (!moves.includes(clip.getName())) clip.dispose();
const clips = moves.filter(move => root.listAnimations().some(clip => clip.getName() === move));
if (!clips.length) throw new Error(`${input} has none of ${moves.join(', ')}`);

// Most bones only ever turn. A track that keeps a bone where it already rests says nothing, yet costs as much as the others.
const still = channel => {
  const rest = { translation: 'getTranslation', rotation: 'getRotation', scale: 'getScale' }[channel.getTargetPath()];
  const at = channel.getTargetNode()[rest]();
  return channel.getSampler().getOutput().getArray().every((value, i) => Math.abs(value - at[i % at.length]) < 1e-4);
};
for (const clip of root.listAnimations()) {
  for (const channel of clip.listChannels().filter(still)) {
    channel.getSampler().dispose();
    channel.dispose();
  }
}

const clay = doc.createMaterial('Clay').setBaseColorFactor([0.45, 0.45, 0.45, 1]).setMetallicFactor(0).setRoughnessFactor(0.75).setDoubleSided(true);
for (const mesh of root.listMeshes()) {
  for (const part of mesh.listPrimitives()) {
    part.setMaterial(clay);
    for (const name of part.listSemantics()) if (/^(TEXCOORD|TANGENT|COLOR)/.test(name)) part.setAttribute(name, null);
  }
  const parts = mesh.listPrimitives();
  if (parts.length > 1) {
    const whole = joinPrimitives(parts);
    for (const part of parts) part.dispose();
    mesh.addPrimitive(whole);
  }
}

// The viewer looks from the front, where most of an animal is hidden behind its head.
const scene = root.listScenes()[0];
const turned = doc.createNode('Turned').setRotation([0, Math.sin(Math.PI / 7), 0, Math.cos(Math.PI / 7)]);
for (const child of scene.listChildren()) turned.addChild(child);
scene.addChild(turned);

const now = root.listMeshes().flatMap(mesh => mesh.listPrimitives()).reduce((sum, part) => sum + part.getIndices().getCount() / 3, 0);
if (foxBodies.includes(creatureBuilds[build])) root.getAsset().copyright = 'Rig and animation based on the Khronos Fox by tomkranis, AsoboStudio and scurest, CC BY 4.0';
await doc.transform(prune(), weld(), simplify({ simplifier: MeshoptSimplifier, ratio: triangles / now, error: 0.03 }), resample(),
  prune(), meshopt({ encoder: MeshoptEncoder, level: 'high' }));
await io.write(`${folder}${build}.glb`, doc);

const index = `${folder}clips.json`;
const all = { ...JSON.parse(readFileSync(index, 'utf8')), [build]: clips };
writeFileSync(index, `${JSON.stringify(Object.fromEntries(Object.keys(all).sort().map(key => [key, all[key]])), null, 2)}\n`);
