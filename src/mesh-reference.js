import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { nativePath } from './windows.js';

const maxBytes = 16 * 1024 * 1024;
const flux = 'black-forest-labs/FLUX.2-klein-4B';
const invalid = 'Choose a readable PNG up to 16 MiB and 16 megapixels';

// A separate CLI invocation can pick a drawn take. Its receipt only applies to the exact bytes drawn.
export function referenceFile(path) {
  if (typeof path !== 'string' || !existsSync(nativePath(path))) throw new Error(`No image at ${path}`);
  const file = nativePath(path);
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error(invalid);
  const bytes = readFileSync(file);
  const receipt = file.replace(/\.png$/i, '.json');
  if (receipt !== file && existsSync(receipt)) {
    const info = statSync(receipt);
    if (info.isFile() && info.size < 65536) {
      try {
        const { model, seed, sha256 } = JSON.parse(readFileSync(receipt, 'utf8')) ?? {};
        if (sha256 === createHash('sha256').update(bytes).digest('hex')) {
          if (model === 'openai') return { bytes, imageOrigin: 'openai', imageModel: null };
          if (model === flux && Number.isSafeInteger(seed)) return { bytes, imageOrigin: 'local', imageSeed: seed, imageModel: flux };
        }
      } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    }
  }
  return { bytes, imageOrigin: 'supplied', imageModel: null };
}

export function reference({ image, imageData, imageOrigin, imageSeed }) {
  if (image !== undefined && imageData !== undefined) throw new Error('Choose just one reference');
  if (imageOrigin !== undefined && !['supplied', 'openai', 'local'].includes(imageOrigin)) throw new Error('Unknown image origin');
  if (imageSeed !== undefined && (!Number.isSafeInteger(imageSeed) || imageSeed < 0)) throw new Error('Invalid image seed');
  if (image === undefined && imageData === undefined) {
    // Without an image, the origin says who draws one.
    if (imageOrigin === 'supplied' || imageSeed !== undefined) throw new Error('Choose an image to go with its origin and seed');
    return { imageOrigin: imageOrigin ?? 'openai', imageModel: imageOrigin === 'local' ? flux : null };
  }
  let bytes;
  if (image !== undefined) {
    const source = referenceFile(image);
    bytes = source.bytes;
    imageOrigin ??= source.imageOrigin;
    if (source.imageOrigin === imageOrigin) imageSeed ??= source.imageSeed;
  } else {
    if (typeof imageData !== 'string' || imageData.length > 4 * Math.ceil(maxBytes / 3)) throw new Error(invalid);
    bytes = Buffer.from(imageData, 'base64');
    if (bytes.length > maxBytes || bytes.toString('base64') !== imageData) throw new Error(invalid);
  }
  return { bytes, imageOrigin: imageOrigin ?? 'supplied', imageSeed, imageModel: imageOrigin === 'local' ? flux : null };
}

export async function validateReference(bytes) {
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(invalid);
  const { default: sharp } = await import('sharp');
  try {
    // Decode pixels, not just the header. Never re-encode the reference used by the worker.
    await sharp(bytes, { limitInputPixels: 16_000_000, failOn: 'warning' }).raw().toBuffer();
  } catch (cause) { throw new Error(invalid, { cause }); }
}
