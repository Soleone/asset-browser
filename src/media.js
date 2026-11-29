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
  // keepAttributes: with the images gone, prune would also drop the UVs the viewer needs to bind them again.
  await doc.transform(prune({ keepAttributes: true }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  return { extension: '.glb', bytes: Buffer.from(await io.writeBinary(doc)) };
}

const fit = image => image.resize(1024, 1024, { fit: 'inside', withoutEnlargement: true });

// Resizing an image with alpha multiplies its color by alpha, which zeroes packed masks (ORM) whose alpha is not
// opacity, so color and alpha are resized apart; exact keeps the color under transparent pixels in the WebP.
async function texture(input) {
  const open = () => sharp(input, { limitInputPixels: false });
  const plane = async pick => {
    const { data, info } = await pick(open()).raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
    const raw = { width: info.width, height: info.height, channels: info.channels };
    const out = await fit(sharp(data, { raw })).raw().toBuffer({ resolveWithObject: true });
    return [out.data, { raw: { width: out.info.width, height: out.info.height, channels: out.info.channels } }];
  };
  if (!(await open().metadata()).hasAlpha) return fit(open()).webp({ quality: 85 }).toBuffer();
  const [color, alpha] = await Promise.all([plane(image => image.removeAlpha()), plane(image => image.extractChannel(3).toColourspace('b-w'))]);
  return sharp(...color).joinChannel(...alpha).webp({ quality: 85, exact: true }).toBuffer();
}

// Turns an exported preview file into what the page shows: compressed models, 1024 px WebP textures and Opus audio.
export async function convertMedia(role, input) {
  if (role === 'model' || role === 'animation') return model(input);
  if (role === 'texture') return { extension: '.webp', bytes: await texture(input) };
  const { stdout } = await exec('ffmpeg', ['-v', 'error', '-i', input, '-c:a', 'libopus', '-b:a', '96k', '-f', 'ogg', '-'],
    { encoding: 'buffer', maxBuffer: 1 << 30 });
  return { extension: '.ogg', bytes: stdout };
}
