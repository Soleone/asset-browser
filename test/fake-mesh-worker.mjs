// Stands in for mesh/make.py serve: same commands, steps and JSON lines, tiny files instead of models.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';

const png = color => sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toBuffer();
let loaded;
const openEdges = {};
function load(name) {
  if (loaded === name) return;
  if (loaded) console.log('model: off');
  console.log(`model: loading ${name}`);
  loaded = name;
  console.log(`model: ready ${name}`);
}

async function scene() {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const position = doc.createAccessor().setType('VEC3').setBuffer(buffer).setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  const prim = doc.createPrimitive().setAttribute('POSITION', position).setMaterial(doc.createMaterial('M_fake'));
  doc.createScene().addChild(doc.createNode('fake').setMesh(doc.createMesh().addPrimitive(prim)));
  return new NodeIO().writeBinary(doc);
}

async function motion(out, options) {
  load('kimodo');
  if (options.includes('--prompt=wait')) { console.log('step: Waiting'); await new Promise(() => {}); }
  if (options.includes('--prompt=Loop') !== options.includes('--loop')) throw new Error('Expected --loop only for a loop');
  if (options.includes('--prompt=fail')) throw new Error('Fake motion failure');
  const doc = new Document();
  const buffer = doc.createBuffer();
  const [root, ...bones] = ['root', 'pelvis', 'spine_05', 'head', 'hand_l', 'hand_r', 'ball_l', 'ball_r'].map(name => doc.createNode(name));
  const skin = doc.createSkin().addJoint(root);
  for (const bone of bones) { skin.addJoint(bone); root.addChild(bone); }
  doc.createScene().addChild(root).addChild(doc.createNode('Body').setSkin(skin));
  const sampler = doc.createAnimationSampler().setInput(doc.createAccessor().setArray(new Float32Array([0, 1])).setBuffer(buffer))
    .setOutput(doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 0, 0, 1])).setBuffer(buffer));
  doc.createAnimation('0').addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(root).setTargetPath('translation').setSampler(sampler));
  mkdirSync(out, { recursive: true });
  const option = name => Number(options[options.indexOf(name) + 1]);
  console.log('phase: generate');
  for (let i = 0; i < option('--takes'); i++) {
    if (i && options.includes('--prompt=wait after one')) { console.log('step: Waiting'); await new Promise(() => {}); }
    const glb = join(out, `${i}.glb`);
    writeFileSync(glb, await new NodeIO().writeBinary(doc));
    console.log(JSON.stringify({ seed: option('--seed') + i, warnings: i ? ['Barely moves.'] : [], glb }));
  }
  console.log('phase: fit');
}

