import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt, prune, textureCompress } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const exec = promisify(execFile);

// Unreal writes an infinite number as a bare `inf` (seen as a baked material's KHR_materials_ior), which isn't JSON, so
// the GLB's JSON chunk gets the largest float instead, which viewers clamp like infinity.
function finite(glb) {
  const json = glb.toString('utf8', 20, 20 + glb.readUInt32LE(12));
  if (!/":-?inf\b/.test(json)) return glb;
  const fixed = Buffer.from(json.replace(/(":-?)inf\b/g, (_, key) => `${key}3.4e38`));
  const chunk = Buffer.concat([fixed, Buffer.alloc((4 - fixed.length % 4) % 4, ' ')]);
  const rest = glb.subarray(20 + glb.readUInt32LE(12));
  const header = Buffer.alloc(20);
  glb.copy(header, 0, 0, 8);
  header.writeUInt32LE(20 + chunk.length + rest.length, 8);
  header.writeUInt32LE(chunk.length, 12);
  glb.copy(header, 16, 16, 20);
  return Buffer.concat([header, chunk, rest]);
}

let cachedIo;
async function gltfIo() {
  if (!cachedIo) {
    await MeshoptEncoder.ready;
    cachedIo = new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR)).registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  }
  return cachedIo;
}

async function gltf(input, change) {
  const io = await gltfIo();
  const doc = await io.readBinary(finite(await readFile(input)));
  await change(doc);
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  return { extension: '.glb', bytes: Buffer.from(await io.writeBinary(doc)) };
}

// Models drop their embedded images: the viewer dresses each mesh with its materials from the catalog, so a material
// shared by many meshes is stored once.
const model = input => gltf(input, async doc => {
  for (const texture of doc.getRoot().listTextures()) texture.dispose();
  // keepAttributes: with the images gone, prune would also drop the UVs the materials need.
  await doc.transform(prune({ keepAttributes: true }));
});

const material = input => gltf(input, doc => doc.transform(
  textureCompress({ encoder: sharp, targetFormat: 'webp', quality: 85, resize: [1024, 1024] })));

// Unreal writes 8-bit gray (with a palette that maps each value to itself), BGR or BGRA BMPs, bottom-up with rows
// padded to 4 bytes. Returns the pixels and the options sharp reads them with.
export function readBmp(bmp) {
  const offset = bmp.readUInt32LE(10), width = bmp.readInt32LE(18), height = bmp.readInt32LE(22), channels = bmp.readUInt16LE(28) / 8;
  const rows = Math.abs(height), row = width * channels, stride = (row + 3) & ~3;
  const pixels = Buffer.alloc(row * rows);
  for (let y = 0; y < rows; y++) {
    const start = offset + (height > 0 ? rows - 1 - y : y) * stride;
    bmp.copy(pixels, y * row, start, start + row);
  }
  for (let i = 0; channels > 1 && i < pixels.length; i += channels) {
    const blue = pixels[i];
    pixels[i] = pixels[i + 2];
    pixels[i + 2] = blue;
  }
  return [pixels, { raw: { width, height: rows, channels } }];
}

const fit = image => image.resize(1024, 1024, { fit: 'inside', withoutEnlargement: true });

// Resizing an image with alpha multiplies its color by alpha, which zeroes packed masks (ORM) whose alpha is not
// opacity, so color and alpha are resized apart; exact keeps the color under transparent pixels in the WebP.
async function texture(input) {
  const [source, options] = input.endsWith('.bmp') ? readBmp(await readFile(input)) : [input, {}];
  const open = () => sharp(source, { ...options, limitInputPixels: false });
  const { data, info } = await open().raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: info.channels };
  if (info.channels !== 4 && info.channels !== 2) return fit(sharp(data, { raw })).webp({ quality: 85 }).toBuffer();
  const alphaChannel = info.channels - 1;
  const resizePlane = async pick => {
    const out = await fit(pick(sharp(data, { raw }))).raw().toBuffer({ resolveWithObject: true });
    return [out.data, { raw: { width: out.info.width, height: out.info.height, channels: out.info.channels } }];
  };
  const [color, alpha] = await Promise.all([
    resizePlane(image => image.removeAlpha()),
    resizePlane(image => image.extractChannel(alphaChannel).toColourspace('b-w')),
  ]);
  return sharp(...color).joinChannel(...alpha).webp({ quality: 85, exact: true }).toBuffer();
}

// A generated mesh is rendered as a sheet of four views on a plain background, for its checks. Its front is the lower
// right one, shown alone and without the empty space around it.
export async function meshFront(input) {
  const { width, height } = await sharp(input).metadata();
  const [w, h] = [width >> 1, height >> 1];
  const { data, info } = await sharp(input).removeAlpha().extract({ left: w, top: h, width: w, height: h })
    .raw().toBuffer({ resolveWithObject: true });
  const background = { r: data[0], g: data[1], b: data[2] };
  const raw = { width: info.width, height: info.height, channels: info.channels };
  const trimmed = await sharp(data, { raw }).trim({ background }).raw().toBuffer({ resolveWithObject: true });
  return sharp(trimmed.data, { raw: { width: trimmed.info.width, height: trimmed.info.height, channels: trimmed.info.channels } })
    .resize(480, 480, { fit: 'contain', background })
    .extend({ top: 16, bottom: 16, left: 16, right: 16, background }).webp({ quality: 85 }).toBuffer();
}

/** Converts a PNG thumbnail to WebP q82 when it saves space. */
export async function previewWebp(bytes, { minBytes = 512 } = {}) {
  if (bytes.length < minBytes) return null;
  try {
    const out = await sharp(bytes).webp({ quality: 82 }).toBuffer();
    return out.length < bytes.length ? out : null;
  } catch {
    return null;
  }
}

async function convert(role, input, keepMaterials) {
  if (role === 'model' && keepMaterials) return material(input);
  if (role === 'model' || role === 'animation') return model(input);
  if (role === 'material') return material(input);
  if (role === 'mesh-front') return { extension: '.webp', bytes: await meshFront(input) };
  if (role === 'texture') return { extension: '.webp', bytes: await texture(input) };
  const { stdout } = await exec('ffmpeg', ['-v', 'error', '-i', input, '-c:a', 'libopus', '-b:a', '96k', '-f', 'ogg', '-'],
    { encoding: 'buffer', maxBuffer: 1 << 30 });
  return { extension: '.ogg', bytes: stdout };
}

// Compressing a large pack's models takes minutes of CPU, which on the main thread stalled renders, labels and the
// status for as long, so conversions run in a few worker threads shared by every import and folder scan.
const threads = 4;
const idle = [];
const queued = [];
let started = 0;

if (!isMainThread && workerData === 'convert-media') {
  parentPort.on('message', async ({ role, input, keepMaterials }) => {
    try { parentPort.postMessage(await convert(role, input, keepMaterials)); }
    catch (error) { parentPort.postMessage({ error: error.message }); }
  });
}

async function thread() {
  if (idle.length) return idle.pop();
  if (started < threads) {
    started++;
    return new Worker(new URL(import.meta.url), { workerData: 'convert-media' });
  }
  return new Promise(resolve => queued.push(resolve));
}

// Turns an exported preview file into what the page shows: compressed models and materials, 1024 px WebP textures and
// Opus audio.
export async function convertMedia(role, input, { keepMaterials = false } = {}) {
  const worker = await thread();
  worker.ref();
  let crashed = false;
  try {
    return await new Promise((resolve, reject) => {
      const fail = error => { crashed = true; reject(error); };
      worker.once('error', fail);
      worker.once('message', ({ error, extension, bytes }) => {
        worker.off('error', fail);
        if (error) reject(new Error(error));
        else resolve({ extension, bytes: Buffer.from(bytes) });
      });
      worker.postMessage({ role, input, keepMaterials });
    });
  } finally {
    if (crashed) started--;
    else {
      // An idle thread doesn't keep a finished CLI command running.
      worker.unref();
      const next = queued.shift();
      if (next) next(worker);
      else idle.push(worker);
    }
  }
}
