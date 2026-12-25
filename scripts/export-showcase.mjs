// Writes the library the web demo shows: chosen generated assets from local catalogs, with smaller textures and without
// anything about the machine they were made on. The catalogs are only read.
//   node scripts/export-showcase.mjs <folder> live=/path/to/catalog.sqlite beasts=/other/catalog.sqlite
import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, extname, join } from 'node:path';
import { Logger, NodeIO, Verbosity } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { listTextureSlots, meshopt } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';
import { assetAt, describe, openCatalog } from '../src/catalog.js';
import { meshFront } from '../src/media.js';

const [out, ...catalogs] = process.argv.slice(2);
if (!out || !catalogs.length) throw new Error('Usage: export-showcase.mjs <folder> <name>=<catalog.sqlite>…');
const open = Object.fromEntries(catalogs.map(entry => {
  const [name, file] = entry.split('=');
  return [name, { db: openCatalog(file, { readOnly: true }), previews: `${file}.previews`, drafts: join(dirname(file), 'generated.drafts') }];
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
      .webp({ quality: color ? 72 : 60 }).toBuffer();
    if (image.length < texture.getImage().length) texture.setImage(image);
  }));
  return Buffer.from(await io.writeBinary(doc));
}

// What the mesh model built has far more triangles than the game mesh and no textures.
async function packed(file) {
  const doc = await io.read(file);
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'high' }));
  return Buffer.from(await io.writeBinary(doc));
}
const readers = { model: smaller };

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

const sources = picks.packs.flatMap(entry => chosen(entry).map(source => ({ pack: `generated/${entry.pack}`, source })));
const assets = [];
const queue = sources.entries();
await Promise.all(Array.from({ length: 8 }, async () => {
  for (const [i, { pack, source }] of queue) assets[i] = await record(pack, source);
}));
// How some of them were made, for the demo to replay. A take is named after its file: its picture has the same name.
async function example({ catalog, name, made }) {
  const at = sources.findIndex(({ source }) => source.name === name);
  const asset = assets[at];
  const prompt = sources[at].source.metadata.generated.prompt;
  const { folder, draft } = globSync(join(open[catalog].drafts, '*/draft.json'))
    .map(file => ({ folder: dirname(file), draft: JSON.parse(readFileSync(file, 'utf8')) }))
    .find(({ draft }) => draft.saved.some(({ path }) => path === asset.path) && draft.prompt === prompt);
  const picked = step => draft.takes[step].find(({ id }) => id === draft.pick[step]);
  const image = async take => ({ id: await named(join(folder, take.picture), 768), model: take.model, ...take.review && { review: pick(take.review, ['ok', 'reason']) } });
  const images = await Promise.all(draft.takes.image.map(image));
  const from = images[draft.takes.image.findIndex(({ id }) => id === draft.pick.image)].id;
  const cutout = { id: await named(join(folder, picked('cutout').picture), 768), from };
  const mesh = picked('mesh');
  const raw = await save(join(folder, mesh.scene), packed);
  const game = picked('finish');
  const finished = asset.media.find(({ role }) => role === 'model').file;
  const id = file => file.slice('files/'.length, -extname(file).length);
  await named(join(folder, game.picture), 256, id(finished), meshFront);
  return { id: id(finished), kind: draft.kind, prompt, style: draft.style, made, saved: { pack: asset.pack, path: asset.path },
    takes: { image: images, cutout: [cutout], mesh: [{ id: id(raw.file), from: cutout.id, model: mesh.model, quality: mesh.quality }],
      finish: [{ id: id(finished), from: id(raw.file), ...pick(game, ['triangles', 'sizeCm', 'clips']),
        ...game.review && { review: pick(game.review, ['ok', 'reason']) } }] } };
}

// Writes a picture as webp, named by its content unless it belongs to a file that already has a name.
async function named(file, size, name, read = readFile) {
  const bytes = await sharp(await read(file)).resize(size, size, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  name ??= createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  await writeFile(join(out, 'files', `${name}.webp`), bytes);
  return name;
}

// The sample game: assets in its places and inventory, and what some are for. Picks name them by how their names start.
const startingWith = start => {
  const found = assets.flatMap(({ name }, i) => name.startsWith(start) ? [i] : []);
  if (!found.length) throw new Error(`No asset in the demo is called ${start}`);
  return found;
};
function project({ name, groups, labels }) {
  return { name, labels: Object.fromEntries(Object.entries(labels).flatMap(([start, label]) => startingWith(start).map(i => [i, label]))),
    groups: groups.flatMap(({ id, label, names = [], parts = {} }) => {
      const within = Object.entries(parts).map(([part, starts]) => ({ id: `${id}/${part.toLowerCase().replace(/ /g, '-')}`, label: part,
        name: `${label} / ${part}`, assets: [...new Set(starts.flatMap(startingWith))] }));
      const all = new Set([...names.flatMap(startingWith), ...within.flatMap(part => part.assets)]);
      return [{ id, label, name: label, assets: [...all] }, ...within];
    }) };
}

const examples = await Promise.all(picks.examples.map(example));
await writeFile(join(out, 'catalog.json'), JSON.stringify({ assets, examples, project: project(picks.project) }));
const bytes = assets.flatMap(({ media }) => media).reduce((sum, entry) => sum + entry.bytes, 0);
console.log(`${assets.length} assets, ${(bytes / 1e6).toFixed(1)} MB of models and sounds`);
