// Writes the library the web demo shows: chosen generated assets from local catalogs, with smaller textures and without
// anything about the machine they were made on. The catalogs are only read.
//   node scripts/export-showcase.mjs <folder> live=/path/to/catalog.sqlite beasts=/other/catalog.sqlite
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join } from 'node:path';
import { Logger, NodeIO, Verbosity } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { listTextureSlots } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';
import { assetAt, describe, openCatalog } from '../src/catalog.js';
import { meshFront } from '../src/media.js';

const [out, ...catalogs] = process.argv.slice(2);
if (!out || !catalogs.length) throw new Error('Usage: export-showcase.mjs <folder> <name>=<catalog.sqlite>…');
const open = Object.fromEntries(catalogs.map(entry => {
  const [name, file] = entry.split('=');
  return [name, { db: openCatalog(file, { readOnly: true }), previews: `${file}.previews` }];
}));
const picks = JSON.parse(await readFile(new URL('showcase-picks.json', import.meta.url), 'utf8'));

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
const io = new NodeIO().setLogger(new Logger(Verbosity.ERROR)).registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

// The color map keeps its size, since that is what people look at. The others are fine at half of it.
async function smaller(file) {
  const doc = await io.read(file);
  await Promise.all(doc.getRoot().listTextures().map(async texture => {
    const color = listTextureSlots(texture).includes('baseColorTexture');
    const image = await sharp(texture.getImage()).resize(color ? 1024 : 512, null, { withoutEnlargement: true })
      .webp({ quality: color ? 78 : 65 }).toBuffer();
    if (image.length < texture.getImage().length) texture.setImage(image);
  }));
  return Buffer.from(await io.writeBinary(doc));
}

// The viewer doesn't follow a clip that travels, so a walk would leave the picture. Here it walks on the spot.
async function onTheSpot(file) {
  const doc = await io.read(file);
  for (const animation of doc.getRoot().listAnimations()) {
    for (const channel of animation.listChannels()) {
      if (channel.getTargetNode().getName() === 'root' && channel.getTargetPath() === 'translation') channel.dispose();
    }
  }
  return Buffer.from(await io.writeBinary(doc));
}
const readers = { model: smaller, animation: onTheSpot };

await mkdir(join(out, 'files'), { recursive: true });
async function save(file, read = readFile) {
  const bytes = await read(file);
  const name = `${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}${extname(file)}`;
  await writeFile(join(out, 'files', name), bytes);
  return { file: `files/${name}`, bytes: bytes.length };
}

// Meshes made before the app kept only the front view have a sheet of four.
const front = async file => (await sharp(file).metadata()).width === 1024 ? meshFront(file) : readFile(file);

// The app has no picture of a clip until it is rendered, so the demo brings its own.
function pictures({ name, previews }) {
  const own = fileURLToPath(new URL(`showcase-pictures/${name}.webp`, import.meta.url));
  return existsSync(own) ? [own] : previews;
}

// What the asset panel shows of how something was made. Paths, ids and measurements of the run stay here.
const told = ['kind', 'prompt', 'style', 'seed', 'duration', 'imageOrigin', 'imageModel', 'imageSeed', 'model', 'clips', 'credit', 'createdAt'];
const toldOfMesh = ['seed', 'triangles', 'sourceTriangles', 'quality'];
const pick = (from, keys) => Object.fromEntries(keys.filter(key => from[key] !== undefined).map(key => [key, from[key]]));

async function record(pack, source) {
  const { sizeCm, durationSeconds, previewRig, generated } = source.metadata;
  const made = { ...pick(generated, told), ...generated.delivery && { delivery: pick(generated.delivery, toldOfMesh) } };
  const shown = { ...source, pack, metadata: { sizeCm, durationSeconds, prompt: generated.prompt } };
  for (const key of Object.keys(shown.metadata)) if (shown.metadata[key] === undefined) delete shown.metadata[key];
  const { facts, text } = describe(shown);
  return { pack, path: source.path, name: source.name, kind: source.kind,
    metadata: { ...pick(source.metadata, ['sizeCm', 'durationSeconds', 'previewRig']), file: `${pack}/${source.path}`, generated: made },
    facts: facts.filter(([label]) => label !== 'Prompt'), text,
    rig: previewRig === 'manny' || generated.kind === 'motion' ? 'ue5' : null,
    previews: await Promise.all(pictures(source).map(async file => (await save(file, front)).file)),
    media: await Promise.all(source.media.map(async ({ role, file }) => ({ role, ...await save(file, readers[role]) }))) };
}

function chosen({ catalog, from, only, except = [], onePerPrompt }) {
  const { db, previews } = open[catalog];
  const prompts = new Set();
  return from.flatMap(folder => db.prepare("SELECT pack, path, name FROM assets WHERE pack LIKE '%/' || ? ORDER BY name").all(folder)
    .filter(({ name }) => !except.includes(name) && (!only || only.includes(name) || only.includes(`${folder}/${name}`)))
    .map(({ pack, path }) => assetAt(db, pack, path, previews))
    .filter(({ metadata: { generated } }) => !onePerPrompt || !prompts.has(generated.prompt) && prompts.add(generated.prompt)));
}

const sources = picks.flatMap(entry => chosen(entry).map(source => ({ pack: `generated/${entry.pack}`, source })));
const assets = [];
const queue = sources.entries();
await Promise.all(Array.from({ length: 8 }, async () => {
  for (const [i, { pack, source }] of queue) assets[i] = await record(pack, source);
}));
await writeFile(join(out, 'catalog.json'), JSON.stringify({ assets }));
const bytes = assets.flatMap(({ media }) => media).reduce((sum, entry) => sum + entry.bytes, 0);
console.log(`${assets.length} assets, ${(bytes / 1e6).toFixed(1)} MB of models and sounds`);
