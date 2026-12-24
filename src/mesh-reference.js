import { existsSync, readFileSync, statSync } from 'node:fs';
import { nativePath } from './windows.js';

const maxBytes = 16 * 1024 * 1024;
const invalid = 'Choose a readable PNG up to 16 MiB and 16 megapixels';

// A picture someone brings along, read by the command that names it: the server may not see that path.
export function readPicture(path) {
  if (!existsSync(nativePath(path))) throw new Error(`No image at ${path}`);
  const stat = statSync(nativePath(path));
  if (!stat.isFile() || stat.size > maxBytes) throw new Error(invalid);
  return readFileSync(nativePath(path)).toString('base64');
}

export async function uploadedPicture(imageData) {
  if (typeof imageData !== 'string' || imageData.length > 4 * Math.ceil(maxBytes / 3)) throw new Error(invalid);
  const bytes = Buffer.from(imageData, 'base64');
  if (bytes.length > maxBytes || bytes.toString('base64') !== imageData || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(invalid);
  const { default: sharp } = await import('sharp');
  // Decode pixels, not just the header. Never re-encode the picture the mesh is built from.
  try { await sharp(bytes, { limitInputPixels: 16_000_000, failOn: 'warning' }).raw().toBuffer(); }
  catch (cause) { throw new Error(invalid, { cause }); }
  return bytes;
}

export async function uploadedCutout(imageData) {
  const bytes = await uploadedPicture(imageData);
  const { default: sharp } = await import('sharp');
  if ((await sharp(bytes).stats()).isOpaque) throw new Error('Choose a PNG with a transparent background');
  return bytes;
}