async function execute([step, kind, out, ...rest]) {
  if (step === 'load') return load(kind);
  if (step === 'motion') return motion(kind, rest);
  if (step === 'cutout') {
    console.log('step: Cutting out the reference');
    mkdirSync(dirname(out), { recursive: true });
    return writeFileSync(out, await png('#805040'));
  }
  if (step === 'mesh') {
    load(rest.includes('--model') ? rest[rest.indexOf('--model') + 1] : 'trellis2');
    console.log('step: Building the mesh');
    const [stem] = rest;
    mkdirSync(dirname(stem), { recursive: true });
    writeFileSync(`${stem}.glb`, await scene());
    // Set to the open edges of each mesh in turn, like "40,12,90".
    if (!(stem in openEdges)) {
      const [next = '0', ...later] = (process.env.FAKE_OPEN_EDGES ?? '').split(',').filter(Boolean);
      process.env.FAKE_OPEN_EDGES = later.join();
      openEdges[stem] = Number(next);
    }
    const after = name => rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined;
    if (rest.includes('--heads')) {
      mkdirSync(`${stem}-heads`);
      for (const name of ['picture', 0, 1, 2, 3, 4, 5, 6, 7]) writeFileSync(join(`${stem}-heads`, `${name}.png`), await png('#c09070'));
    }
    return console.log(JSON.stringify({ open_edges: openEdges[stem], ...((after('--head') || rest.includes('--heads')) && { head: Number(after('--head') ?? 2) }) }));
  }
  if (step === 'touch') {
    readFileSync(`${kind}.glb`);
    if (JSON.parse(rest[1])[0][3] === 9) throw new Error('That would remove most of the mesh. Mark a smaller spot.');
    console.log('step: Touching it up');
    return writeFileSync(`${out}.glb`, await scene());
  }
  mkdirSync(out, { recursive: true });
  if (step === 'images') {
    const [description] = rest;
    if (rest.includes('--over')) { readFileSync(rest[rest.indexOf('--over') + 1]); console.log(`step: ${description}`); }
    if (/(^|into )wait\./.test(description)) { console.log('step: Waiting'); await new Promise(() => {}); }
    if (description.includes('tell.')) throw new Error(description);
    if (/(^|into )fail\./.test(description)) throw new Error('Fake model failure');
    const takes = Number(rest[rest.indexOf('--takes') + 1]);
    console.log('step: Drawing images');
    for (let i = 0; i < takes; i++) {
      console.log(`phase: image ${i + 1}`);
      if (i && /(^|into )wait after one\./.test(description)) { console.log('step: Waiting'); await new Promise(() => {}); }
      const image = join(out, `fake-${i}.png`);
      const bytes = await png('#806040');
      writeFileSync(image, bytes);
      writeFileSync(join(out, `fake-${i}.json`), JSON.stringify({ model: 'black-forest-labs/FLUX.2-klein-4B',
        seed: i, sha256: createHash('sha256').update(bytes).digest('hex') }));
      console.log(JSON.stringify({ image }));
    }
  } else {
    const [image] = rest;
    if (rest.includes('--underside=fail')) throw new Error('Fake finish failure');
    console.log('step: Building the game mesh');
    const low = join(out, 'fake_5000');
    writeFileSync(`${low}.glb`, process.env.FAKE_INVALID_GLB ? 'invalid' : await scene());
    writeFileSync(`${low}.fbx`, 'fbx');
    writeFileSync(`${low}-preview.png`, await png('#404040'));
    const result = { kind, delivery: { triangles: 1, seed: 42, warnings: ['Test warning'] }, image: join(out, basename(image)), open_edges: 3,
      glb: `${low}.glb`, preview: `${low}-preview.png`, fbx: `${low}.fbx` };
    const option = name => rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined;
    result.delivery.requestedTriangles = Number(option('--triangles') ?? (kind === 'character' ? 30000 : 5000));
    result.delivery.route = 'grid';
    result.palette = ['#202020', '#40e0d0'];
    result.delivery.underside = rest.find(value => String(value).startsWith('--underside='))?.slice(12);
    if (option('--glow')) result.delivery.glow = { strength: Number(option('--glow')), colors: rest.includes('--glow-colors') ? rest.slice(rest.indexOf('--glow-colors') + 1) : ['#40e0d0'] };
    if (step === 'finish') {
      result.master = join(out, 'winner.master');
      writeFileSync(result.master, 'winning master');
    }
    if (step === 'export') {
      result.delivery.requestedTriangles = Number(rest[1]);
      result.delivery.route = rest[2];
      writeFileSync(result.fbx, `export ${rest[1]} ${rest[2]}`);
    }
    if (kind === 'creature') {
      result.clips = { Idle: { frames: 82, metres_per_second: 0 }, Walk: { frames: 24, metres_per_second: 0.8 } };
      result.delivery.build = option('--build');
      result.delivery.heads = Number(option('--heads') ?? 1);
    }
    if (kind === 'character') {
      result.reference_detail = false;
      result.pose = { forearm_cm: 0.8, max_stretch_mm: 31, stretched_edges: 16 };
      result.rig = join(out, 'rig.json');
      writeFileSync(result.rig, JSON.stringify({ span_ratio: 1.01, limb_offset_cm: { lowerarm_l: 0.8 } }));
    }
    console.log(JSON.stringify(result));
  }
}

process.stdin.on('end', () => process.exit());
for await (const line of createInterface({ input: process.stdin })) {
  const end = await execute(JSON.parse(line)).then(() => null, error => error.message);
  console.log(JSON.stringify({ end }));
}
