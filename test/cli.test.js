import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { labelInput } from '../src/labelers.js';
import { applyFetch } from '../src/fetch.js';
import { openCatalog, saveMotionSet } from '../src/catalog.js';
import { editorLock, initQueue, queueAdd } from '../src/queue.js';
import { packRevision, retainPack } from '../src/retained-packs.js';

const run = promisify(execFile);
// Tests never read the settings file of whoever runs them.
process.env.XDG_CONFIG_HOME = join(tmpdir(), 'supplydrop-tests-no-config');
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const embedder = fileURLToPath(new URL('./fake-embedder.mjs', import.meta.url));
const audioWorker = fileURLToPath(new URL('./fake-audio-worker.mjs', import.meta.url));
const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tmioAAAAASUVORK5CYII=', 'base64');
const mesh = (name, previews = []) => ({ path: `/Game/Props/${name}.${name}`, name, kind: 'static-mesh', previews });

// A one-triangle model whose material carries an embedded texture.
async function writeGlb(file, materialName) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#804020' } }).png().toBuffer();
  const image = doc.createTexture('T_Baked').setImage(png).setMimeType('image/png');
  const position = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer);
  const uv = doc.createAccessor().setType('VEC2').setArray(new Float32Array([0, 0, 1, 0, 0, 1])).setBuffer(buffer);
  const triangle = doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', position).setAttribute('TEXCOORD_0', uv)
    .setMaterial(doc.createMaterial(materialName).setBaseColorTexture(image)));
  doc.createScene().addChild(doc.createNode().setMesh(triangle));
  writeFileSync(file, await new NodeIO().writeBinary(doc));
}

// A rig of named bones, and an animation moving the first of them when animated is set.
async function writeRig(file, bones, animated = false) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const nodes = bones.map(name => doc.createNode(name));
  doc.createScene().addChild(nodes[0]);
  nodes.slice(1).forEach(node => nodes[0].addChild(node));
  // Media conversion prunes bones nothing uses, so a mesh is skinned to them.
  const position = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const skin = doc.createSkin().setInverseBindMatrices(doc.createAccessor().setType('MAT4')
    .setArray(new Float32Array(bones.flatMap(() => identity))).setBuffer(buffer));
  nodes.forEach(node => skin.addJoint(node));
  const joints = doc.createAccessor().setType('VEC4').setArray(new Uint16Array(12)).setBuffer(buffer);
  const weights = doc.createAccessor().setType('VEC4').setArray(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])).setBuffer(buffer);
  doc.getRoot().listScenes()[0].addChild(doc.createNode('Body').setSkin(skin).setMesh(doc.createMesh().addPrimitive(doc.createPrimitive()
    .setAttribute('POSITION', position).setAttribute('JOINTS_0', joints).setAttribute('WEIGHTS_0', weights))));
  if (animated) {
    const times = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, 1])).setBuffer(buffer);
    const moves = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 0, 1, 0])).setBuffer(buffer);
    const sampler = doc.createAnimationSampler().setInput(times).setOutput(moves);
    doc.createAnimation('Walk').addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(nodes[0])
      .setTargetPath('translation').setSampler(sampler));
  }
  writeFileSync(file, await new NodeIO().writeBinary(doc));
}

function fixture(t, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'supplydrop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = join(dir, 'manifest.json');
  return {
    dir,
    run(...args) {
      if (['fetch', 'sets'].includes(args[0]) && !args.some(arg => /^--(server|db)(=|$)/.test(arg))) args.push('--db', join(dir, 'catalog.sqlite'));
      return run(process.execPath, [cli, ...args], {
        env: { ...process.env, ...env, SUPPLYDROP_DB: join(dir, 'catalog.sqlite'), SUPPLYDROP_EMBEDDER: embedder },
      });
    },
    async cli(...args) {
      return JSON.parse((await this.run(...args)).stdout);
    },
    writeManifest(pack, assets, packages) {
      writeFileSync(manifest, JSON.stringify({ pack, assets, packages }));
      return manifest;
    },
  };
}

// Tests mostly wait on their own processes and share no state, so a few run at once.
describe('CLI', { concurrency: 8 }, () => {

test('desktop backend exits cleanly when its parent closes stdin', { timeout: 10_000 }, async t => {
  const { dir } = fixture(t);
  const child = spawn(process.execPath, [cli, 'serve', '--port', '0', '--db', join(dir, 'catalog.sqlite')], {
    env: { ...process.env, SUPPLYDROP_DESKTOP: '1' },
  });
  t.after(() => child.kill());
  const closed = once(child, 'close');
  const { url } = JSON.parse((await once(child.stdout, 'data'))[0]);
  const response = await fetch(`${url}api/packs`);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).packs, []);
  child.stdin.end();
  assert.deepEqual(await closed, [0, null]);
  await assert.rejects(fetch(`${url}api/packs`));
});

test('browse.pack-management: CLI and browser share pack settings, scopes and deduplicated storage', async t => {
  const f = fixture(t);
  const a = '11111111-1111-1111-1111-111111111111';
  const b = '22222222-2222-2222-2222-222222222222';
  const c = 'folder:Market';
  writeFileSync(join(f.dir, 'preview.png'), tinyPng);
  for (const [id, name] of [[a, 'Crate'], [b, 'Cart'], [c, 'Table']]) {
    await f.cli('ingest', f.writeManifest(id, [mesh(name, ['preview.png'])]));
  }
  const cache = join(f.dir, 'cache');
  const original = join(cache, a);
  mkdirSync(original, { recursive: true });
  writeFileSync(join(original, 'pack.zip'), Buffer.alloc(50, 1));
  const initial = await f.cli('packs', '--cache', cache);
  assert.deepEqual(initial.totals, {
    packs: 3, downloadBytes: 50, downloadMeasured: 2, retainedBytes: 0, retainedMeasured: 0, extractedBytes: tinyPng.length, extractedMeasured: 3,
  });
  assert.equal(initial.packs.find(row => row.pack === b).download.bytes, 0);
  assert.equal(initial.packs.find(row => row.pack === c).download.bytes, null);
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0', '--cache', cache, '--scratch', join(f.dir, 'scratch'), '--stage-worker', cli], {
    env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite'), SUPPLYDROP_EMBEDDER: embedder },
  });
  t.after(() => server.kill());
  const [out] = await once(server.stdout, 'data');
  const { url } = JSON.parse(out);
  const flag = ['--server', new URL(url).port];
  const api = async (path, body) => {
    const res = await fetch(`${url}api/${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.status, 200);
    return res.json();
  };
  await f.cli('packs', 'set', a, 'favorite', 'true', ...flag);
  await f.cli('packs', 'set', a, 'favorite', 'true', ...flag);
  assert.equal((await api('packs')).packPreferences[a].favorite, true);
  await api('packs/preferences', { pack: b, key: 'keep', value: true });
  await api('packs/preferences', { pack: b, key: 'hidden', value: true });
  assert.equal((await f.cli('packs', b, ...flag)).packs[0].preferences.keep, true);
  const found = async (...args) => (await f.cli('search', ...args, ...flag)).results.map(({ pack }) => pack);
  assert.deepEqual(await found('--pack-scope', 'favorites', '--kind', 'static-mesh', '--in', 'name'), [a]);
  assert.deepEqual(await found('--pack-scope', 'favorites', `--pack=-${a}`), []);
  assert.deepEqual(await found('crate', '--pack-scope', 'downloaded', '--in', 'caption'), []);
  assert.deepEqual(await found('--pack-scope', 'downloaded'), [a]);
  assert.deepEqual(await found('--pack-scope', 'hidden'), [b]);
  assert.deepEqual(await found('--pack-scope', 'pinned'), []);
  assert.deepEqual(await found(`--pack=${b}`), []);
  assert.deepEqual(await found(`--pack=${b}`, '--pack-scope', 'including-hidden'), [b]);
  assert.deepEqual((await f.cli('packs', '--scope', 'downloaded', ...flag)).totals,
    (await api('packs/inventory?scope=downloaded')).totals);
  const [stored] = readdirSync(join(f.dir, 'catalog.sqlite.previews'));
  rmSync(join(f.dir, 'catalog.sqlite.previews', stored));
  const partial = await f.cli('packs', '--scope', 'including-hidden', ...flag);
  assert.equal(partial.totals.extractedMeasured, 0);
  assert.equal(partial.packs[0].extracted.missingFiles, 1);
});

test('audits model bindings, distinguishing an available bake, a missing bake and a name mismatch', async t => {
  const f = fixture(t);
  const material = { path: '/Game/Materials/M_Stone.M_Stone', name: 'M_Stone', kind: 'material',
    media: [{ role: 'material', file: 'bake.glb' }] };
  const model = (name, file) => ({ ...mesh(name), metadata: { materialSlots: [material.path] }, media: [{ role: 'model', file }] });
  await writeGlb(join(f.dir, 'bake.glb'), material.name);
  await writeGlb(join(f.dir, 'model.glb'), material.name);
  await writeGlb(join(f.dir, 'mismatch.glb'), 'M_Other');
  const good = model('Good', 'model.glb');
  const mismatch = model('Mismatch', 'mismatch.glb');
  await f.cli('ingest', f.writeManifest('Stone', [material, good, mismatch]));
  const report = await f.cli('audit-materials');
  assert.deepEqual(report.status, { covered: 1, uncovered: 1 });
  assert.deepEqual(report.findings.map(row => [row.path, row.bindings[0].reason]), [[mismatch.path, 'no-slot-binding']]);
  const selected = await f.cli('audit-materials', '--pack', 'Stone', '--path', good.path);
  assert.equal(selected.findings[0].bindings[0].reason, 'baked-color');
  rmSync(join(f.dir, 'catalog.sqlite.previews', selected.findings[0].bindings[0].bake));
  const missing = await f.cli('audit-materials', '--path', good.path);
  assert.equal(missing.findings[0].bindings[0].reason, 'unreadable-bake');
});

test('material backfill plans without writes, patches only verified meshes and resumes without rebaking them', async t => {
  const f = fixture(t);
  const pack = 'Stone';
  const good = { ...mesh('Good', ['thumb.png']), metadata: { materialSlots: ['/Game/M.M'] }, media: [{ role: 'model', file: 'baked.glb' }] };
  const broken = { ...good, ...mesh('Broken', ['thumb.png']), media: good.media };
  const fx = mesh('FX');
  const report = join(f.dir, 'audit.json');
  writeFileSync(report, JSON.stringify({ findings: [good, broken, fx].map(({ path }) => ({ pack, path,
    bindings: [{ reason: path === fx.path ? 'engine-material' : 'no-color-media' }] })) }));
  await writeGlb(join(f.dir, 'baked.glb'), 'M');
  writeFileSync(join(f.dir, 'thumb.png'), tinyPng);
  await f.cli('ingest', f.writeManifest(pack, [good, broken, fx], { '/Game/Props/Good': { uses: [], bytes: 9 } }));
  const db = new DatabaseSync(join(f.dir, 'catalog.sqlite'));
  t.after(() => db.close());
  const { initQueue } = await import('../src/queue.js');
  initQueue(db);
  db.prepare(`INSERT INTO fab_queue (id,title,url,engine,estimatedBytes,state) VALUES (?,?,'url','UE_5.9',0,'imported')`).run(pack, pack);
  db.prepare("UPDATE assets SET caption = 'retained' WHERE pack = ?").run(pack);
  const saved = path => db.prepare('SELECT media, previews, previewKey, caption FROM assets WHERE pack = ? AND path = ?').get(pack, path);
  const before = saved(good.path);
  const failedBefore = saved(broken.path);
  const plan = await f.cli('backfill-materials', report);
  assert.deepEqual(plan.queued[0].paths, [good.path, broken.path]);
  assert.equal(plan.review[0].path, fx.path);
  assert.deepEqual(saved(good.path), before);

  const worker = join(f.dir, 'worker.mjs');
  const calls = join(f.dir, 'bakes.jsonl');
  writeFileSync(worker, `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
const request = JSON.parse(process.argv[2]);
if (!request.materialBackfill) throw new Error('expected targeted mode');
const paths = JSON.parse(readFileSync('material-paths.json', 'utf8'));
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(paths) + '\\n');
copyFileSync(${JSON.stringify(join(f.dir, 'baked.glb'))}, 'preview.glb');
copyFileSync(${JSON.stringify(join(f.dir, 'catalog.sqlite.previews', JSON.parse(failedBefore.media)[0].file))}, 'no-color.glb');
const assets = paths.map(path => ({ path, kind: 'static-mesh', media: [{ role: 'model', file: path === ${JSON.stringify(good.path)} ? 'preview.glb' : 'no-color.glb' }] }));
writeFileSync(request.manifest, JSON.stringify({ pack: request.listingId, materialBackfill: true, assets }));`, { mode: 0o755 });
  const cache = join(f.dir, 'cache');
  mkdirSync(cache);
  const args = ['backfill-materials', report, '--apply', '--stage-worker', worker, '--cache', cache,
    '--scratch', join(f.dir, 'scratch'), '--min-free-gib', '1'];
  await assert.rejects(f.run(...args), error => {
    const applied = JSON.parse(error.stdout);
    assert.deepEqual(applied.applied, [{ pack, path: good.path }]);
    assert.equal(applied.failed[0].path, broken.path);
    assert.match(applied.failed[0].error, /kept the previous model/);
    return error.code === 1;
  });
  const after = saved(good.path);
  assert.notEqual(after.media, before.media);
  assert.deepEqual({ ...after, media: before.media }, { ...before });
  assert.deepEqual(saved(broken.path), failedBefore);
  assert.equal(db.prepare('SELECT bytes FROM packages WHERE pack = ?').get(pack).bytes, 9);
  const checked = await f.cli('audit-materials', '--path', good.path);
  assert.equal(checked.findings[0].bindings[0].reason, 'embedded-color');
  const resumed = await f.cli('backfill-materials', report);
  assert.equal(resumed.alreadyApplied, 1);
  assert.deepEqual(resumed.queued[0].paths, [broken.path]);
  await assert.rejects(f.run(...args), { code: 1 });
  assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line)),
    [[broken.path, good.path], [broken.path]]);
});

test('searches pack snapshots across sources and paginates direct and related matches', async t => {
  const f = fixture(t);
  await f.cli('ingest', f.writeManifest('Dungeon', [mesh('SM_CookingPot'), mesh('SM_Iron_Cauldron'), mesh('SM_Brick')]));
  await f.cli('ingest', f.writeManifest('Market', [mesh('SM_FlowerPot'), mesh('SM_Apple')]));
  const before = await f.cli('search', 'pots');
  assert.equal(before.results.length, 2, 'related matches need embeddings');
  assert.equal('coverage' in before, false, 'search does not scan coverage by default');
  assert.deepEqual((await f.cli('import')).steps.embed, { done: 5 });
  const page = await f.cli('search', 'pots', '--limit', '2');
  assert.deepEqual(page.results.map(a => a.name).sort(), ['SM_CookingPot', 'SM_FlowerPot']);
  assert.ok(page.results.every(a => a.match === 'direct'));
  const last = await f.cli('search', 'pots', '--limit', '2', '--offset', String(page.nextOffset));
  assert.deepEqual(last.results.map(a => [a.name, a.match]), [['SM_Iron_Cauldron', 'related']]);
  assert.equal(last.nextOffset, null);
  assert.equal((await f.cli('search', 'pots', '--kind', 'sound')).results.length, 0);

  await assert.rejects(f.cli('ingest', f.writeManifest('Dungeon', [mesh('SM_Duplicate'), mesh('SM_Duplicate')])), /Duplicate asset path/);
  assert.equal((await f.cli('search', 'pots', '--pack', 'Dungeon')).results.length, 2);
  assert.deepEqual((await f.cli('search', 'pots', '--pack=-Dungeon')).results.map(a => a.name), ['SM_FlowerPot']);
  assert.equal((await f.cli('search', 'pots', '--pack', 'Dungeon,Market')).results.length, 3);
  assert.equal((await f.cli('search', 'pots', '--kind=-sound')).results.length, 3);
  assert.equal((await f.cli('ingest', f.writeManifest('Dungeon', [mesh('SM_Brick')]))).removed, 2);
  assert.deepEqual((await f.cli('search', 'pots')).results.map(a => a.pack), ['Market']);
});

test('matches word prefixes and quoted phrases, and ranks assets with images, then name hits, above metadata-only hits', async t => {
  const f = fixture(t);
  writeFileSync(join(f.dir, 'mesh.png'), tinyPng);
  const metadata = { fabTitle: 'Medieval Dinnerware Pack' };
  await f.cli('ingest', f.writeManifest('Kitchen', [
    { path: '/Game/T_Rim.T_Rim', name: 'T_Rim', kind: 'texture', metadata },
    { path: '/Game/MI_Dinnerset.MI_Dinnerset', name: 'MI_Dinnerset', kind: 'material', metadata },
    { ...mesh('SM_Bowl', ['mesh.png']), metadata },
    { ...mesh('SM_Dinnerware', ['mesh.png']), metadata },
  ]));
  assert.deepEqual((await f.cli('search', 'dinner')).results.map(a => a.name), ['SM_Dinnerware', 'SM_Bowl', 'MI_Dinnerset', 'T_Rim']);
  assert.deepEqual((await f.cli('search', '"dinner"')).results, [], 'a phrase matches whole words only');
  assert.deepEqual((await f.cli('search', '"dinnerware pack"', 'bow')).results.map(a => a.name), ['SM_Bowl']);
});

test('import captions sounds and gives them a vector once, and again when the audio changes', async t => {
  const f = fixture(t, { SUPPLYDROP_AUDIO_WORKER: audioWorker });
  const ingest = async seconds => {
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=duration=${seconds}`, join(f.dir, 'Door.wav')]);
    await f.cli('ingest', f.writeManifest('Forest', [
      { path: '/Game/Door.Door', name: 'Door', kind: 'sound', media: [{ role: 'audio', file: 'Door.wav' }] },
      { path: '/Game/Door_Cue.Door_Cue', name: 'Door_Cue', kind: 'sound' },
    ]));
  };
  await ingest(1);
  const first = await f.cli('import');
  assert.deepEqual(first.heard, { similar: { heard: 1, failed: 0 }, listen: { heard: 1, failed: 0 } });
  assert.deepEqual([first.steps.listen, first.steps.similar], [{ none: 1, done: 1 }, { none: 1, done: 1 }], 'a cue has no audio of its own');
  assert.deepEqual((await f.cli('search', 'creaks')).results.map(a => [a.name, a.caption]), [['Door', 'A wooden door creaks open.']]);
  const states = async () => Object.fromEntries((await f.cli('search', '')).results.map(a => [a.name, Object.fromEntries(Object.entries(a.steps).map(([step, s]) => [step, s.state]))]));
  assert.deepEqual(await states(), {
    Door: { render: 'none', label: 'none', embed: 'done', similar: 'done', listen: 'done' },
    Door_Cue: { render: 'none', label: 'none', embed: 'done', similar: 'none', listen: 'none' },
  }, 'each result says which steps apply to it and how far they got');
  const again = await f.cli('import', '--no-stage', '--stage-worker', '/nowhere', '--scratch', '/nowhere', '--cache', '/nowhere');
  assert.equal(again.staging, 'worker-not-configured', '--no-stage opens no editor even with stage settings');
  assert.equal(again.heard.listen.heard, 0);
  await ingest(2);
  assert.equal((await states()).Door.listen, 'stale');
  assert.deepEqual((await f.cli('import')).heard.listen, { heard: 1, failed: 0 });
});

