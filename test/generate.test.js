import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openCatalog, search } from '../src/catalog.js';
import { customPacks } from '../src/custom-packs.js';
import { planFetch } from '../src/fetch.js';
import { generationJobs } from '../src/generate.js';
import { meshJobs } from '../src/mesh-generate.js';
import { addFolder, packId, scanFolders } from '../src/folders.js';
import { serve } from '../src/server.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fake = fileURLToPath(new URL('./fake-generate-worker.mjs', import.meta.url));
const tools = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version']).status === 0);

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'asset-browser-generation-'));
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  return { db, file, directory, previews: `${file}.previews` };
}

test('generate.target: custom packs include empty packs and reject unsafe names, duplicates and overlaps', t => {
  const { db, file, directory } = fixture(t);
  const packs = customPacks(db, file);
  assert.deepEqual(packs.list(), []);
  for (const name of ['../escape', '.hidden', 'C:\\escape', 'CON.txt', 'LPT¹', 'Name.', 'Name ', 'two..dots', '', 'a'.repeat(65)]) {
    assert.throws(() => packs.create(name), /Windows-safe/);
  }
  const pack = packs.create('Jail Foley');
  assert.deepEqual(packs.list(), [pack]);
  assert.equal(pack.sounds, 0);
  assert.throws(() => packs.create('jail FOLEY'), /already exists/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM folders').get().n, 1);
  const overlapping = join(directory, 'generated', 'nested');
  assert.throws(() => customPacks(db, file, overlapping).create('More Foley'), /overlaps/);
  assert.ok(!existsSync(overlapping));
  const separate = join(directory, 'regular-source');
  mkdirSync(separate);
  addFolder(db, separate);
  assert.throws(() => packs.target(separate), /custom pack/);
});

async function serveGeneration(t, { db, file, previews, embedder = null }) {
  const original = process.env.ASSET_BROWSER_GENERATE_WORKER;
  process.env.ASSET_BROWSER_GENERATE_WORKER = fake;
  const server = await serve(db, previews, 0, embedder, null, null, { file });
  if (original === undefined) delete process.env.ASSET_BROWSER_GENERATE_WORKER;
  else process.env.ASSET_BROWSER_GENERATE_WORKER = original;
  const port = server.address().port;
  t.after(async () => { await server.stopGeneration(); server.close(); });
  const read = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/${route}`, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  };
  return { port, read };
}

test('generate.model: warm and unload the model without starting a take', { timeout: 5000 }, async t => {
  const { port, read } = await serveGeneration(t, fixture(t));
  const stream = await fetch(`http://127.0.0.1:${port}/api/generate/events`);
  const reader = stream.body.getReader();
  let events = '';
  const waitForModel = async model => {
    const event = `event: model\ndata: "${model}"\n\n`;
    while (!events.includes(event)) {
      const { value, done } = await reader.read();
      assert.ok(!done, `stream ended before ${model}`);
      events += Buffer.from(value).toString();
    }
    events = events.slice(events.indexOf(event) + event.length);
  };
  try {
    assert.equal((await read('generate')).model, 'off');
    const warm = () => read('generate/model', { load: true });
    assert.deepEqual(await Promise.all([warm(), warm()]), [{ model: 'ready' }, { model: 'ready' }]);
    await waitForModel('loading');
    await waitForModel('ready');
    assert.deepEqual((await read('generate')).jobs, []);
    assert.deepEqual(await read('generate/model', { load: false }), { model: 'off' });
    await waitForModel('unloading');
    await waitForModel('off');
    assert.deepEqual(await warm(), { model: 'ready' });
  } finally { await reader.cancel(); }
});

