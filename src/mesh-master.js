import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nativePath } from './windows.js';

// The triangles a build or an export can have; the first number is also what a build gets by default.
export const triangleLimits = { prop: [5000, 75000], character: [30000, 120000], creature: [20000, 120000] };

const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const remove = dir => rmSync(dir, { recursive: true, force: true });
const key = ({ requestedTriangles, route }) => `v1-${route}-${requestedTriangles}`;

function copy(source, dest, knownDigest) {
  copyFileSync(source, dest, constants.COPYFILE_EXCL);
  const digest = knownDigest ?? hash(source);
  if (!lstatSync(dest).size || hash(dest) !== digest) throw new Error('Mesh copy failed verification');
  return digest;
}

function cache(dir, fbx, delivery) {
  const temp = mkdtempSync(join(dir, '.export-'));
  try {
    const sha256 = copy(fbx, join(temp, 'mesh'));
    writeFileSync(join(temp, 'delivery.json'), JSON.stringify({ ...delivery, sha256 }));
    renameSync(temp, join(dir, key(delivery)));
    return { ...delivery, sha256 };
  } finally { remove(temp); }
}

export function saveMaster(root, files, metadata) {
  mkdirSync(root, { recursive: true });
  if (!lstatSync(root).isDirectory()) throw new Error('Invalid master store');
  const id = randomUUID();
  const dir = join(root, id);
  const temp = mkdtempSync(join(root, '.save-'));
  try {
    const sha256 = copy(files.master, join(temp, 'inputs'));
    metadata.master = { id, sha256, bytes: lstatSync(files.master).size };
    metadata.delivery = cache(temp, files.fbx, metadata.delivery);
    renameSync(temp, dir);
    return () => remove(dir);
  } finally { remove(temp); }
}

function locate(db, packs, { pack, path }) {
  if (typeof path !== 'string' || !/^[^/\\:\0]+\.glb$/.test(path)) throw new Error('Choose a generated GLB');
  const file = join(packs.target(pack).directory, path);
  const row = db.prepare('SELECT source FROM assets WHERE pack=? AND path=?').get(pack, path);
  const source = row && JSON.parse(row.source);
  if (!source?.generated || resolve(nativePath(source.file)) !== file || !lstatSync(file).isFile()) throw new Error('Choose a generated mesh in this pack');
  const sidecar = `${file}.json`;
  const fbx = file.slice(0, -4) + '.fbx';
  if (![sidecar, fbx].every(p => lstatSync(p).isFile())) throw new Error('Invalid generated mesh files');
  const meta = json(sidecar);
  const id = meta.master?.id;
  if (id && (!/^[a-f0-9-]{36}$/.test(id) || id !== source.generated.master?.id)) throw new Error('Master ID changed; rescan the pack');
  if (!Object.hasOwn(triangleLimits, meta.kind) || meta.kind !== source.generated.kind) throw new Error('Mesh kind changed; rescan the pack');
  const dir = id && join(packs.masterRoot, id);
  const available = Boolean(dir && lstatSync(packs.masterRoot, { throwIfNoEntry: false })?.isDirectory()
    && lstatSync(dir, { throwIfNoEntry: false })?.isDirectory());
  return { dir, available, meta, file, sidecar, fbx, receiptHash: hash(sidecar) };
}

// The working files a skin is painted on.
export function skinSource(db, packs, asset) {
  const { file, meta, dir, available } = locate(db, packs, asset);
  if (!available) throw new Error('The working files of this mesh were removed, so it can get no skins');
  if (meta.model !== 'microsoft/TRELLIS.2-4B') throw new Error('Only meshes made by TRELLIS.2 can get skins');
  return { file, meta, inputs: join(dir, 'inputs') };
}

export function previewSource(db, packs, job) {
  const { file, fbx, meta, dir, available } = locate(db, packs, job);
  if (meta.kind !== 'character' || !available || existsSync(join(dir, 'pending')) || hash(fbx) !== meta.delivery?.sha256) {
    throw new Error('Choose a verified character delivery with its retained master');
  }
  return { file, fbx, sha256: meta.delivery.sha256 };
}