test('serve starts with half of the Unreal settings, and says what else keeps it from starting', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'supplydrop-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'supplydrop', 'config.json');
  mkdirSync(join(dir, 'supplydrop'));
  const env = { ...process.env, XDG_CONFIG_HOME: dir, SUPPLYDROP_DB: join(dir, 'catalog.sqlite') };
  writeFileSync(file, JSON.stringify({ scratch: dir }));
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env });
  t.after(() => server.kill());
  const [[said], [started]] = await Promise.all([once(server.stderr, 'data'), once(server.stdout, 'data')]);
  assert.match(String(said), /Unreal steps are off.*stage-worker, cache/);
  const { port } = new URL(JSON.parse(started).url);
  await assert.rejects(run(process.execPath, [cli, 'serve', '--port', port], { env }), new RegExp(`Port ${port} is taken`));
  writeFileSync(file, '{"port": 1,}');
  await assert.rejects(run(process.execPath, [cli, 'serve'], { env }), error => error.stderr.includes(file));
});

test('serve lists the sounds whose vectors lie closest, once a sound has one', async t => {
  const f = fixture(t, { SUPPLYDROP_AUDIO_WORKER: audioWorker });
  const sounds = [['Door', 1], ['Bell', 2], ['Gong', 9]];
  for (const [name, seconds] of sounds) await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=duration=${seconds}`, join(f.dir, `${name}.wav`)]);
  await f.cli('ingest', f.writeManifest('Forest', [...sounds.map(([name]) => ({ path: `/Game/${name}.${name}`, name, kind: 'sound', media: [{ role: 'audio', file: `${name}.wav` }] })),
    { path: '/Game/Door_Cue.Door_Cue', name: 'Door_Cue', kind: 'sound' }]));
  await f.cli('import');
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite') } });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const similar = async path => (await (await fetch(new URL(`/api/similar?${new URLSearchParams({ pack: 'Forest', path })}`, url))).json()).sounds;
  assert.deepEqual((await similar('/Game/Door.Door')).map(a => a.name), ['Bell', 'Gong']);
  assert.match((await similar('/Game/Door.Door'))[0].media[0].file, /^\/previews\//);
  assert.equal(await similar('/Game/Door_Cue.Door_Cue'), null, 'a cue has no vector');
});

test('import.live-progress: streams the run and log separately from catalog details', async t => {
  const f = fixture(t, { SUPPLYDROP_AUDIO_WORKER: audioWorker });
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', join(f.dir, 'Door.wav')]);
  await f.cli('ingest', f.writeManifest('Forest', [{ path: '/Game/Door.Door', name: 'Door', kind: 'sound', media: [{ role: 'audio', file: 'Door.wav' }] }]));
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite'),
    SUPPLYDROP_EMBEDDER: embedder, SUPPLYDROP_AUDIO_WORKER: audioWorker } });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const get = async path => (await fetch(new URL(path, url))).json();
  const post = async (path, body) => (await fetch(new URL(path, url), { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body) })).json();
  const before = await get('/api/import');
  assert.deepEqual(before.steps.listen, { missing: 1 });
  assert.ok(before.at > 0);
  const follow = async () => (await fetch(new URL('/api/import/events', url), { signal: AbortSignal.timeout(10_000) }))
    .body.pipeThrough(new TextDecoderStream()).getReader();
  const events = await follow();
  assert.equal((await post('/api/import/start', { stage: false })).job.state, 'running');
  let stream = '';
  while (!/"state":"done"/.test(stream)) stream += (await events.read()).value;
  events.cancel();
  assert.match(stream, /event: snapshot\ndata: {"job":null,"canStage":false,"describes":false,"log":\[\]}/);
  assert.match(stream, /event: log\ndata: "\d{4}-\d\d-\d\d supplydrop: \d\d:\d\d listen runs on 1 sounds/);
  const completed = stream.split('\n').filter(line => line.startsWith('data: {"state":"done"')).map(line => JSON.parse(line.slice(6))).at(-1);
  assert.ok(completed.updatedAt >= completed.startedAt);
  assert.ok(completed.status.some(line => line.includes('1 captioned this run')));
  const reopened = await follow();
  const { value } = await reopened.read();
  const snapshot = JSON.parse(value.split('\n')[1].slice(6));
  await reopened.cancel();
  assert.equal(snapshot.job.state, 'done');
  assert.ok(snapshot.log.some(line => line.includes('listen runs on 1 sounds')));
  assert.equal((await get('/api/import')).steps.listen.done, 1);
  assert.equal((await post('/api/import/redo', { step: 'listen', pack: 'Forest' })).redone, 1);
  assert.deepEqual((await get('/api/import')).steps.listen, { missing: 1 });
  const db = new DatabaseSync(join(f.dir, 'catalog.sqlite'));
  db.prepare("INSERT INTO asset_steps SELECT id, 'listen', (SELECT m.value ->> '$.file' FROM json_each(media) m WHERE m.value ->> '$.role' = 'audio'), 'af-next-captioner-v1', 'no audio' FROM assets WHERE name = 'Door'").run();
  db.close();
  assert.deepEqual((await get('/api/import/failures?pack=Forest')).failures, [{ step: 'listen', path: '/Game/Door.Door', name: 'Door', error: 'no audio' }]);
});

test('converts exported media into small web formats in the preview store', async t => {
  const f = fixture(t);
  await sharp({ create: { width: 2048, height: 1024, channels: 3, background: '#804020' } }).png().toFile(join(f.dir, 'T_Bark.png'));
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', join(f.dir, 'Hit.wav')]);
  // A packed mask whose alpha is not opacity: its color must survive the transparent pixels.
  await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 200, g: 100, b: 50, alpha: 0 } } }).png()
    .toFile(join(f.dir, 'T_Bark_ORM.png'));
  await writeGlb(join(f.dir, 'SM_Log.glb'), 'MI_Bark');
  await writeGlb(join(f.dir, 'MI_Bark.glb'), 'MI_Bark');
  // A BMP as Unreal writes one: bottom-up BGR rows, 27 bytes padded to 28. Its top half is red, its bottom half green.
  const bmp = Buffer.alloc(54 + 16 * 28);
  bmp.write('BM');
  bmp.writeUInt32LE(54, 10);
  bmp.writeInt32LE(9, 18);
  bmp.writeInt32LE(16, 22);
  bmp.writeUInt16LE(24, 28);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 9; x++) bmp[54 + y * 28 + x * 3 + (y < 8 ? 1 : 2)] = 255;
  writeFileSync(join(f.dir, 'T_Rock.bmp'), bmp);
  const ingested = await f.cli('ingest', f.writeManifest('Forest', [
    { ...mesh('SM_Log'), media: [{ role: 'model', file: 'SM_Log.glb' }] },
    { path: '/Game/MI_Bark.MI_Bark', name: 'MI_Bark', kind: 'material', media: [{ role: 'material', file: 'MI_Bark.glb' }] },
    { path: '/Game/T_Bark.T_Bark', name: 'T_Bark', kind: 'texture', media: [{ role: 'texture', file: 'T_Bark.png' }] },
    { path: '/Game/T_Bark_ORM.T_Bark_ORM', name: 'T_Bark_ORM', kind: 'texture', media: [{ role: 'texture', file: 'T_Bark_ORM.png' }] },
    { path: '/Game/T_Rock.T_Rock', name: 'T_Rock', kind: 'texture', media: [{ role: 'texture', file: 'T_Rock.bmp' }] },
    { path: '/Game/Hit.Hit', name: 'Hit', kind: 'sound', media: [{ role: 'audio', file: 'Hit.wav' }] },
    { path: '/Game/Hit_Cue.Hit_Cue', name: 'Hit_Cue', kind: 'sound', metadata: { unrealClass: 'SoundCue', durationSeconds: 10000 } },
    { path: '/Game/Hit_Blend.Hit_Blend', name: 'Hit_Blend', kind: 'animation', metadata: { unrealClass: 'BlendSpace' } },
  ], { '/Game/Hit_Cue': { uses: ['/Game/Hit'], bytes: 1 }, '/Game/Hit': { uses: [], bytes: 1 } }));
  const found = await Promise.all(['SM_Log', 'MI_Bark', 'T_Bark', 'T_Bark_ORM', 'T_Rock', 'Hit'].map(name => f.cli('search', name)));
  const media = Object.fromEntries(found.map(({ results: [a] }) => [a.name, a.media[0]]));
  assert.deepEqual(Object.values(media).map(m => [m.role, extname(m.file)]).sort(),
    [['audio', '.ogg'], ['material', '.glb'], ['model', '.glb'], ['texture', '.webp'], ['texture', '.webp'], ['texture', '.webp']]);
  assert.equal(ingested.mediaBytes, Object.values(media).reduce((sum, m) => sum + m.bytes, 0));
  assert.deepEqual(await sharp(media.T_Bark.file).metadata().then(m => [m.width, m.height, m.format]), [1024, 512, 'webp']);
  const orm = (await sharp(media.T_Bark_ORM.file).raw().toBuffer()).subarray(0, 3);
  assert.ok([200, 100, 50].every((value, i) => Math.abs(orm[i] - value) <= 3), `ORM color kept, got ${[...orm]}`);
  const rock = await sharp(media.T_Rock.file).raw().toBuffer({ resolveWithObject: true });
  const pixel = y => [...rock.data.subarray(y * 9 * rock.info.channels, y * 9 * rock.info.channels + 3)];
  const near = (y, rgb) => pixel(y).every((value, i) => Math.abs(value - rgb[i]) <= 16);
  assert.deepEqual([rock.info.width, rock.info.height], [9, 16]);
  assert.ok(near(0, [255, 0, 0]) && near(15, [0, 255, 0]), `BMP rows and channels in order, got ${pixel(0)} and ${pixel(15)}`);
  assert.equal(readFileSync(media.Hit.file).subarray(0, 4).toString(), 'OggS');
  const [cue] = (await f.cli('search', 'Hit_Cue')).results;
  assert.deepEqual(cue.media, [media.Hit], 'a cue plays the wave it uses');
  assert.equal(cue.text, 'Name: Hit_Cue\nPath: /Game/Hit_Cue.Hit_Cue\nCaption: not analyzed yet\nKind: sound\nPack: Forest\nType: SoundCue\nLength: loops');
  assert.deepEqual((await f.cli('search', 'hit', '--hide-composites')).results.map(a => a.name), ['Hit'], 'hiding composites leaves each sound and clip once');
  await MeshoptDecoder.ready;
  const model = await new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder }).read(media.SM_Log.file);
  assert.deepEqual([model.getRoot().listTextures().length, model.getRoot().listMaterials().map(m => m.getName())], [0, ['MI_Bark']]);
  assert.ok(model.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('TEXCOORD_0'), 'UVs stay for the viewer to bind textures');
  const baked = await new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder }).read(media.MI_Bark.file);
  assert.deepEqual(baked.getRoot().listTextures().map(texture => texture.getMimeType()), ['image/webp'], 'a baked material keeps its textures, as WebP');
});

test('tells the viewer which mesh an animation plays on and which textures fill each material slot', async t => {
  const f = fixture(t);
  await writeGlb(join(f.dir, 'SK_Ogre.glb'), 'MI_Skin');
  await writeGlb(join(f.dir, 'SK_Chief.glb'), 'MI_Chief');
  await writeGlb(join(f.dir, 'MI_Baked.glb'), 'MI_Baked');
  await writeRig(join(f.dir, 'A_Walk.glb'), ['pelvis', 'spine'], true);
  await writeRig(join(f.dir, 'SK_Human.glb'), ['pelvis', 'spine']);
  await f.cli('ingest', f.writeManifest('Humans', [
    { path: '/Game/SK_Human.SK_Human', name: 'SK_Human', kind: 'skeletal-mesh', media: [{ role: 'model', file: 'SK_Human.glb' }] },
  ]));
  for (const name of ['T_Skin', 'T_Skin_N']) {
    await sharp({ create: { width: 4, height: 4, channels: 3, background: '#808080' } }).png().toFile(join(f.dir, `${name}.png`));
  }
  const texture = name => ({ path: `/Game/${name}.${name}`, name, kind: 'texture', media: [{ role: 'texture', file: `${name}.png` }] });
  const skeleton = "/Script/Engine.Skeleton'/Game/S_Ogre.S_Ogre'";
  await f.cli('ingest', f.writeManifest('Ogres', [
    // A pack that forbids exporting textures has only the thumbnail, which stands in for the full image.
    texture('T_Skin'), { path: '/Game/T_Skin_N.T_Skin_N', name: 'T_Skin_N', kind: 'texture', previews: ['T_Skin_N.png'] },
    { path: '/Game/M_Skin.M_Skin', name: 'M_Skin', kind: 'material', metadata: { textureMaps: { baseColor: '/Game/T_Skin.T_Skin', normal: '/Game/T_Skin.T_Skin' } } },
    { path: '/Game/MI_Skin.MI_Skin', name: 'MI_Skin', kind: 'material', metadata: { parent: '/Game/M_Skin.M_Skin', textureMaps: { normal: '/Game/T_Skin_N.T_Skin_N' } } },
    { path: '/Game/MI_Baked.MI_Baked', name: 'MI_Baked', kind: 'material', metadata: { parent: '/Game/M_Skin.M_Skin', textureMaps: { normal: '/Game/T_Skin_N.T_Skin_N' } },
      media: [{ role: 'material', file: 'MI_Baked.glb' }] },
    { path: '/Game/SK_Ogre.SK_Ogre', name: 'SK_Ogre', kind: 'skeletal-mesh',
      metadata: { Skeleton: skeleton, materialSlots: ['/Game/MI_Skin.MI_Skin', null], Triangles: 1000 }, media: [{ role: 'model', file: 'SK_Ogre.glb' }] },
    { path: '/Game/A_Walk.A_Walk', name: 'A_Walk', kind: 'animation', metadata: { Skeleton: skeleton }, media: [{ role: 'animation', file: 'A_Walk.glb' }] },
    { path: '/Game/SK_Ogre_Chief.SK_Ogre_Chief', name: 'SK_Ogre_Chief', kind: 'skeletal-mesh', metadata: { Skeleton: skeleton },
      media: [{ role: 'model', file: 'SK_Chief.glb' }] },
    { path: '/Game/BS_Walk.BS_Walk', name: 'BS_Walk', kind: 'animation', metadata: { unrealClass: 'BlendSpace', Skeleton: skeleton } },
    // First by path, but a part, a skin, a mesh without textures and a demo mannequin don't play animations by default.
    { path: '/Game/Arms/SK_Arms.SK_Arms', name: 'SK_Arms', kind: 'skeletal-mesh',
      metadata: { Skeleton: skeleton, materialSlots: ['/Game/MI_Skin.MI_Skin'], Triangles: 100 }, media: [{ role: 'model', file: 'SK_Chief.glb' }] },
    { path: '/Game/Frost/SK_Ogre_Frost.SK_Ogre_Frost', name: 'SK_Ogre_Frost', kind: 'skeletal-mesh',
      metadata: { Skeleton: skeleton, materialSlots: ['/Game/MI_Skin.MI_Skin'], Triangles: 1100 }, media: [{ role: 'model', file: 'SK_Chief.glb' }] },
    { path: '/Game/Base/SK_Ogre_Base.SK_Ogre_Base', name: 'SK_Ogre_Base', kind: 'skeletal-mesh', metadata: { Skeleton: skeleton },
      media: [{ role: 'model', file: 'SK_Chief.glb' }] },
    { path: '/Game/Demo/SK_Mannequin.SK_Mannequin', name: 'SK_Mannequin', kind: 'skeletal-mesh',
      metadata: { Skeleton: skeleton, materialSlots: ['/Game/MI_Skin.MI_Skin'] }, media: [{ role: 'model', file: 'SK_Chief.glb' }] },
  ], { '/Game/BS_Walk': { uses: ['/Game/A_Walk'], bytes: 1 }, '/Game/A_Walk': { uses: [], bytes: 1 } }));
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite') } });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const scene = async (path, mesh = '') => (await fetch(new URL(`/api/scene?${new URLSearchParams({ pack: 'Ogres', path, mesh })}`, url))).json();
  const file = async name => {
    const asset = (await f.cli('search', name)).results.find(a => a.name === name);
    return (asset.media[0]?.file ?? asset.previews[0]).replace(/.*[\\/]/, '/previews/');
  };

  const walk = await scene('/Game/A_Walk.A_Walk');
  assert.deepEqual(walk, {
    model: await file('SK_Ogre'),
    animation: await file('A_Walk'),
    materials: { MI_Skin: { baseColor: await file('T_Skin'), normal: await file('T_Skin_N') } },
    mesh: { pack: 'Ogres', path: '/Game/SK_Ogre.SK_Ogre', name: 'SK_Ogre' },
  });
  assert.deepEqual(await scene('/Game/BS_Walk.BS_Walk'), walk, 'a blend space plays the clip it uses');
  const links = await (await fetch(new URL(`/api/links?${new URLSearchParams({ pack: 'Ogres', path: '/Game/A_Walk.A_Walk' })}`, url))).json();
  assert.equal(links.skeleton, skeleton);
  assert.deepEqual(links.animations.map(a => a.name), ['BS_Walk'], 'an animation lists the others on its skeleton');
  assert.equal(links.mesh.path, '/Game/SK_Ogre.SK_Ogre', 'an animation links to the mesh it plays on');
  const opened = await (await fetch(new URL(`/api/asset?${new URLSearchParams({ pack: 'Ogres', path: '/Game/SK_Ogre.SK_Ogre' })}`, url))).json();
  assert.deepEqual([opened.name, opened.facts[0]], ['SK_Ogre', ['Kind', 'skeletal mesh']], 'a link opens an asset by pack and path');
  assert.deepEqual((await f.cli('search', '--skeleton', skeleton)).results.map(a => a.name).sort(), ['A_Walk', 'BS_Walk', 'SK_Arms', 'SK_Mannequin', 'SK_Ogre', 'SK_Ogre_Base', 'SK_Ogre_Chief', 'SK_Ogre_Frost']);
  const { rig, fits } = await (await fetch(new URL(`/api/fitting?${new URLSearchParams({ pack: 'Ogres', path: '/Game/A_Walk.A_Walk' })}`, url))).json();
  assert.deepEqual([rig, fits.map(a => a.name)], [null, ['SK_Ogre', 'SK_Arms', 'SK_Mannequin', 'SK_Ogre_Base', 'SK_Ogre_Chief', 'SK_Ogre_Frost']], 'its default mesh leads the others it can play on');
  assert.equal(fits[0].media[0].file, await file('SK_Ogre'));
  const chief = await scene('/Game/A_Walk.A_Walk', 'Ogres\n/Game/SK_Ogre_Chief.SK_Ogre_Chief');
  assert.deepEqual([chief.mesh.name, chief.model], ['SK_Ogre_Chief', await file('SK_Ogre_Chief')], 'the chosen mesh plays it');
  assert.equal((await scene('/Game/A_Walk.A_Walk', 'Humans\n/Game/SK_Human.SK_Human')).mesh.name, 'SK_Ogre', 'a chosen mesh with other bones is passed over');
  assert.deepEqual((await scene('/Game/M_Skin.M_Skin')).materials, { M_Skin: { baseColor: await file('T_Skin'), normal: await file('T_Skin') } });
  assert.deepEqual((await scene('/Game/MI_Baked.MI_Baked')).materials, { MI_Baked: { material: await file('MI_Baked') } }, 'a baked material replaces its texture maps');
  assert.deepEqual(await (await fetch(new URL('/api/mannequin', url))).json(), { model: await file('SK_Mannequin') }, 'the mannequin stands in for a person');
});

test('renders models, animations and textured materials into pictures once',
  { skip: !process.env.SUPPLYDROP_CHROME && process.platform !== 'win32' && 'set SUPPLYDROP_CHROME to a Chromium' }, async t => {
  const f = fixture(t);
  await writeGlb(join(f.dir, 'SK_Ogre.glb'), 'M_Skin');
  await writeRig(join(f.dir, 'A_Walk.glb'), ['pelvis', 'spine'], true);
  await sharp({ create: { width: 4, height: 4, channels: 3, background: '#a04020' } }).png().toFile(join(f.dir, 'T_Skin.png'));
  // Thumbnails: one Unreal drew with its grey stand-in material, and one with the real material.
  await sharp({ create: { width: 8, height: 8, channels: 3, background: '#808080' } }).png().toFile(join(f.dir, 'grey.png'));
  await sharp({ create: { width: 8, height: 8, channels: 3, background: '#b03020' } }).png().toFile(join(f.dir, 'red.png'));
  const skeleton = "/Script/Engine.Skeleton'/Game/S_Ogre.S_Ogre'";
  await f.cli('ingest', f.writeManifest('Ogres', [
    { path: '/Game/T_Skin.T_Skin', name: 'T_Skin', kind: 'texture', media: [{ role: 'texture', file: 'T_Skin.png' }] },
    { path: '/Game/M_Skin.M_Skin', name: 'M_Skin', kind: 'material', previews: ['red.png'], metadata: { textureMaps: { baseColor: '/Game/T_Skin.T_Skin' } } },
    { path: '/Game/M_Bare.M_Bare', name: 'M_Bare', kind: 'material' },
    { path: '/Game/SK_Ogre.SK_Ogre', name: 'SK_Ogre', kind: 'skeletal-mesh', previews: ['grey.png'],
      metadata: { Skeleton: skeleton, materialSlots: ['/Game/M_Skin.M_Skin'] }, media: [{ role: 'model', file: 'SK_Ogre.glb' }] },
    { path: '/Game/A_Walk.A_Walk', name: 'A_Walk', kind: 'animation', previews: ['red.png'], metadata: { Skeleton: skeleton }, media: [{ role: 'animation', file: 'A_Walk.glb' }] },
  ]));
  const first = await f.cli('import');
  assert.deepEqual(first.rendered, { rendered: 3, failed: 0 }, 'a material without textures keeps its thumbnail');
  assert.deepEqual(first.steps.render, { none: 1, done: 4 });
  assert.deepEqual((await f.cli('import')).rendered, { rendered: 0, failed: 0 }, 'rendered assets are not drawn again');
  const shown = async name => (await f.cli('search', name)).results.find(a => a.name === name).previews.map(p => extname(p));
  assert.deepEqual(await shown('SK_Ogre'), ['.webp', '.png'], 'a grey thumbnail gives way to the colored render');
  assert.deepEqual(await shown('M_Skin'), ['.png'], 'a thumbnail with its material stays');
  assert.deepEqual(await shown('A_Walk'), ['.webp', '.png'], 'an animation shows the render, even over a colored thumbnail');
  const db = new DatabaseSync(join(f.dir, 'catalog.sqlite'), { readOnly: true });
  t.after(() => db.close());
  const row = db.prepare("SELECT * FROM assets WHERE name = 'A_Walk'").get();
  const input = labelInput(row);
  assert.deepEqual([input.image, row.previewKey], [JSON.parse(row.media)[2].file, JSON.parse(row.media)[2].file], 'labeled from its poses');
  assert.match(input.subject, /^animation named "A_Walk", in place, shown as six poses .*describe the motion/);
  const [walk] = (await f.cli('search', 'A_Walk')).results;
  assert.deepEqual(walk.media.map(m => [m.role, extname(m.file)]), [['animation', '.glb'], ['render', '.webp'], ['poses', '.webp']]);
  assert.equal(typeof walk.media[2].travel, 'number');
  const sheet = await sharp(walk.media[2].file).metadata();
  assert.equal(sheet.width / sheet.height, 3 / 2, 'six poses in three columns');
  const [ogre] = (await f.cli('search', 'SK_Ogre')).results;
  const { channels } = await sharp(ogre.media[1].file).stats();
  assert.ok(channels[0].max > channels[2].max, 'the mesh is drawn with its reddish texture');
});

test('finds a mesh by the names of what it uses and lists uses and used-by links', async t => {
  const f = fixture(t);
  const material = { path: '/Game/Props/MI_Moss.MI_Moss', name: 'MI_Moss', kind: 'material' };
  await f.cli('ingest', f.writeManifest('Ruins', [mesh('SM_Pillar'), material], {
    '/Game/Props/SM_Pillar': { uses: ['/Game/Props/MI_Moss'], bytes: 900 },
    '/Game/Props/MI_Moss': { uses: ['/Game/Props/MF_Blend'], bytes: 200 },
    '/Game/Props/MF_Blend': { uses: [], bytes: 50 },
  }));
  assert.deepEqual((await f.cli('search', 'moss')).results.map(a => a.name), ['MI_Moss', 'SM_Pillar']);

  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite') } });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const links = await (await fetch(new URL(`/api/links?${new URLSearchParams({ pack: 'Ruins', path: material.path })}`, url))).json();
  assert.deepEqual(links.uses, [{ path: '/Game/Props/MF_Blend', name: 'MF_Blend' }]);
  assert.deepEqual(links.usedBy.map(a => [a.name, a.kind]), [['SM_Pillar', 'static-mesh']]);

  await f.cli('ingest', f.writeManifest('Ruins', [mesh('SM_Pillar'), material]));
  assert.deepEqual((await f.cli('search', 'moss')).results.map(a => a.name), ['MI_Moss']);
});

test('browse.adding: plans dependency closures and streams page and CLI fetches', async t => {
  const f = fixture(t);
  const metadata = { fabTitle: 'Ruins', fabUrl: 'https://www.fab.com/listings/ruins', fabEngineVersion: 'UE_5.8' };
  await f.cli('ingest', f.writeManifest('Ruins', [{ ...mesh('SM_Pillar'), metadata }, { ...mesh('SM_Loose'), metadata }], {
    '/Game/Props/SM_Pillar': { uses: ['/Game/Props/MI_Moss'], bytes: 900 },
    '/Game/Props/MI_Moss': { uses: ['/Game/Props/T_Moss'], bytes: 200 },
    '/Game/Props/T_Moss': { uses: [], bytes: 5000 },
  }));
  const project = join(f.dir, 'Game', 'Game.uproject');
  mkdirSync(join(f.dir, 'Game', 'Content', 'Props'), { recursive: true });
  writeFileSync(project, JSON.stringify({ EngineAssociation: '5.9' }));
  assert.deepEqual((await f.cli('projects', 'add', join(f.dir, 'Game'))).projects, [{ name: 'Game', file: project, engine: '5.9' }]);
  await assert.rejects(f.cli('projects', 'add', join(f.dir, 'Nowhere.uproject')), /No Unreal project/);
  const plan = (...args) => f.cli('fetch', '--project', 'Game', '--pack', 'Ruins', '--path', ...args);

  const planned = await plan('/Game/Props/SM_Pillar.SM_Pillar');
  assert.deepEqual(planned.blockers, []);
  assert.deepEqual(planned.packs[0].packages.map(p => p.package), ['/Game/Props/SM_Pillar', '/Game/Props/MI_Moss', '/Game/Props/T_Moss']);
  assert.equal(planned.packs[0].bytes, 6100);
  assert.equal(planned.packs[0].engineVersion, 'UE_5.8');
  assert.equal(planned.packs[0].downloadBytes, null);
  assert.equal(planned.packs[0].indexedPackBytes, 6100);
  const db = new DatabaseSync(join(f.dir, 'catalog.sqlite'));
  initQueue(db);
  db.prepare("INSERT INTO fab_queue (id,title,url,engine,estimatedBytes) VALUES ('Ruins','Ruins',?,'UE_5.8',20000)").run(metadata.fabUrl);
  db.close();
  planned.packs[0].downloadBytes = 20000;
  assert.deepEqual(await plan('/Game/Props/SM_Pillar.SM_Pillar'), planned);

  writeFileSync(join(f.dir, 'Game', 'Content', 'Props', 'T_Moss.uasset'), '');
  assert.deepEqual((await plan('/Game/Props/SM_Pillar.SM_Pillar')).conflicts.map(c => c.package), ['/Game/Props/T_Moss']);
  assert.match((await plan('/Game/Props/SM_Loose.SM_Loose')).blockers[0], /no dependency graph/);
  writeFileSync(project, JSON.stringify({ EngineAssociation: '5.7' }));
  assert.match((await plan('/Game/Props/SM_Pillar.SM_Pillar')).blockers.join(), /needs Unreal 5.8 or newer/);
  await assert.rejects(plan('/Game/Props/SM_Nope.SM_Nope'), /Unknown asset/);
  writeFileSync(project, JSON.stringify({ EngineAssociation: '5.9' }));

  // The staged pack is authoritative: here the texture also needs a mask the catalog did not know about.
  const worker = join(f.dir, 'stage.mjs');
  writeFileSync(worker, `#!${process.execPath}
import { mkdirSync, writeFileSync } from 'node:fs';
const { manifest, purpose, picked } = JSON.parse(process.argv[2]);
if (purpose !== 'fetch' || JSON.stringify(picked) !== '["/Game/Props/SM_Pillar.SM_Pillar"]') throw new Error('Expected a fetch-only stage for the picked asset');
console.error('status: downloading');
console.error('transfer: 1000 100');
await new Promise(done => setTimeout(done, 250));
console.error('status: reading dependencies');
console.error('progress: fake dependencies ready');
mkdirSync('Content/Props', { recursive: true });
for (const file of ['SM_Pillar.uasset', 'MI_Moss.uasset', 'T_Moss.uasset', 'T_Moss.ubulk', 'T_Mask.uasset', 'SM_Other.uasset']) writeFileSync('Content/Props/' + file, file);
writeFileSync(manifest, JSON.stringify({ packages: {
  '/Game/Props/SM_Pillar': { uses: ['/Game/Props/MI_Moss'], bytes: 1 }, '/Game/Props/MI_Moss': { uses: ['/Game/Props/T_Moss'], bytes: 1 },
  '/Game/Props/T_Moss': { uses: ['/Game/Props/T_Mask'], bytes: 1 }, '/Game/Props/T_Mask': { uses: [], bytes: 1 } } }));
`, { mode: 0o700 });
  rmSync(join(f.dir, 'Game', 'Content', 'Props', 'T_Moss.uasset'));
  const scratch = join(f.dir, 'scratch');
  const applied = await plan('/Game/Props/SM_Pillar.SM_Pillar', '--apply', '--stage-worker', worker, '--scratch', scratch, '--cache', join(f.dir, 'cache'));
  assert.deepEqual(applied.copied, [{ pack: 'Ruins', assets: ['/Game/Props/SM_Pillar.SM_Pillar'], packages: 4, files: 5, kept: null }]);
  assert.deepEqual(readdirSync(join(f.dir, 'Game', 'Content', 'Props')).sort(),
    ['MI_Moss.uasset', 'SM_Pillar.uasset', 'T_Mask.uasset', 'T_Moss.uasset', 'T_Moss.ubulk']);
  assert.deepEqual(readdirSync(scratch), []);
  assert.match((await plan('/Game/Props/SM_Pillar.SM_Pillar')).blockers.join(), /already exist/);

  // The page plans and adds to listed projects only, one add at a time in the background.
  const other = join(f.dir, 'Other', 'Other.uproject');
  mkdirSync(join(f.dir, 'Other', 'Content'), { recursive: true });
  writeFileSync(other, JSON.stringify({ EngineAssociation: '5.9' }));
  // The settings file supplies what adding needs, so serve takes no flags for it.
  const settings = { XDG_CONFIG_HOME: join(f.dir, 'config') };
  mkdirSync(join(f.dir, 'config', 'supplydrop'), { recursive: true });
  writeFileSync(join(f.dir, 'config', 'supplydrop', 'config.json'), JSON.stringify({ stageWorker: worker, scratch, cache: join(f.dir, 'cache') }));
  const config = await run(process.execPath, [cli, 'config'], { env: { ...process.env, ...settings } });
  assert.equal(JSON.parse(config.stdout).settings.scratch, scratch);
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'],
    { env: { ...process.env, ...settings, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite') } });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const post = async (path, body) => (await fetch(new URL(path, url), { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body) })).json();
  const target = { project: 'Other', pack: 'Ruins', path: '/Game/Props/SM_Pillar.SM_Pillar' };
  assert.match((await post('/api/fetch/plan', { ...target, project: 'Nope' })).error, /Unknown project/);
  assert.equal((await post('/api/projects', { add: other })).canApply, true);
  // Generate's notes belong to the same listed projects, and outlive taking one off the list.
  const brief = { general: 'Drowned ruins', cues: { Sound: 'Dripping stone' } };
  assert.match((await post('/api/projects', { brief: { project: 'Nope', ...brief } })).error, /Unknown project/);
  assert.match((await post('/api/projects', { brief: { project: 'Other', general: '', cues: { Smell: 'Moss' } } })).error, /Give a general note/);
  await post('/api/projects', { brief: { project: 'Other', general: '', cues: {} } });
  await post('/api/projects', { brief: { project: 'Other', ...brief } });
  await post('/api/projects', { remove: 'Other' });
  const noted = (await post('/api/projects', { add: other })).projects;
  assert.deepEqual(noted.map(p => [p.name, p.brief]), [['Game', undefined], ['Other', { revision: 2, ...brief }]]);
  assert.deepEqual((await post('/api/fetch/plan', target)).blockers, []);
  assert.equal((await fetch(new URL('/api/fetch', url), { method: 'POST', body: JSON.stringify(target) })).status, 415);
  const events = (await fetch(new URL('/api/fetch/events', url), { signal: AbortSignal.timeout(10_000) }))
    .body.pipeThrough(new TextDecoderStream()).getReader();
  const first = (await post('/api/fetch', target)).job;
  assert.equal(first.state, 'running');
  const second = (await post('/api/fetch', target)).job;
  assert.equal(second.state, 'queued');
  const jobAt = async id => (await (await fetch(new URL(`/api/fetch?id=${id}`, url))).json()).job;
  let job;
  do {
    await sleep(50);
    job = await jobAt(second.id);
  } while (job.state === 'queued' || job.state === 'running');
  assert.equal(job.state, 'failed');
  assert.match(job.error, /Fetch blocked: .*already exist/);
  assert.equal((await jobAt(first.id)).result.copied[0].files, 5);
  let stream = '';
  while (!/"state":"done"/.test(stream)) {
    const { done, value } = await events.read();
    assert.equal(done, false);
    stream += value;
  }
  await events.cancel();
  assert.match(stream, /event: snapshot\ndata: {"jobs":\[\]}/);
  assert.match(stream, /"bytes":1000,"bytesPerSecond":100/);
  const completed = stream.split('\n').filter(line => line.startsWith('data: ') && line.includes('"state":"done"')).map(line => JSON.parse(line.slice(6))).at(-1);
  assert.deepEqual(completed.phases.map(phase => phase.name), ['queued', 'starting', 'downloading', 'dependencies', 'copying', 'rescanning', 'done']);
  assert.deepEqual(completed.picked, ['SM_Pillar']);
  assert.equal(completed.source, 'page');
  rmSync(join(f.dir, 'Other', 'Content', 'Props'), { recursive: true });
  const remote = ['fetch', '--server', new URL(url).port, '--project', 'Other', '--pack', 'Ruins', '--path', target.path];
  assert.deepEqual(await f.cli(...remote), { ...planned, project: other, content: join(f.dir, 'Other', 'Content') });
  await assert.rejects(f.cli(...remote, '--db', 'unused'), /Use --server or --db/);
  const { stdout, stderr } = await f.run(...remote, '--apply');
  assert.deepEqual(JSON.parse(stdout), { ...applied, project: other });
  assert.match(stderr, /Ruins: fake dependencies ready/);
  assert.match(stderr, /Ruins: copying 5 files/);
  await assert.rejects(f.cli(...remote, '--apply'), /Fetch blocked: .*already exist/);
  rmSync(join(f.dir, 'Other', 'Content', 'Props'), { recursive: true });
  writeFileSync(join(settings.XDG_CONFIG_HOME, 'supplydrop', 'config.json'), JSON.stringify({ port: Number(new URL(url).port) }));
  const defaultFetch = (...args) => run(process.execPath, [cli, 'fetch', '--project', 'Other', '--pack', 'Ruins', '--path', target.path, ...args],
    { env: { ...process.env, ...settings, SUPPLYDROP_DB: join(f.dir, 'nonexistent', 'catalog.sqlite') } });
  assert.equal(JSON.parse((await defaultFetch()).stdout).project, other);
  const implicit = await defaultFetch('--apply');
  assert.deepEqual(JSON.parse(implicit.stdout), { ...applied, project: other });
  assert.match(implicit.stderr, /\[\+\d+s\] Ruins: Reading dependencies/);
  const { jobs } = await f.cli('fetch', '--status', '--server', new URL(url).port);
  assert.deepEqual([jobs[0].source, jobs[0].state, jobs[0].picked], ['cli', 'done', ['SM_Pillar']]);
  assert.deepEqual((await post('/api/projects', { remove: 'Other' })).projects.map(p => p.name), ['Game']);
});

test('browse.add-set: a set of clips is added whole, and what the project has stays', async t => {
  const f = fixture(t);
  const clips = { Hero: ['A_Walk', 'A_Left'], Civil: ['A_Idle'] };
  for (const [pack, names] of Object.entries(clips)) {
    const metadata = { fabTitle: pack, fabUrl: `https://www.fab.com/listings/${pack}`, fabEngineVersion: 'UE_5.8' };
    await f.cli('ingest', f.writeManifest(pack, names.map(name => ({ ...mesh(name), kind: 'animation', metadata: { ...metadata, Skeleton: "/Script/Engine.Skeleton'/Game/Props/SK_Man.SK_Man'" } })),
      Object.fromEntries([...names.map(name => [`/Game/Props/${name}`, { uses: ['/Game/Props/SK_Man'], bytes: 1 }]), ['/Game/Props/SK_Man', { uses: [], bytes: 1 }]])));
  }
  const clip = (role, pack, name) => ({ role, pack, path: `/Game/Props/${name}.${name}` });
  const db = openCatalog(join(f.dir, 'catalog.sqlite'));
  saveMotionSet(db, { name: 'Guard', clips: [clip('Idle', 'Civil', 'A_Idle'), clip('Walk', 'Hero', 'A_Walk'), clip('Walk left', 'Hero', 'A_Left'), clip('Talk', 'Civil', 'A_Idle')] });
  db.close();
  const project = join(f.dir, 'Game', 'Game.uproject');
  const content = join(f.dir, 'Game', 'Content', 'Props');
  mkdirSync(content, { recursive: true });
  writeFileSync(project, JSON.stringify({ EngineAssociation: '5.9' }));
  writeFileSync(join(content, 'A_Walk.uasset'), 'mine');
  await f.cli('projects', 'add', project);
  const worker = join(f.dir, 'stage.mjs');
  writeFileSync(worker, `#!${process.execPath}
import { mkdirSync, writeFileSync } from 'node:fs';
const { manifest, picked, listingId } = JSON.parse(process.argv[2]);
mkdirSync('Content/Props', { recursive: true });
const packages = { '/Game/Props/SK_Man': { uses: [], bytes: 1 } };
for (const path of picked) packages[path.split('.')[0]] = { uses: ['/Game/Props/SK_Man'], bytes: 1 };
for (const name of Object.keys(packages)) writeFileSync(name.replace('/Game', 'Content') + '.uasset', listingId);
writeFileSync(manifest, JSON.stringify({ packages }));
`, { mode: 0o700 });
  const fetchSet = (...args) => f.cli('fetch', '--project', 'Game', '--set', 'Guard', ...args);
  const planned = await fetchSet();
  assert.deepEqual([planned.blockers, planned.conflicts, planned.present], [[], [], 1]);
  assert.deepEqual(planned.packs.map(pack => pack.packages.map(p => p.package)), [['/Game/Props/A_Idle', '/Game/Props/SK_Man'], ['/Game/Props/A_Left']]);
  const applied = await fetchSet('--apply', '--stage-worker', worker, '--scratch', join(f.dir, 'scratch'), '--cache', join(f.dir, 'cache'));
  assert.deepEqual(applied.copied.map(({ pack, packages }) => [pack, packages]), [['Civil', 2], ['Hero', 1]]);
  assert.equal(readFileSync(join(content, 'A_Walk.uasset'), 'utf8'), 'mine');
  assert.equal(readFileSync(join(content, 'SK_Man.uasset'), 'utf8'), 'Civil');
  assert.deepEqual((await fetchSet()).blockers, ['Everything here is already in the project']);
  rmSync(join(content, 'A_Left.uasset'));
  const { sets: [set] } = await f.cli('sets', 'Guard', '--project', 'Game');
  assert.deepEqual(set.clips.map(({ role, inProject }) => [role, inProject]),
    [['Idle', '/Game/Props/A_Idle'], ['Walk', '/Game/Props/A_Walk'], ['Walk left', null], ['Talk', '/Game/Props/A_Idle']]);
  await assert.rejects(f.cli('fetch', '--project', 'Game', '--set', 'Wolf'), /Unknown set Wolf/);
  // Civil's idle came on its own copy of the skeleton, which nothing links while the project is closed.
  assert.equal(applied.warning, undefined, 'the project names no characterSkeleton');
  writeFileSync(join(f.dir, 'Game', 'supplydrop.json'), JSON.stringify({ characterSkeleton: '/Game/Props/SK_Hero' }));
  writeFileSync(join(content, 'SK_Hero.uasset'), '/Game/Props/SK_Man_Arms\0');
  const skeletons = { character: '/Game/Props/SK_Hero', others: ['/Game/Props/SK_Man'] };
  assert.deepEqual((await fetchSet()).skeletons, skeletons);
  const again = await fetchSet('--apply', '--stage-worker', worker, '--scratch', join(f.dir, 'scratch'), '--cache', join(f.dir, 'cache'));
  assert.match(again.warning, /SK_Hero in Unreal and add \/Game\/Props\/SK_Man under Compatible Skeletons/);
  writeFileSync(join(content, 'SK_Hero.uasset'), '/Game/Props/SK_Man\0');
  assert.equal((await fetchSet()).skeletons, undefined, 'already linked');
  await assert.rejects(fetchSet('--list', 'tavern'), /Use --set alone/);
});

