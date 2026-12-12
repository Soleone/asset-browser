// Stands in for mesh/make.py: same arguments, steps and JSON lines, tiny files instead of models.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';

const [step, kind, out, ...rest] = process.argv.slice(2);
const png = color => sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toBuffer();
mkdirSync(out, { recursive: true });
if (step === 'images') {
  const [description] = rest;
  if (description === 'fail') { console.error('Fake model failure'); process.exit(1); }
  const takes = Number(rest[rest.indexOf('--takes') + 1]);
  console.log('step: Drawing images');
  const images = [];
  for (let i = 0; i < takes; i++) {
    images.push(join(out, `fake-${i}.png`));
    const bytes = await png('#806040');
    writeFileSync(images[i], bytes);
    writeFileSync(join(out, `fake-${i}.json`), JSON.stringify({ model: 'black-forest-labs/FLUX.2-klein-4B',
      seed: i, sha256: createHash('sha256').update(bytes).digest('hex') }));
  }
  console.log(JSON.stringify({ images }));
} else {
  const [image] = rest;
  console.log('step: Building meshes');
  const doc = new Document();
  const buffer = doc.createBuffer();
  const position = doc.createAccessor().setType('VEC3').setBuffer(buffer).setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  const prim = doc.createPrimitive().setAttribute('POSITION', position).setMaterial(doc.createMaterial('M_fake'));
  doc.createScene().addChild(doc.createNode('fake').setMesh(doc.createMesh().addPrimitive(prim)));
  const low = join(out, 'fake_5000');
  writeFileSync(`${low}.glb`, process.env.FAKE_INVALID_GLB ? 'invalid' : await new NodeIO().writeBinary(doc));
  writeFileSync(`${low}.fbx`, 'fbx');
  writeFileSync(`${low}-preview.png`, await png('#404040'));
  const result = { kind, delivery: { triangles: 1, seed: 42, warnings: ['Test warning'] }, image: join(out, basename(image)), open_edges: { 'fake-s42': 3 }, pick: 'fake-s42',
    glb: `${low}.glb`, preview: `${low}-preview.png`, fbx: `${low}.fbx` };
  result.delivery.requestedTriangles = kind === 'character' ? 30000 : 5000;
  result.delivery.route = 'grid';
  if (rest.includes('--retain')) {
    result.master = join(out, 'winner.master');
    writeFileSync(result.master, 'winning master');
  }
  if (step === 'export') {
    result.delivery.requestedTriangles = Number(rest[1]);
    result.delivery.route = rest[2];
    writeFileSync(result.fbx, `export ${rest[1]} ${rest[2]}`);
  }
  if (kind === 'character') {
    result.reference_detail = false;
    result.candidates = { 'fake-s42': { open_edges: 3, reference_detail: false, forearm_cm: 0.8, max_stretch_mm: 31, stretched_edges: 16 } };
    result.rig = join(out, 'rig.json');
    writeFileSync(result.rig, JSON.stringify({ span_ratio: 1.01, limb_offset_cm: { lowerarm_l: 0.8 } }));
  }
  console.log(JSON.stringify(result));
}