test('generate.delete: delete only sound files owned by a custom pack', { skip: !tools }, async t => {
  const { db, file, directory, previews } = fixture(t);
  const { read } = await serveGeneration(t, { db, file, previews });
  const { pack } = (await read('custom-packs', { name: 'Foley' })).pack;
  const root = join(directory, 'generated', 'Foley');
  const nested = join(root, 'Doors');
  mkdirSync(nested);
  const path = 'Doors/latch.flac';
  const sound = join(nested, 'latch.flac');
  await exec('ffmpeg', ['-f', 'lavfi', '-i', 'sine=duration=0.5', sound]);
  writeFileSync(`${sound}.json`, 'unrelated user data');
  const { default: sharp } = await import('sharp');
  const picture = join(root, 'cover.png');
  await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toFile(picture);
  const ordinary = join(directory, 'regular-source');
  mkdirSync(join(ordinary, 'Foley'), { recursive: true });
  const ordinarySound = join(ordinary, 'Foley', 'latch.flac');
  copyFileSync(sound, ordinarySound);
  addFolder(db, ordinary);
  const outsidePack = packId(ordinary, 'Foley');
  await scanFolders(db, previews, { signal: new AbortController().signal, log() {} });

  const canDelete = async (pack, path) => (await read(`links?${new URLSearchParams({ pack, path })}`)).canDeleteSound;
  const remove = (pack, path) => read('custom-packs/delete-sound', { pack, path });
  assert.equal(await canDelete(pack, path), true);
  assert.equal(await canDelete(outsidePack, 'latch.flac'), false);
  assert.equal(await canDelete(pack, 'cover.png'), false);
  await assert.rejects(remove(outsidePack, 'latch.flac'), /Only sound files in custom packs/);
  await assert.rejects(remove(pack, 'cover.png'), /Only sound files in custom packs/);
  await assert.rejects(remove(pack, '../latch.flac'), /Only sound files in custom packs/);

  const moved = join(directory, 'moved');
  renameSync(nested, moved);
  symlinkSync(moved, nested, 'junction');
  await assert.rejects(remove(pack, path), /Only sound files in custom packs/);
  assert.ok(existsSync(join(moved, 'latch.flac')));
  rmSync(nested);
  renameSync(moved, nested);

  assert.deepEqual(await remove(pack, path), { deleted: true });
  assert.ok(!existsSync(sound));
  assert.equal(readFileSync(`${sound}.json`, 'utf8'), 'unrelated user data');
  assert.ok(existsSync(ordinarySound) && existsSync(picture));
  assert.equal((await read(`search?pack=${encodeURIComponent(pack)}&kind=sound`)).results.length, 0);
  assert.equal((await read('custom-packs')).packs[0].sounds, 0);
});

test('browse.search: a generated asset is found by a word that means the same as its description', { skip: !tools, timeout: 10_000 }, async t => {
  const { default: embedder } = await import('./fake-embedder.mjs');
  const { read } = await serveGeneration(t, { ...fixture(t), embedder });
  const { pack } = (await read('custom-packs', { name: 'Foley' })).pack;
  await read('generate', { pack, prompt: 'Something heavy falls into an old iron cauldron' });
  while ((await read('search')).results.length === 0) await sleep(20);
  let found = [];
  while (!found.length) found = (await read('search?q=vessel&in=meaning')).results;
  assert.equal(found[0].match, 'related');
});