test('fetch stops a stalled dependency phase and retains the workspace', async t => {
  const f = fixture(t);
  const worker = join(f.dir, 'stall.mjs');
  const scratch = join(f.dir, 'scratch');
  const catalog = join(f.dir, 'catalog.sqlite');
  new DatabaseSync(catalog).close();
  writeFileSync(worker, `#!${process.execPath}
console.error('status: downloading');
setTimeout(() => console.error('status: reading dependencies'), 25);
setInterval(() => console.error('status: reading dependencies'), 50);
`, { mode: 0o700 });
  const seen = [];
  const plan = { blockers: [], packs: [{ pack: 'example', picked: ['/Game/X.X'] }] };
  // A repeated status line must not restart the same phase's timeout.
  await assert.rejects(applyFetch(plan, { worker, scratch, cache: f.dir, catalog,
    limits: { starting: 5000, downloading: 5000, dependencies: 200 }, onPhase: phase => seen.push(phase),
  }), /Fetch stalled in dependencies after 0.2 seconds; workspace kept at/);
  assert.deepEqual([...new Set(seen)], ['starting', 'downloading', 'dependencies']);
  assert.equal(readdirSync(scratch).length, 1);
});

test('fetches reuse original staging for 24 idle hours; unpinning restores the idle limit', async t => {
  const f = fixture(t);
  const pack = '15000000-0000-0000-0000-000000000000';
  const scratch = join(f.dir, 'scratch');
  const retained = join(scratch, 'fetch-cache', pack);
  const cache = join(f.dir, 'cache');
  const worker = join(f.dir, 'stage.mjs');
  const calls = join(f.dir, 'stages');
  const metadata = { fabUrl: `https://www.fab.com/listings/${pack}`, fabEngineVersion: 'UE_5.8' };
  const manifest = f.writeManifest(pack, ['SM_A', 'SM_B'].map(name => ({ ...mesh(name), metadata })), {
    '/Game/Props/SM_A': { uses: [], bytes: 1 }, '/Game/Props/SM_B': { uses: [], bytes: 1 },
  });
  await f.cli('ingest', manifest);
  writeFileSync(worker, `#!${process.execPath}
import { appendFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
const { manifest, picked, move } = JSON.parse(process.argv[2]);
if (move) {
  for (const [from, to] of Object.entries(move)) {
    const dest = to.replace('/Game/', 'Content/') + '.uasset';
    mkdirSync(dest.slice(0, dest.lastIndexOf('/')), { recursive: true });
    renameSync(from.replace('/Game/', 'Content/') + '.uasset', dest);
  }
} else {
  appendFileSync(${JSON.stringify(calls)}, 'stage\\n');
  mkdirSync('Content/Props', { recursive: true });
  for (const name of ['SM_A', 'SM_B']) writeFileSync('Content/Props/' + name + '.uasset', 'x');
  writeFileSync(manifest, JSON.stringify({ packages: { [picked[0].split('.')[0]]: { uses: [], bytes: 1 } } }));
}
`, { mode: 0o700 });
  const apply = async (name, pick, relocate = false) => {
    const dir = join(f.dir, name);
    mkdirSync(dir);
    const project = join(dir, `${name}.uproject`);
    writeFileSync(project, JSON.stringify({ EngineAssociation: '5.9' }));
    if (relocate) writeFileSync(join(dir, 'supplydrop.json'), JSON.stringify({ packsFolder: '/Game/Packs' }));
    const result = await f.cli('fetch', '--project', project, '--pack', pack, '--path', `/Game/Props/${pick}.${pick}`,
      '--apply', '--stage-worker', worker, '--scratch', scratch, '--cache', cache);
    assert.equal(readFileSync(join(dir, 'Content', ...(relocate ? ['Packs'] : []), 'Props', `${pick}.uasset`), 'utf8'), 'x');
    return result;
  };
  const stageCount = () => readFileSync(calls, 'utf8').trim().split('\n').length;
  const downloaded = () => f.cli('packs', '--scope', 'downloaded', '--scratch', scratch);
  const pin = value => f.cli('packs', 'set', pack, 'keep', String(value), '--scratch', scratch);
  const marker = join(retained, 'supplydrop-retained.json');
  const age = hours => {
    const past = new Date(Date.now() - hours * 3600_000);
    utimesSync(marker, past, past);
  };
  assert.equal((await apply('First', 'SM_A', true)).copied[0].kept, retained);
  assert.deepEqual(readdirSync(join(retained, 'Content', 'Props')).sort(), ['SM_A.uasset', 'SM_B.uasset']);
  assert.equal((await downloaded()).totals.retainedBytes, 2);
  age(23);
  const secondStarted = Date.now();
  assert.equal((await apply('Second', 'SM_B', true)).copied[0].kept, retained);
  assert.equal(stageCount(), 1);
  assert.ok(statSync(marker).mtimeMs >= secondStarted - 1000);

  age(25);
  assert.equal((await downloaded()).totals.packs, 0);
  await apply('AfterExpiry', 'SM_A');
  assert.equal(stageCount(), 2);

  await pin(true);
  age(25);
  await apply('Pinned', 'SM_B');
  assert.equal(stageCount(), 2);
  await f.cli('ingest', manifest);
  assert.equal((await downloaded()).totals.packs, 0);
  await apply('AfterUpdate', 'SM_A');
  assert.equal(stageCount(), 3);
  await pin(false);
  await pin(false);
  assert.equal(existsSync(retained), true);
  await apply('Unpinned', 'SM_A');
  assert.equal(stageCount(), 3);
  assert.equal((await downloaded()).totals.retainedBytes, 2);

  age(25);
  const unowned = join(scratch, 'fetch-cache', '16000000-0000-0000-0000-000000000000');
  mkdirSync(unowned);
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0', '--db', join(f.dir, 'catalog.sqlite'),
    '--stage-worker', worker, '--scratch', scratch, '--cache', cache]);
  t.after(() => server.kill());
  await once(server.stdout, 'data');
  assert.equal(existsSync(retained), false);
  assert.equal(existsSync(unowned), true);
});

