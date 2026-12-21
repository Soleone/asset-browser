import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Logger, NodeIO, PropertyType } from '@gltf-transform/core';
import { prune } from '@gltf-transform/functions';
import { indexFolderGlb } from './folders.js';
import { publishTake } from './generate.js';

const mannequinBones = ['root', 'pelvis', 'spine_05', 'head', 'hand_l', 'hand_r', 'ball_l', 'ball_r'];

// Only the skeleton and its clip are kept, not the licensed body the generator previews them on.
async function clipOnly(bytes) {
  const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR));
  const doc = await io.readBinary(bytes).catch(() => { throw new Error('Expected a GLB file'); });
  const root = doc.getRoot();
  const bones = new Set(root.listSkins()[0]?.listJoints().map(joint => joint.getName()));
  if (!mannequinBones.every(bone => bones.has(bone))) throw new Error('Expected a motion on the UE5 mannequin skeleton');
  if (root.listAnimations().length !== 1) throw new Error('Expected a file with one motion');
  for (const mesh of root.listMeshes()) mesh.dispose();
  // Without this the body's vertices would stay in the file, unused.
  const { PRIMITIVE, PRIMITIVE_TARGET, MATERIAL, TEXTURE, ACCESSOR } = PropertyType;
  await doc.transform(prune({ propertyTypes: [PRIMITIVE, PRIMITIVE_TARGET, MATERIAL, TEXTURE, ACCESSOR] }));
  return io.writeBinary(doc);
}

// Saves a generated motion to a custom pack as an animation: a GLB with how it was made beside it.
export async function saveMotion(db, previews, packs, { data, pack: chosen, prompt, seed }) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Describe the motion');
  if (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) throw new Error('Expected a seed from 0 to 4294967295');
  const { directory, pack } = packs.target(chosen);
  const clip = await clipOnly(Buffer.from(data, 'base64'));
  const temporary = join(directory, `.${randomUUID()}.part`);
  let file;
  try {
    writeFileSync(temporary, clip, { flag: 'wx' });
    file = publishTake(directory, temporary, { kind: 'motion', prompt: prompt.trim(), seed, createdAt: new Date().toISOString() }, '.glb');
    await indexFolderGlb(db, previews, pack, file);
  } catch (error) {
    if (file) for (const path of [file, `${file}.json`]) rmSync(path, { force: true });
    throw error;
  } finally { rmSync(temporary, { force: true }); }
  return { pack, path: basename(file), file };
}