// The GLB is always the original lightweight preview. Only switch the active delivery and its receipt.
function switchDelivery(db, job, asset, mesh, delivery, currentFbxHash) {
  const { fbx, sidecar, meta } = asset;
  const pending = join(asset.dir, 'pending');
  const next = `${fbx}.${job.id}`;
  const receipt = `${sidecar}.${job.id}`;
  db.exec('BEGIN IMMEDIATE');
  let staged = false;
  try {
    const fbxHash = currentFbxHash ?? hash(fbx);
    if (fbxHash !== meta.delivery.sha256 || hash(sidecar) !== asset.receiptHash) throw new Error('Delivery changed during export');
    if (copy(mesh, next, delivery.sha256) !== delivery.sha256) throw new Error('Cached delivery checksum mismatch');
    writeFileSync(receipt, JSON.stringify({ ...meta, delivery }, null, 2) + '\n', { flag: 'wx' });
    mkdirSync(pending);
    staged = true;
    copy(fbx, join(pending, 'old'), fbxHash);
    copy(sidecar, join(pending, 'receipt'), asset.receiptHash);
    writeFileSync(join(pending, 'hashes'), JSON.stringify({ before: meta.delivery.sha256, after: delivery.sha256 }));
    renameSync(join(pending, 'hashes'), join(pending, 'ready'));
    renameSync(next, fbx);
    renameSync(receipt, sidecar);
    const result = db.prepare("UPDATE assets SET source=json_set(source,'$.generated.delivery',json(?)) WHERE pack=? AND path=?").run(JSON.stringify(delivery), job.pack, job.path);
    if (!result.changes) throw new Error('Mesh no longer indexed');
    db.exec('COMMIT');
    remove(pending);
  } catch (error) {
    if (!db.isTransaction) throw error;
    try { if (staged) recover(asset); }
    finally { db.exec('ROLLBACK'); }
    throw error;
  } finally {
    rmSync(next, { force: true });
    rmSync(receipt, { force: true });
  }
}

function recover({ fbx, sidecar, dir }) {
  const pending = join(dir, 'pending');
  if (!lstatSync(pending, { throwIfNoEntry: false })?.isDirectory()) return;
  if (existsSync(join(pending, 'ready'))) {
    const { before, after } = json(join(pending, 'ready'));
    if (![before, after].includes(hash(fbx))) throw new Error('Cannot restore over an unrelated FBX');
    for (const [name, target] of [['old', fbx], ['receipt', sidecar]]) {
      const saved = join(pending, name);
      if (existsSync(saved)) renameSync(saved, target);
    }
  }
  remove(pending);
}

export async function masterAction(db, packs, job, build) {
  let asset = locate(db, packs, job);
  if (asset.available && existsSync(join(asset.dir, 'pending'))) {
    db.exec('BEGIN IMMEDIATE');
    try {
      recover(asset);
      asset = locate(db, packs, job);
      db.prepare("UPDATE assets SET source=json_set(source,'$.generated.delivery',json(?)) WHERE pack=? AND path=?").run(JSON.stringify(asset.meta.delivery), job.pack, job.path);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const { meta, dir, available, fbx, file } = asset;
  const result = { pack: job.pack, path: job.path, file, fbx, delivery: meta.delivery, available };
  if (job.action === 'inspect') return { ...result, bytes: available ? diskBytes(dir) : 0 };
  if (!available) throw new Error('No retained master. The current FBX can still be fetched.');
  const archive = join(dir, 'inputs');
  if (job.action === 'purge') {
    if (!lstatSync(archive).isFile() || !readdirSync(dir).every(name => name === 'inputs' || /^v1-(grid|direct)-\d+$/.test(name))) {
      throw new Error('Unexpected master contents; refusing to delete');
    }
    if (db.prepare("SELECT count(*) AS n FROM assets WHERE json_extract(source, '$.generated.master.id') = ?").get(meta.master.id).n !== 1) {
      throw new Error('More than one asset references this master');
    }
    remove(dir);
    return { ...result, available: false, bytes: 0 };
  }
  if (hash(archive) !== meta.master.sha256) throw new Error('Master checksum mismatch');
  const { kind } = meta;
  const [min, max] = triangleLimits[kind];
  const target = job.triangles;
  if (!Number.isInteger(target) || target < min || target > max) throw new Error(`Choose ${min} to ${max} triangles`);
  const destination = join(dir, key({ requestedTriangles: target, route: job.route }));
  const reused = existsSync(destination);
  if (!reused) {
    const built = await build(kind, archive);
    if (built.delivery.requestedTriangles !== target || built.delivery.route !== job.route) throw new Error('Unexpected export recipe');
    if (!existsSync(archive)) throw new Error('Master removed during export');
    cache(dir, nativePath(built.fbx), { ...built.delivery, openEdges: built.open_edges,
      referenceDetail: built.reference_detail, validation: built.pose });
  }
  const delivery = json(join(destination, 'delivery.json'));
  const mesh = join(destination, 'mesh');
  if (delivery.requestedTriangles !== target || delivery.route !== job.route || hash(mesh) !== delivery.sha256) throw new Error('Cached delivery checksum mismatch');
  if (locate(db, packs, job).file !== file) throw new Error('Pack moved during export');
  const currentFbxHash = hash(fbx);
  if (key(meta.delivery) !== key(delivery) || currentFbxHash !== delivery.sha256) switchDelivery(db, job, asset, mesh, delivery, currentFbxHash);
  return { ...result, delivery, reused, warnings: delivery.warnings, bytes: diskBytes(dir) };
}

function diskBytes(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .reduce((n, e) => n + lstatSync(join(e.parentPath, e.name)).size, 0);
}