test('browse.remove-kept: removes only owned copies under the scratch lock, without unpinning', async t => {
  const f = fixture(t);
  const file = join(f.dir, 'catalog.sqlite');
  const pack = '15000000-0000-0000-0000-000000000000';
  const scratch = join(f.dir, 'scratch');
  const cache = join(f.dir, 'cache');
  const workspace = join(f.dir, 'stage');
  const kept = join(scratch, 'fetch-cache', pack);
  const marker = join(kept, 'supplydrop-retained.json');
  await f.cli('ingest', f.writeManifest(pack, [mesh('Crate')]));
  await f.cli('packs', 'set', pack, 'keep', 'true');
  mkdirSync(join(cache, pack), { recursive: true });
  writeFileSync(join(cache, pack, 'original.zip'), 'zip');
  mkdirSync(kept, { recursive: true });
  const remove = () => f.cli('packs', 'remove', pack, '--scratch', scratch, '--db', file);
  await assert.rejects(remove(), /not owned by this catalog/);
  writeFileSync(marker, JSON.stringify({ pack, catalog: join(f.dir, 'another.sqlite') }));
  await assert.rejects(remove(), /not owned by this catalog/);
  assert.equal(existsSync(marker), true);
  rmSync(kept, { recursive: true });
  const makeCopy = () => {
    mkdirSync(join(workspace, 'Content'), { recursive: true });
    writeFileSync(join(workspace, 'Content', 'Crate.uasset'), 'data');
    const db = openCatalog(file);
    try { retainPack(db, scratch, pack, workspace, {}); } finally { db.close(); }
  };
  makeCopy();
  const lock = editorLock(file);
  try { await assert.rejects(remove(), /already using the scratch editor/); }
  finally { lock.close(); }
  assert.equal(existsSync(marker), true);
  const expected = { pack, freedBytes: 4, pinned: true };
  assert.deepEqual(await remove(), expected);
  assert.deepEqual(await remove(), { ...expected, freedBytes: 0 });

  makeCopy();
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0', '--db', file,
    '--stage-worker', embedder, '--scratch', scratch, '--cache', cache], {
    env: { ...process.env, SUPPLYDROP_EMBEDDER: embedder },
  });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data', { signal: AbortSignal.timeout(10_000) }))[0]);
  const port = new URL(url).port;
  assert.deepEqual(await f.cli('packs', 'remove', pack, '--server', port), expected);
  const { packs: [row] } = await f.cli('packs', pack, '--server', port);
  assert.deepEqual(row.retained, { path: null, bytes: 0 });
  assert.equal(row.preferences.keep, true);
  assert.equal(row.assets, 1);
  assert.equal(row.download.status, 'cached');
  assert.equal(readFileSync(join(cache, pack, 'original.zip'), 'utf8'), 'zip');
});