test('generate.discard: preview drafts, pick only the wanted take, and discard on replacement or close', { skip: !tools, timeout: 10_000 }, async t => {
  const { directory, db, file, previews } = fixture(t);
  const { port, read } = await serveGeneration(t, { db, file, previews });
  const { pack } = (await read('custom-packs', { name: 'Foley' })).pack;
  const packDir = join(directory, 'generated', 'Foley');
  const start = async (input = {}) => (await read('generate', {
    draft: true, pack, prompt: 'Scraping latch', takes: 2, seed: 42, ...input,
  })).job;
  const waitFor = async (id, ready) => {
    for (;;) {
      const { jobs: [job] } = await read(`generate?id=${id}`);
      if (job && ready(job)) return job;
      await sleep(20);
    }
  };
  const preview = take => fetch(`http://127.0.0.1:${port}${take.preview}`);
  const pick = (id, take) => read('generate/pick', { id, take: take.id });
  const discard = id => read('generate/discard', { id });
  const first = await start();
  const { results: [wanted, unwanted] } = await waitFor(first.id, job => job.endedAt);
  assert.equal(Buffer.from(await (await preview(wanted)).arrayBuffer()).toString('ascii', 0, 4), 'OggS');
  assert.deepEqual(readdirSync(packDir), []);
  assert.equal((await read('search?q=scraping&in=source')).results.length, 0);

  const { take: saved } = await pick(first.id, wanted);
  assert.deepEqual(await pick(first.id, wanted), { take: saved });
  assert.equal(saved.preview, wanted.preview);
  assert.equal((await read('search?q=scraping&in=source')).results.length, 1);
  assert.equal(JSON.parse(readFileSync(`${saved.file}.json`, 'utf8')).seed, wanted.seed);
  // browse.add-sound: it goes into a project like the other generated assets.
  const project = join(directory, 'Game.uproject');
  writeFileSync(project, JSON.stringify({ EngineAssociation: '5.9' }));
  const { blockers, packs, generated } = planFetch(db, [saved], project);
  assert.deepEqual([blockers, packs], [[], []]);
  assert.deepEqual(generated, [{ pack, path: saved.path, kind: 'sound', sound: saved.file, to: `/Game/Generated/Foley/scraping_latch_${wanted.seed}` }]);
  assert.deepEqual(readdirSync(packDir).sort(), [saved.path, `${saved.path}.json`]);

  // A rejected submission must not discard the takes the user was reviewing.
  await assert.rejects(start({ replace: first.id, duration: 0 }), /Duration/);
  assert.equal((await preview(unwanted)).status, 200);
  const second = await start({ replace: first.id });
  assert.equal((await preview(unwanted)).status, 404);
  await assert.rejects(pick(first.id, unwanted), /no longer available/);
  const { results: [secondDraft] } = await waitFor(second.id, job => job.endedAt);
  await discard(second.id);
  assert.equal((await preview(secondDraft)).status, 404);

  // Closing mid-take must not expose the result when the worker finishes later.
  const active = await start({ prompt: 'slow', takes: 3 });
  await waitFor(active.id, job => job.progress === 'Generating take 1 of 3');
  await discard(active.id);
  const next = await start({ takes: 1 });
  await waitFor(next.id, job => job.endedAt);
  assert.deepEqual((await read(`generate?id=${active.id}`)).jobs, []);
  assert.deepEqual(readdirSync(packDir).sort(), [saved.path, `${saved.path}.json`]);
});

test('generate.closest: takes are scored against the description, and a picked take keeps its score', { skip: !tools, timeout: 15_000 }, async t => {
  const { db, file, previews } = fixture(t);
  process.env.ASSET_BROWSER_AUDIO_WORKER = fileURLToPath(new URL('./fake-audio-worker.mjs', import.meta.url));
  t.after(() => { delete process.env.ASSET_BROWSER_AUDIO_WORKER; });
  const { read } = await serveGeneration(t, { db, file, previews });
  const { pack } = (await read('custom-packs', { name: 'Foley' })).pack;
  const make = async takes => {
    const { job: { id } } = await read('generate', { draft: true, pack, prompt: 'Scraping latch', takes });
    for (;;) {
      const { jobs: [job] } = await read(`generate?id=${id}`);
      if (job.endedAt) return job;
      await sleep(20);
    }
  };
  const { id, results } = await make(2);
  assert.deepEqual(results.map(take => take.match), [0, 0.1]);
  assert.equal((await read('generate/pick', { id, take: results[1].id })).take.match, 0.1);
  assert.equal((await make(1)).results[0].match, undefined);
});

