import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { packageOf, scene } from './catalog.js';

// Read only the JSON chunk. The mesh buffers and baked images are much larger than the bindings we inspect.
function glbJson(file) {
  const fd = openSync(file, 'r');
  try {
    const header = Buffer.alloc(20);
    if (readSync(fd, header, 0, 20, 0) !== 20 || header.toString('ascii', 0, 4) !== 'glTF'
      || header.readUInt32LE(4) !== 2 || header.toString('ascii', 16, 20) !== 'JSON') throw new Error('Invalid GLB header');
    const length = header.readUInt32LE(12);
    if (length > 16 * 1024 * 1024 || length > header.readUInt32LE(8) - 20) throw new Error('Invalid GLB JSON length');
    const chunk = Buffer.alloc(length);
    if (readSync(fd, chunk, 0, length, 20) !== length) throw new Error('Truncated GLB JSON');
    return JSON.parse(chunk.toString());
  } finally {
    closeSync(fd);
  }
}

// Absence of color evidence is a review signal, not proof of a broken shader. A grey mesh can be intentional.
function color(doc, material = {}, attributes = {}) {
  const pbr = material.pbrMetallicRoughness ?? {};
  const textured = [pbr.baseColorTexture, material.emissiveTexture].some(ref => ref &&
    (doc.textures?.[ref.index]?.source !== undefined || doc.textures?.[ref.index]?.extensions));
  const rgb = pbr.baseColorFactor?.slice(0, 3) ?? [];
  return textured || Math.max(...rgb) - Math.min(...rgb) > 0.01
    || material.emissiveFactor?.some(value => value > 0) || attributes.COLOR_0 !== undefined;
}

export function bakedMeshCoverage(file) {
  const doc = glbJson(file);
  const primitives = (doc.meshes ?? []).flatMap(mesh => mesh.primitives);
  return { total: primitives.length, covered: primitives.filter(primitive =>
    color(doc, doc.materials?.[primitive.material], primitive.attributes)).length };
}

const covered = new Set(['baked-color', 'base-color-fallback', 'embedded-color']);
const count = (counts, key) => { counts[key] = (counts[key] ?? 0) + 1; };

export function auditMaterials(db, previewDir, { pack = null, paths = [] } = {}) {
  const rows = db.prepare(`SELECT pack, path, source FROM assets WHERE kind IN ('static-mesh', 'skeletal-mesh')
    AND (? IS NULL OR pack = ?) ${paths.length ? 'AND path IN (SELECT value FROM json_each(?))' : ''} ORDER BY pack, path`);
  const get = db.prepare('SELECT 1 FROM assets WHERE pack = ? AND path = ?');
  const bakes = new Map();
  const bakeReason = file => {
    if (!bakes.has(file)) {
      let reason = 'unreadable-bake';
      try {
        const doc = glbJson(file);
        if (doc.materials?.length) reason = color(doc, doc.materials[0]) ? 'baked-color' : 'bake-without-color-evidence';
      } catch {
        // A missing or corrupt bake is a finding, not a reason to stop scanning other assets.
      }
      bakes.set(file, reason);
    }
    return bakes.get(file);
  };
  const totals = {}, packs = new Map(), findings = [];
  for (const row of rows.iterate(pack, pack, ...(paths.length ? [JSON.stringify(paths)] : []))) {
    const { source, ...asset } = row;
    const { materialSlots = [], exportError, embeddedMaterials } = JSON.parse(source);
    const summary = packs.get(row.pack) ?? { pack: row.pack, meshes: 0, status: {}, reasons: {} };
    packs.set(row.pack, summary);
    summary.meshes++;
    const { model, materials } = scene(db, row.pack, row.path, previewDir);
    let doc;
    let error = exportError;
    if (model) {
      try { doc = glbJson(model); }
      catch (e) { error = e.message; }
    }
    const slots = Map.groupBy([...new Set(materialSlots.filter(Boolean))], slot => packageOf(slot).split('/').at(-1));
    const bindings = (doc?.meshes ?? []).flatMap(mesh => mesh.primitives).map(primitive => {
      const own = doc.materials?.[primitive.material];
      const name = own?.name ?? '';
      const candidates = slots.get(name) ?? [];
      const slot = candidates[0];
      const maps = Object.hasOwn(materials, name) ? materials[name] : {};
      let reason;
      if (embeddedMaterials) reason = color(doc, own, primitive.attributes) ? 'embedded-color' : 'no-color-media';
      else if (candidates.length > 1) reason = 'ambiguous-material-name';
      else if (maps.material) reason = bakeReason(maps.material);
      else if (maps.baseColor && existsSync(maps.baseColor)) reason = 'base-color-fallback';
      else if (slot?.startsWith('/Engine/')) reason = 'engine-material';
      else if (!Object.keys(maps).length && color(doc, own, primitive.attributes)) reason = 'embedded-color';
      else if (!slot) reason = 'no-slot-binding';
      else if (!get.get(row.pack, slot)) reason = 'material-not-in-pack';
      else reason = maps.baseColor ? 'missing-base-color-file' : 'no-color-media';
      return { name, slot, reason, ...(maps.material && { bake: maps.material.split(/[\\/]/).at(-1) }) };
    });
    const resolved = bindings.filter(binding => covered.has(binding.reason)).length;
    const status = !model ? 'no-model' : !doc ? 'unreadable-model' : !bindings.length ? 'no-primitives'
      : !resolved ? 'uncovered' : resolved < bindings.length ? 'partial' : 'covered';
    count(totals, status);
    count(summary.status, status);
    for (const reason of new Set(bindings.map(binding => binding.reason))) count(summary.reasons, reason);
    if (status !== 'covered' || paths.length) {
      const unique = [...new Map(bindings.map(binding => [JSON.stringify(binding), binding])).values()];
      findings.push({ ...asset, status, bindings: unique, ...(error && { error }) });
    }
  }
  return { meshes: [...packs.values()].reduce((sum, pack) => sum + pack.meshes, 0), status: totals, packs: [...packs.values()], findings };
}