test('browse.download-pack: prepares without a project and stops without a half-kept copy', { timeout: 25_000 }, async t => {
  const f = fixture(t);
  const file = join(f.dir, 'catalog.sqlite');
  const [pack, slow] = ['17000000-0000-0000-0000-000000000000', '18000000-0000-0000-0000-000000000000'];
  const worker = join(f.dir, 'worker.mjs');
  const scratch = join(f.dir, 'scratch');
  const cache = join(f.dir, 'cache');
  const asset = mesh('Crate');
  for (const id of [pack, slow]) {
    const fabUrl = `https://www.fab.com/listings/${id}`;
    await f.cli('ingest', f.writeManifest(id, [{ ...asset, metadata: { fabUrl, fabEngineVersion: 'UE_5.8' } }], {
      '/Game/Props/Crate': { uses: [], bytes: 4 },
    }));
    const db = openCatalog(file);
    try {
      initQueue(db);
      queueAdd(db, [{ listingId: id, title: id === pack ? 'Crates' : 'Slow Crates', fabUrl, engineVersion: 'UE_5.8', estimatedBytes: id === pack ? 16 : 0 }]);
    } finally { db.close(); }
  }
  writeFileSync(worker, `#!${process.execPath}
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
const request = JSON.parse(process.argv[2]);
assert.ok(!('project' in request));
assert.deepEqual(request.picked, [${JSON.stringify(asset.path)}]);
assert.equal(request.purpose, 'fetch');
mkdirSync('Content/Props', { recursive: true });
writeFileSync('Content/Props/Crate.uasset', 'data');
console.error('status: downloading');
if (request.listingId === ${JSON.stringify(slow)}) await new Promise(resolve => setTimeout(resolve, 15_000));
writeFileSync(request.manifest, JSON.stringify({ packages: { '/Game/Props/Crate': { uses: [], bytes: 4 } } }));
`, { mode: 0o700 });
  const stage = ['--stage-worker', worker, '--scratch', scratch, '--cache', cache, '--min-free-gib', '1'];
  const path = join(scratch, 'fetch-cache', pack);
  const direct = (...args) => f.cli('packs', 'download', pack, '--db', file, ...stage, ...args);
  const plan = await direct('--plan');
  assert.equal(plan.destination, path);
  assert.equal(plan.downloadBytes, 16);
  assert.ok(plan.freeBytes > 0);
  assert.equal(existsSync(scratch), false);
  await assert.rejects(direct('--min-free-gib', '100000'), /Not enough free space/);
  assert.deepEqual(await direct('--no-pin'), { pack, path, pinned: false, reused: false });
  const db = openCatalog(file);
  try { assert.equal(JSON.parse(readFileSync(join(path, 'supplydrop-retained.json'))).revision, packRevision(db, pack)); }
  finally { db.close(); }

  const server = spawn(process.execPath, [cli, 'serve', '--port', '0', '--db', file, ...stage], {
    env: { ...process.env, SUPPLYDROP_EMBEDDER: embedder },
  });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data', { signal: AbortSignal.timeout(10_000) }))[0]);
  const port = new URL(url).port;
  assert.deepEqual(await f.cli('packs', 'download', pack, '--server', port), { pack, path, pinned: true, reused: true });
  const api = async (route, body) => {
    const response = await fetch(new URL(route, url), body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await api('/api/packs/download/plan', { pack: slow })).downloadBytes, null);
  const lock = editorLock(file);
  let job;
  try {
    ({ job } = await api('/api/packs/download', { pack: slow }));
    assert.equal(job.project, undefined);
    assert.equal(job.download, slow);
    assert.equal(job.phases.at(-1).name, 'queued');
  } finally { lock.close(); }
  const status = () => api(`/api/fetch?id=${job.id}`).then(({ job }) => job);
  const waitFor = async (check) => {
    for (let i = 0; i < 50; i++) {
      const current = await status();
      if (check(current)) return current;
      if (current.error) assert.fail(current.error);
      await sleep(100);
    }
    assert.fail('Download did not reach the expected phase');
  };
  await waitFor(current => current.phases.at(-1).name === 'downloading');
  await api('/api/fetch/stop', { id: job.id });
  await waitFor(current => current.state === 'stopped');
  assert.deepEqual(readdirSync(join(scratch, 'fetch-cache')), [pack]);
  assert.deepEqual(readdirSync(scratch), ['fetch-cache']);
});