test('generate.saved: CLI, API and scan agree on saved, searchable, playable takes', { skip: !tools, timeout: 15_000 }, async t => {
  const { db, file, directory, previews } = fixture(t);
  const { port, read } = await serveGeneration(t, { db, file, previews });
  const run = async (...args) => JSON.parse((await exec(process.execPath, [cli, ...args], {
    env: { ...process.env, XDG_CONFIG_HOME: directory, ASSET_BROWSER_GENERATE_WORKER: fake },
  })).stdout);
  const { pack } = (await run('packs', 'create', 'Jail Foley', '--server', String(port))).pack;
  assert.deepEqual(await read('custom-packs'), await run('packs', 'custom', '--db', file));
  const prompt = 'Dry heavy key turns then unmistakeable reverberation';
  const { results } = await run('generate', prompt, '--pack', 'Jail Foley', '--duration', '1.5', '--takes', '2', '--seed', '123', '--stereo', '--server', String(port));
  assert.equal(results.length, 2);
  assert.deepEqual((await read('generate')).jobs[0].results, results);
  for (const [i, { path, file: wav, preview, seed }] of results.entries()) {
    assert.equal(seed, 123 + i);
    assert.match(path, /dry-heavy-key-turns-then_12[34]\.wav$/);
    assert.equal(readFileSync(wav).toString('ascii', 0, 4), 'RIFF');
    const sidecar = JSON.parse(readFileSync(`${wav}.json`, 'utf8'));
    assert.deepEqual([sidecar.prompt, sidecar.seed, sidecar.duration, sidecar.stereo, sidecar.model], [prompt, seed, 1.5, true, 'stabilityai/stable-audio-3-medium']);
    const playable = await fetch(`http://127.0.0.1:${port}${preview}`);
    assert.equal(playable.headers.get('content-type'), 'audio/ogg');
    assert.equal(Buffer.from(await playable.arrayBuffer()).toString('ascii', 0, 4), 'OggS');
  }
  const { results: [collision] } = await run('generate', prompt, '--pack', pack, '--seed', '123', '--db', file);
  assert.match(collision.path, /123-2\.wav$/);
  assert.deepEqual(Object.keys(collision), Object.keys(results[0]));
  assert.equal(JSON.parse(readFileSync(`${results[0].file}.json`, 'utf8')).duration, 1.5);
  assert.equal((await read('search?q=reverberation&in=source')).results.length, 3);
  assert.equal(readdirSync(join(directory, 'generated', 'Jail Foley')).length, 6);

  const rebuiltFile = join(directory, 'rebuilt.sqlite');
  const rebuilt = openCatalog(rebuiltFile);
  try {
    customPacks(rebuilt, rebuiltFile).registerExisting();
    await scanFolders(rebuilt, previews, { signal: new AbortController().signal, log() {} });
    const found = await search(rebuilt, 'reverberation', { fields: ['source'], limit: 30, offset: 0 }, previews);
    assert.equal(found.results.length, 3);
    assert.equal(found.results[0].metadata.generated.prompt, prompt);
  } finally { rebuilt.close(); }

  const outside = join(directory, 'outside.wav');
  writeFileSync(outside, 'leave this alone');
  const del = body => read('generated/delete', body);
  await assert.rejects(del({ pack: 'fab-pack', path: results[0].path }), /custom pack/);
  await assert.rejects(del({ pack, path: '../outside.wav' }), /generated WAV/);
  await assert.rejects(del({ pack, path: outside }), /generated WAV/);
  const plain = 'plain.wav';
  writeFileSync(join(directory, 'generated', 'Jail Foley', plain), readFileSync(results[0].file));
  await scanFolders(db, previews, { signal: new AbortController().signal, log() {} });
  await assert.rejects(del({ pack, path: plain }), /Only generated/);
  assert.deepEqual(await run('generated', 'delete', pack, results[0].path, '--server', String(port)), { deleted: true });
  assert.ok(!existsSync(results[0].file) && !existsSync(`${results[0].file}.json`) && existsSync(outside));
  assert.equal((await read('search?q=reverberation&in=source')).results.length, 2);
  assert.deepEqual(await read('custom-packs/delete-sound', { pack, path: results[1].path }), { deleted: true });
  assert.ok(!existsSync(results[1].file) && !existsSync(`${results[1].file}.json`));
  assert.deepEqual((await read('generate')).jobs[0].results, []);

  const stream = await fetch(`http://127.0.0.1:${port}/api/generate/events`);
  const reader = stream.body.getReader();
  try {
    assert.match(Buffer.from((await reader.read()).value).toString(), /event: snapshot/);
    const { job: active } = await read('generate', { pack, prompt: 'slow', takes: 3 });
    const { job: queued } = await read('generate', { pack, prompt: 'fail' });
    let seen = '';
    while (!seen.includes('Generating take 1 of 3')) seen += Buffer.from((await reader.read()).value);
    await assert.rejects(read('generate/model', { load: false }), /before unloading/);
    assert.deepEqual(await run('generate', '--stop', active.id, '--server', String(port)), { stopping: true });
    const since = Date.now();
    let jobs;
    do {
      ({ jobs } = await run('generate', '--status', '--server', String(port)));
      if (jobs.find(job => job.id === queued.id).endedAt) break;
      await sleep(25);
    } while (Date.now() - since < 4000);
    const stopped = jobs.find(job => job.id === active.id);
    const failed = jobs.find(job => job.id === queued.id);
    assert.equal(stopped.state, 'stopped');
    assert.equal(stopped.results.length, 1);
    assert.equal(failed.state, 'failed');
    assert.equal(failed.error, 'Fake model failure');
    await assert.rejects(read('generate', { pack, prompt: 'bad duration', duration: 0.1 }), /Duration/);
    await assert.rejects(read('generate', { pack, prompt: 'bad seed', seed: 4294967295, takes: 2 }), /Seed/);
  } finally { await reader.cancel(); }
});

