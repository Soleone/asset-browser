import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt, prune } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const exec = promisify(execFile);
export const roles = ['model', 'animation', 'texture', 'audio'];

// Models drop their embedded images: the viewer binds each material's textures from the catalog, so a texture
// shared by many meshes is stored once.
async function model(input) {
  await MeshoptEncoder.ready;
  const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR)).registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.read(input);
  for (const texture of doc.getRoot().listTextures()) texture.dispose();
  await doc.transform(prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  return { extension: '.glb', bytes: Buffer.from(await io.writeBinary(doc)) };
}

// Turns an exported preview file into what the page shows: compressed models, 1024 px WebP textures and Opus audio.
export async function convertMedia(role, input) {
  if (role === 'model' || role === 'animation') return model(input);
  if (role === 'texture') {
    const bytes = await sharp(input, { limitInputPixels: false }).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 }).toBuffer();
    return { extension: '.webp', bytes };
  }
  const { stdout } = await exec('ffmpeg', ['-v', 'error', '-i', input, '-c:a', 'libopus', '-b:a', '96k', '-f', 'ogg', '-'],
    { encoding: 'buffer', maxBuffer: 1 << 30 });
  return { extension: '.ogg', bytes: stdout };
}