test('fetch puts packs under the folder a project keeps them in, moved by the worker', async t => {
  const f = fixture(t);
  const metadata = { fabTitle: 'Ruins', fabUrl: 'https://www.fab.com/listings/ruins', fabEngineVersion: 'UE_5.8' };
  await f.cli('ingest', f.writeManifest('Ruins', [{ ...mesh('SM_Pillar'), metadata }], {
    '/Game/Props/SM_Pillar': { uses: ['/Game/Props/MI_Moss'], bytes: 1 },
    '/Game/Props/MI_Moss': { uses: [], bytes: 1 },
  }));
  const content = join(f.dir, 'Game', 'Content');
  mkdirSync(join(content, 'Packs', 'Props'), { recursive: true });
  writeFileSync(join(f.dir, 'Game', 'Game.uproject'), JSON.stringify({ EngineAssociation: '5.9' }));
  writeFileSync(join(f.dir, 'Game', 'supplydrop.json'), JSON.stringify({ packsFolder: '/Game/Packs' }));
  await f.cli('projects', 'add', join(f.dir, 'Game'));
  const plan = (...args) => f.cli('fetch', '--project', 'Game', '--pack', 'Ruins', '--path', '/Game/Props/SM_Pillar.SM_Pillar', ...args);

  const planned = await plan();
  assert.equal(planned.packsFolder, '/Game/Packs');
  assert.deepEqual(planned.packs[0].packages.map(p => [p.package, p.to]),
    [['/Game/Props/SM_Pillar', '/Game/Packs/Props/SM_Pillar'], ['/Game/Props/MI_Moss', '/Game/Packs/Props/MI_Moss']]);
  writeFileSync(join(content, 'Packs', 'Props', 'MI_Moss.uasset'), '');
  assert.deepEqual((await plan()).conflicts.map(c => c.package), ['/Game/Packs/Props/MI_Moss']);
  rmSync(join(content, 'Packs', 'Props', 'MI_Moss.uasset'));

  // The fake editor moves files; the real one also rewrites the paths the packages store.
  const worker = join(f.dir, 'stage.mjs');
  writeFileSync(worker, `#!${process.execPath}
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
const request = JSON.parse(process.argv[2]);
if (request.move) {
  for (const [from, to] of Object.entries(request.move)) {
    mkdirSync('Content/' + to.slice(6, to.lastIndexOf('/')), { recursive: true });
    renameSync('Content/' + from.slice(6) + '.uasset', 'Content/' + to.slice(6) + '.uasset');
  }
  console.error('progress: moved');
} else {
  mkdirSync('Content/Props', { recursive: true });
  for (const file of ['SM_Pillar.uasset', 'MI_Moss.uasset', 'SM_Other.uasset']) writeFileSync('Content/Props/' + file, file);
  writeFileSync(request.manifest, JSON.stringify({ assets: [], packages: {
    '/Game/Props/SM_Pillar': { uses: ['/Game/Props/MI_Moss'], bytes: 1 }, '/Game/Props/MI_Moss': { uses: [], bytes: 1 } } }));
}
`, { mode: 0o700 });
  const applied = await plan('--apply', '--stage-worker', worker, '--scratch', join(f.dir, 'scratch'), '--cache', join(f.dir, 'cache'));
  assert.deepEqual(applied.copied, [{ pack: 'Ruins', assets: ['/Game/Props/SM_Pillar.SM_Pillar'], packages: 2, files: 2, kept: null }]);
  assert.deepEqual(readdirSync(join(content, 'Packs', 'Props')).sort(), ['MI_Moss.uasset', 'SM_Pillar.uasset']);
  assert.equal(existsSync(join(content, 'Props')), false);

  writeFileSync(join(f.dir, 'Game', 'supplydrop.json'), JSON.stringify({ packsFolder: 'Packs' }));
  await assert.rejects(plan(), /packsFolder must be a folder under \/Game/);
});