test('generate.queue: sounds, meshes and motions wait in one line', { skip: !tools }, async t => {
  const { sounds, meshes, pack } = queueFixture(t);
  const crate = async () => {
    await meshes.draft({ action: 'new', kind: 'prop', prompt: 'A crate', size: 1, imageModel: 'flux2', takes: 1, check: false });
    return meshes.list().jobs[0];
  };
  const jobs = [await crate(), sounds.enqueue({ pack, prompt: 'slow', duration: 0.5 }), await crate()];
  await meshes.motion({ action: 'new', prompt: 'Walk', duration: 2, takes: 1 });
  await sounds.wait();
  const all = [...jobs, meshes.list().jobs[0]];
  assert.deepEqual(all.map(({ state, error }) => error ?? state), ['done', 'done', 'done', 'done']);
  // A mesh job stores its picture while the next job already has the GPU.
  assert.deepEqual(all.toSorted((a, b) => a.startedAt - b.startedAt), all, 'in order');
  assert.ok(all[2].startedAt >= jobs[1].endedAt, 'one at a time');
});

test('generate.queue-restart: what ran or waited goes on after a restart, once, but not what was stopped', async t => {
  const { meshes, open } = queueFixture(t);
  const make = prompt => meshes.motion({ action: 'new', prompt, duration: 2, takes: 1 });
  const first = await make('wait');
  const [second, stopped] = [await make('Walk'), await make('Run')];
  const jobOf = id => meshes.list().jobs.find(job => job.motion === id);
  while (jobOf(first.id).progress !== 'Waiting') await sleep(20);
  meshes.stop(jobOf(stopped.id).id);
  await meshes.shutdown();
  assert.deepEqual(meshes.drafts().motions.flatMap(({ takes }) => takes), []);

  const next = open();
  next.resume();
  assert.deepEqual(next.list().jobs.map(job => job.motion).reverse(), [first.id, second.id]);
  const other = open();
  other.resume();
  assert.deepEqual(other.list().jobs, []);
  next.stop(next.list().jobs.at(-1).id);
  await next.wait();
  assert.equal(next.drafts().motions.find(({ id }) => id === second.id).takes.length, 1);
});

function queueFixture(t) {
  const env = { ASSET_BROWSER_GENERATE_WORKER: fake, ASSET_BROWSER_MESH_WORKER: fileURLToPath(new URL('./fake-mesh-worker.mjs', import.meta.url)) };
  const before = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
  Object.assign(process.env, env);
  const directory = mkdtempSync(join(tmpdir(), 'asset-browser-queue-'));
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  const packs = customPacks(db, file);
  const { pack } = packs.create('Props');
  const sounds = generationJobs(db, `${file}.previews`, packs);
  const opened = [];
  const open = () => { opened.push(meshJobs(db, `${file}.previews`, packs, {}, sounds)); return opened.at(-1); };
  const meshes = open();
  t.after(async () => {
    await Promise.all([...opened.map(jobs => jobs.shutdown()), sounds.shutdown()]);
    db.close();
    rmSync(directory, { recursive: true, force: true });
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  });
  return { sounds, meshes, pack, open };
}