test('fetch accepts repeated paths and names ambiguous packs locally and through the server', async t => {
  const f = fixture(t);
  const pillar = mesh('SM_Pillar');
  const crate = mesh('SM_Crate');
  const bench = mesh('SM_Bench');
  for (const [pack, assets] of [['Ruins', [pillar, crate]], ['Market', [bench, crate]]]) {
    await f.cli('ingest', f.writeManifest(pack, assets, Object.fromEntries(assets.map(({ path }) =>
      [path.split('.')[0], { uses: [], bytes: 1 }]))));
  }
  const project = join(f.dir, 'Game.uproject');
  writeFileSync(project, '{"EngineAssociation":"5.9"}');
  await f.cli('projects', 'add', project);
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite') } });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  for (const flags of [[], ['--server', new URL(url).port]]) {
    const plan = (...args) => f.cli('fetch', '--project', 'Game', ...flags, ...args);
    const multi = await plan('--path', pillar.path, '--path', bench.path, '--path', pillar.path);
    assert.deepEqual(multi.packs.map(({ pack, picked }) => [pack, picked]), [['Ruins', [pillar.path]], ['Market', [bench.path]]]);
    await assert.rejects(plan('--path', pillar.path, '--path', crate.path), /multiple packs: Market, Ruins.*--pack/);
    assert.deepEqual((await plan('--pack', 'Ruins', '--path', pillar.path, '--path', crate.path)).packs[0].picked, [pillar.path, crate.path]);
    await assert.rejects(plan('--pack', 'Ruins', '--path', bench.path), /Unknown asset: .* in pack Ruins/);
    await assert.rejects(plan('--list', 'existing', '--path', pillar.path), /Use either --list or --path/);
  }
  assert.equal(existsSync(join(f.dir, 'Content')), false);
});

test('interrupts a direct or server fetch, waits for the worker and releases the lock',
  { timeout: 15_000, skip: process.platform === 'win32' && 'custom worker uses POSIX signals' }, async t => {
  const f = fixture(t);
  const metadata = { fabTitle: 'Ruins', fabUrl: 'https://www.fab.com/listings/ruins', fabEngineVersion: 'UE_5.8' };
  const asset = mesh('SM_Pillar');
  await f.cli('ingest', f.writeManifest('Ruins', [{ ...asset, metadata }], { '/Game/Props/SM_Pillar': { uses: [], bytes: 1 } }));
  const project = join(f.dir, 'Game.uproject');
  writeFileSync(project, '{"EngineAssociation":"5.9"}');
  await f.cli('projects', 'add', project);
  const worker = join(f.dir, 'stage.mjs');
  const ready = join(f.dir, 'ready');
  const closed = join(f.dir, 'closed');
  writeFileSync(worker, `#!${process.execPath}
import { writeFileSync } from 'node:fs';
process.once('SIGTERM', () => setTimeout(() => {
  writeFileSync(${JSON.stringify(closed)}, 'closed');
  process.exit(130);
}, 200));
writeFileSync(${JSON.stringify(ready)}, 'ready');
setInterval(() => {}, 1000);
`, { mode: 0o700 });
  const target = ['--project', 'Game', '--path', asset.path, '--pack', 'Ruins', '--apply'];
  const stage = ['--stage-worker', worker, '--scratch', join(f.dir, 'scratch'), '--cache', join(f.dir, 'cache')];
  const file = join(f.dir, 'catalog.sqlite');
  const env = { ...process.env, SUPPLYDROP_DB: file, SUPPLYDROP_EMBEDDER: embedder };
  for (const mode of ['direct', 'server', 'page']) {
    const child = spawn(process.execPath, [cli, ...(mode === 'direct' ? ['fetch', '--db', file, ...target] : ['serve', '--port', '0']), ...stage], { env });
    t.after(() => child.kill());
    const exited = once(child, 'close');
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    let url, id;
    const post = (route, body) => fetch(new URL(route, url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (mode !== 'direct') {
      ({ url } = JSON.parse((await once(child.stdout, 'data'))[0]));
      const { job } = await (await post('/api/fetch', { project: 'Game', pack: 'Ruins', path: asset.path })).json();
      assert.equal(job.state, 'running');
      id = job.id;
    }
    while (!existsSync(ready) && child.exitCode === null) await sleep(25, undefined, { signal: t.signal });
    assert.ok(existsSync(ready), stderr);
    await assert.rejects(f.cli('fetch', ...target, ...stage), new RegExp(`scratch editor \\(PID ${child.pid}: .*${mode === 'direct' ? 'fetch' : 'serve'}`));
    if (mode === 'page') {
      assert.equal((await post('/api/fetch/stop', { id: 'other-job' })).status, 400);
      assert.deepEqual(await (await post('/api/fetch/stop', { id })).json(), { stopping: true });
      let job;
      do {
        await sleep(25, undefined, { signal: t.signal });
        ({ job } = await (await fetch(new URL(`/api/fetch?id=${id}`, url))).json());
      } while (job.state === 'stopping');
      assert.equal(job.state, 'stopped');
      assert.ok(existsSync(job.workspace));
    }
    child.kill(mode === 'direct' ? 'SIGINT' : 'SIGTERM');
    await exited;
    if (mode === 'direct') assert.match(stderr, /Fetch interrupted/);
    assert.equal(readFileSync(closed, 'utf8'), 'closed');
    assert.equal(existsSync(`${file}.queue-lock.owner`), false);
    assert.equal(existsSync(join(f.dir, 'Content')), false);
    rmSync(ready);
    rmSync(closed);
  }
});

test('asks a server that dropped the connection again, but never starts anything twice', async t => {
  const received = [];
  const server = createServer((req, res) => {
    received.push(req.method);
    if (received.length === 1 || req.method === 'POST') return req.socket.resetAndDestroy();
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ models: [] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = String(server.address().port);
  await run(process.execPath, [cli, 'models', 'list', '--server', port]);
  assert.deepEqual(received, ['GET', 'GET']);
  await assert.rejects(run(process.execPath, [cli, 'models', 'on', 'flux2', '--server', port]), /ECONNRESET|socket/);
  assert.deepEqual(received, ['GET', 'GET', 'POST']);
});

test('finds opaque mesh names from image captions, reuses unchanged previews, and invalidates changed inputs', async t => {
  const received = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    received.push([req.url, JSON.parse(raw)]);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ message: { content: JSON.stringify({ caption: 'Round terracotta planter.', tags: [' Pot ', 'pot', 'Jar'] }) } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const f = fixture(t, { SUPPLYDROP_OLLAMA_URL: `http://127.0.0.1:${server.address().port}` });
  const preview = join(f.dir, 'mesh.png');
  writeFileSync(preview, tinyPng);
  const record = mesh('SM_Prop_047', ['mesh.png']);
  await f.cli('ingest', f.writeManifest('Clutter', [record, mesh('SM_Prop_048', ['mesh.png']), mesh('SM_NoPreview')]));
  assert.equal((await f.cli('search', 'pots')).results.length, 0);
  const analysis = await f.cli('analyze', '--model', 'test-vision');
  assert.equal(analysis.analyzed, 2);
  assert.equal(analysis.reused, 1);
  assert.equal(received.length, 1);
  assert.equal(received[0][0], '/api/chat');
  assert.deepEqual(received[0][1].messages[0].images, [tinyPng.toString('base64')]);

  const { results, coverage } = await f.cli('search', 'pots', '--with-coverage');
  assert.equal(results.length, 2);
  assert.deepEqual(results[0].aiTags, ['pot', 'jar']);
  assert.deepEqual(coverage[0], { pack: 'Clutter', kind: 'static-mesh', total: 3, withPreviews: 2, analyzed: 2, unusable: 0 });
  assert.ok(existsSync(results[0].previews[0]));

  await f.cli('ingest', f.writeManifest('Clutter', [record]));
  assert.equal((await f.cli('analyze', '--model', 'test-vision')).selected, 0);
  writeFileSync(preview, Buffer.concat([tinyPng, Buffer.from([0])]));
  await f.cli('ingest', f.writeManifest('Clutter', [record]));
  assert.equal((await f.cli('search', 'pots')).results.length, 0);
  await f.cli('analyze', '--model', 'test-vision');
  assert.equal(received.length, 2);
});

test('sends retained previews to an OpenAI-compatible server after staging is removed', async t => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ url: req.url, body: JSON.parse(raw) });
    const content = JSON.stringify({ caption: 'A clay pot with a narrow mouth.', tags: ['pot'] });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
  const f = fixture(t);
  const preview = join(f.dir, 'mesh.png');
  writeFileSync(preview, tinyPng);
  const manifest = f.writeManifest('Scratch Pack', [mesh('SM_Prop_047', ['mesh.png'])]);
  await f.cli('ingest', manifest);
  rmSync(manifest);
  rmSync(preview);

  const analysis = await f.cli('analyze', '--openai-url', endpoint, '--model', 'flash-next-q4');
  assert.equal(analysis.analyzed, 1);
  assert.equal(analysis.analyzer, 'openai:flash-next-q4:mesh-v1');
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].body.model, 'flash-next-q4');
  assert.equal(requests[0].body.response_format.type, 'json_schema');
  assert.deepEqual(requests[0].body.messages[0].content[1], {
    type: 'image_url', image_url: { url: `data:image/png;base64,${tinyPng.toString('base64')}` },
  });
  assert.equal((await f.cli('search', 'pots')).results[0].name, 'SM_Prop_047');
});

test('serves searches limited to the chosen fields, with related matches only when meaning is one', async t => {
  const f = fixture(t);
  await f.cli('ingest', f.writeManifest('Dungeon', [mesh('SM_CookingPot'), mesh('SM_Iron_Cauldron'), mesh('SM_Brick')]));
  await f.cli('import');
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], {
    env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite'), SUPPLYDROP_EMBEDDER: embedder },
  });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const search = async query => (await (await fetch(new URL(`/api/search?${new URLSearchParams(query)}`, url))).json())
    .results.map(a => [a.name, a.match]);

  assert.deepEqual(await search({ q: 'pots', in: 'name,caption,tags,source' }), [['SM_CookingPot', 'direct']]);
  assert.deepEqual(await search({ q: 'pots', in: 'name,meaning' }), [['SM_CookingPot', 'direct'], ['SM_Iron_Cauldron', 'related']]);
  assert.deepEqual(await search({ q: 'pots', in: 'meaning' }), [['SM_CookingPot', 'related'], ['SM_Iron_Cauldron', 'related']]);

  const port = new URL(url).port;
  const flags = ['--pack', 'Dungeon', '--kind', 'static-mesh', '--limit', '1', '--offset', '1', '--with-coverage'];
  assert.deepEqual(await f.cli('search', 'pots', '--server', port, ...flags), await f.cli('search', 'pots', ...flags));
  const text = await f.cli('search', 'pots', '--server', port, '--text-only');
  assert.deepEqual(text, await f.cli('search', 'pots', '--text-only'));
  assert.deepEqual(text.results.map(asset => asset.match), ['direct']);
  await assert.rejects(f.cli('search', 'pots', '--server', port, '--db', 'unused'), /Use --server or --db/);
});

test('browse.kind-counts: Browse and CLI count all kinds in scope before text search and pagination', async t => {
  const f = fixture(t);
  const db = join(f.dir, 'catalog.sqlite');
  const clip = name => ({ ...mesh(name), kind: 'animation', metadata: { Skeleton: '/Game/Rig' } });
  const crate = mesh('Crate');
  await f.cli('ingest', f.writeManifest('Market', [crate, clip('Walk'), clip('Run')]));
  await f.cli('ingest', f.writeManifest('Private', [clip('Jump')]));
  await f.cli('ingest', f.writeManifest('Other', [mesh('Table')]));
  await f.cli('packs', 'set', 'Private', 'hidden', 'true');
  await f.cli('tag', crate.path, '--add', 'prop');
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], {
    env: { ...process.env, SUPPLYDROP_DB: db, SUPPLYDROP_EMBEDDER: embedder },
  });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const browse = async (params = {}) => {
    const response = await fetch(new URL(`/api/search?${new URLSearchParams({ coverage: '1', ...params })}`, url));
    assert.equal(response.status, 200);
    return response.json();
  };
  const pack = 'Market,Private';
  const expected = { animation: 2, 'static-mesh': 1 };
  const page = await browse({ q: 'crate', in: 'name', kind: 'static-mesh', pack, limit: '1', offset: '1' });
  assert.deepEqual(page.results, []);
  assert.deepEqual(page.kindCounts, expected);
  const flags = ['search', 'crate', '--in', 'name', '--pack', pack, '--kind', 'static-mesh', '--with-coverage', '--offset', '1'];
  assert.deepEqual((await f.cli(...flags, '--db', db)).kindCounts, expected);
  assert.deepEqual((await f.cli(...flags, '--server', new URL(url).port)).kindCounts, expected);
  assert.deepEqual((await browse({ packScope: 'hidden' })).kindCounts, { animation: 1 });
  assert.deepEqual((await browse({ pack, tag: 'prop' })).kindCounts, { 'static-mesh': 1 });
  assert.deepEqual((await browse({ pack, skeleton: '/Game/Rig' })).kindCounts, { animation: 2 });
  assert.equal((await browse({ coverage: '0' })).kindCounts, undefined);
});

test('browse.picks: list search filters results and counts kinds within the list', async t => {
  const f = fixture(t);
  const crate = mesh('Crate');
  const walk = { ...mesh('Walk'), kind: 'animation' };
  await f.cli('ingest', f.writeManifest('Market', [crate, walk, mesh('OtherCrate')]));
  await f.cli('ingest', f.writeManifest('Dungeon', [crate]));
  await f.cli('picks', 'favorites', '--add', crate.path, '--add', walk.path, '--pack', 'Market');
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], {
    env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite') },
  });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const browse = async (params = {}) => {
    const response = await fetch(new URL(`/api/search?${new URLSearchParams({ list: 'favorites', coverage: '1', ...params })}`, url));
    assert.equal(response.status, 200);
    return response.json();
  };
  const page = await browse({ kind: 'static-mesh' });
  assert.deepEqual(page.results.map(a => [a.pack, a.name]), [['Market', 'Crate']]);
  assert.deepEqual(page.kindCounts, { animation: 1, 'static-mesh': 1 });
  assert.deepEqual((await browse({ q: 'walk', in: 'name' })).results.map(a => a.name), ['Walk']);
  assert.deepEqual((await browse({ list: 'empty' })).results, []);
});

test('browse.selection-cli: reads and clears the browser selection without changing picks', async t => {
  const f = fixture(t);
  const { path, name } = mesh('SM_Crate');
  for (const pack of ['Market', 'Dungeon']) await f.cli('ingest', f.writeManifest(pack, [mesh(name)]));
  await f.cli('picks', 'tavern', '--add', path, '--pack', 'Market');
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], {
    env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite'), SUPPLYDROP_EMBEDDER: embedder },
  });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const selection = () => f.cli('selection', '--server', new URL(url).port);
  const publish = assets => fetch(new URL('/api/selection', url), { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ assets }) });
  assert.deepEqual(await selection(), { results: [] });
  const assets = [{ pack: 'Dungeon', path }, { pack: 'Market', path }];
  assert.equal((await publish(assets)).status, 200);
  assert.equal((await publish([{ pack: 'Missing', path }])).status, 400);
  assert.deepEqual(await selection(), { results: assets.map(asset => ({ ...asset, name })) });
  assert.equal((await publish([])).status, 200);
  assert.deepEqual(await selection(), { results: [] });
  assert.deepEqual((await f.cli('picks', 'tavern')).results.map(asset => asset.pack), ['Market']);
});

test('searches for stock mannequin clips and opts into demo meshes locally and over --server', async t => {
  const f = fixture(t);
  const metadata = { Skeleton: '/Game/Demo/UE5Rig.UE5Rig' };
  await f.cli('ingest', f.writeManifest('Demo', [
    { path: '/Game/SKM_Quinn.SKM_Quinn', name: 'SKM_Quinn', kind: 'skeletal-mesh', metadata },
    { path: '/Game/Hit.Hit', name: 'Hit', kind: 'animation', metadata },
  ]));
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], {
    env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite'), SUPPLYDROP_EMBEDDER: embedder },
  });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const port = new URL(url).port;
  for (const flags of [[], ['--server', port]]) {
    const names = async (...args) => (await f.cli('search', ...flags, ...args)).results.map(a => a.name);
    assert.deepEqual(await names('--kind', 'animation', '--skeleton', 'mannequin'), ['Hit']);
    const filtered = ['--kind', 'skeletal-mesh', '--min-animations', '1', '--with-animation', 'hit'];
    assert.deepEqual(await names(...filtered), []);
    assert.deepEqual(await names(...filtered, '--include-mannequin'), ['SKM_Quinn']);
  }
});

test('your tags filter searches with AND, stay apart from AI tags and outlast relabeling, locally and over --server', async t => {
  const f = fixture(t);
  const names = ['SM_Pod_Lid', 'SM_Pod_Base', 'SM_Cargo'];
  await f.cli('ingest', f.writeManifest('Orbital', names.map(name => mesh(name))));
  const db = new DatabaseSync(join(f.dir, 'catalog.sqlite'));
  db.prepare(`UPDATE assets SET caption = 'A glass dome.', tags = '["glass","dome"]' WHERE name = 'SM_Pod_Lid'`).run();
  db.close();
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], {
    env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite'), SUPPLYDROP_EMBEDDER: embedder },
  });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const remote = ['--server', new URL(url).port];
  const [lid, base, cargo] = names.map(name => mesh(name).path);

  const tagged = await f.cli('tag', lid, base, '--add', 'Sci Fi', '--add', 'premium');
  assert.deepEqual(tagged.results.map(a => a.userTags), [['premium', 'sci-fi'], ['premium', 'sci-fi']]);
  await f.cli('tag', cargo, '--add', 'sci-fi', ...remote);
  await f.cli('tag', base, '--remove', 'premium', ...remote);
  await assert.rejects(f.cli('tag', '/Game/Missing.Missing', '--add', 'x'), /Unknown asset/);
  await assert.rejects(f.cli('tag', lid), /Invalid arguments for tag/);
  for (const flags of [[], remote]) {
    const found = async (...args) => (await f.cli('search', ...flags, ...args)).results.map(a => a.name).sort();
    assert.deepEqual(await found('--tag', 'sci-fi'), ['SM_Cargo', 'SM_Pod_Base', 'SM_Pod_Lid']);
    assert.deepEqual(await found('--tag', 'sci-fi', '--tag', 'premium'), ['SM_Pod_Lid'], 'every tag must match');
    assert.deepEqual(await found('pod', '--ai-tag', 'glass'), ['SM_Pod_Lid']);
    assert.deepEqual(await found('premium', '--text-only'), ['SM_Pod_Lid'], 'words match your tags too');
    assert.deepEqual((await f.cli('tags', ...flags)).tags, [{ tag: 'sci-fi', assets: 3 }, { tag: 'premium', assets: 1 }]);
    assert.deepEqual((await f.cli('tags', '--ai', ...flags)).tags, [{ tag: 'dome', assets: 1 }, { tag: 'glass', assets: 1 }]);
  }
  const [found] = (await f.cli('search', '--tag', 'premium')).results;
  assert.deepEqual([found.userTags, found.aiTags], [['premium', 'sci-fi'], ['glass', 'dome']]);
  assert.match(found.text, /^Your tags: premium, sci-fi\nCaption: A glass dome\.\nAI tags: glass, dome$/m);

  writeFileSync(join(f.dir, 'mesh.png'), tinyPng);
  await f.cli('ingest', f.writeManifest('Orbital', [mesh('SM_Pod_Lid', ['mesh.png']), mesh('SM_Pod_Base'), mesh('SM_Cargo')]));
  const [relabeled] = (await f.cli('search', '--tag', 'premium')).results;
  assert.deepEqual([relabeled.userTags, relabeled.aiTags], [['premium', 'sci-fi'], []], 'a new picture clears only the AI tags');
});

test('browse.label-cli: labels set on the page reach an agent, locally and over --server', async t => {
  const f = fixture(t);
  await f.cli('ingest', f.writeManifest('Dungeon', [mesh('SM_Key'), mesh('SM_Chest')]));
  mkdirSync(join(f.dir, 'Game'));
  writeFileSync(join(f.dir, 'Game', 'Game.uproject'), '{}');
  await f.cli('projects', 'add', join(f.dir, 'Game', 'Game.uproject'));
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite') } });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const post = (project, assets) => fetch(new URL('/api/labels', url), { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, assets }) });
  const key = { pack: 'Dungeon', path: mesh('SM_Key').path };
  const saved = await (await post('Game', [{ ...key, label: 'Boss door key' }])).json();
  assert.deepEqual([saved.labels, saved.results[0].labels[0].label], [['Boss door key'], 'Boss door key']);
  assert.equal((await post('Unlisted', [{ ...key, label: 'x' }])).status, 400);
  assert.equal((await post('Game', [key])).status, 400);

  const remote = ['--server', new URL(url).port];
  const { labels } = await f.cli('labels', '--project', 'Game', ...remote);
  assert.deepEqual(labels.map(({ label, path, inProject }) => [label, path, inProject]), [['Boss door key', key.path, []]]);
  assert.deepEqual(await f.cli('labels', '--project', 'Game', '--db', join(f.dir, 'catalog.sqlite')), { labels });
  assert.deepEqual(await f.cli('labels', '--project', 'Game', '--since', labels[0].labeledAt, ...remote), { labels: [] });
  await assert.rejects(f.cli('labels', ...remote), /labels needs --project/);
  const labeled = await (await fetch(new URL('/api/search?labeled=1', url))).json();
  assert.deepEqual(labeled.results.map(asset => asset.name), ['SM_Key']);
});

test('serves the catalog to a browser and shares picked assets with agents', async t => {
  const f = fixture(t);
  writeFileSync(join(f.dir, 'mesh.png'), tinyPng);
  await f.cli('ingest', f.writeManifest('Dungeon', [mesh('SM_Prop_001', ['mesh.png']), mesh('SM_Prop_002')]));
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env: { ...process.env, SUPPLYDROP_DB: join(f.dir, 'catalog.sqlite') } });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);

  assert.match(await (await fetch(url)).text(), /Supplydrop/);
  const response = await fetch(new URL('/api/search?q=', url));
  assert.match(response.headers.get('server-timing'), /^catalog;dur=\d+\.\d, response;dur=\d+\.\d$/);
  const browse = await response.json();
  assert.deepEqual(browse.results.map(a => a.name), ['SM_Prop_001', 'SM_Prop_002']);
  const image = await fetch(new URL(browse.results[0].previews[0], url));
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), tinyPng);

  const pick = body => fetch(new URL('/api/picks', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await pick({ list: 'tavern', pack: 'Dungeon', path: browse.results[0].path, picked: true })).status, 200);
  assert.equal((await pick({ list: 'tavern', pack: 'Dungeon', path: '/Game/Missing', picked: true })).status, 400);
  const made = await fetch(new URL('/api/lists', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ list: 'empty' }) });
  assert.deepEqual((await made.json()).lists, [{ list: 'empty', assets: 0 }, { list: 'tavern', assets: 1 }], 'a new list is kept before it has picks');
  assert.deepEqual((await f.cli('picks')).lists, [{ list: 'empty', assets: 0 }, { list: 'tavern', assets: 1 }]);
  const picked = await f.cli('picks', 'tavern');
  assert.deepEqual(picked.results.map(a => a.path), [browse.results[0].path]);
  assert.equal(picked.results[0].previews[0], join(f.dir, 'catalog.sqlite.previews', `${browse.results[0].previews[0].split('/').pop()}`));
  const shared = await f.cli('picks', 'for-review', '--add', browse.results[0].path, '--add', browse.results[1].path);
  assert.deepEqual([shared.added, shared.results.length, shared.url], [2, 2, 'http://127.0.0.1:4317/?list=for-review&only=1'], 'an agent makes a list and gets a link to it');
  const remote = ['--server', new URL(url).port];
  assert.deepEqual(await f.cli('picks', 'tavern', ...remote), picked);
  assert.deepEqual(await f.cli('picks', ...remote), await f.cli('picks'));
  const remotePick = await f.cli('picks', 'remote', ...remote, '--add', browse.results[0].path, '--add', browse.results[1].path);
  assert.deepEqual(remotePick, { ...shared, list: 'remote', url: new URL('/?list=remote&only=1', url).href });
  await assert.rejects(f.cli('picks', ...remote, '--db', 'unused'), /Use --server or --db/);
  await assert.rejects(f.cli('fetch', ...remote, '--list', 'remote', '--project', 'Game', '--apply'), /Start serve with --stage-worker, --scratch and --cache/);
});

});
