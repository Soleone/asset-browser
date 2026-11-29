import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const embedder = fileURLToPath(new URL('./fake-embedder.mjs', import.meta.url));
const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBfoAAAAASUVORK5CYII=';
const listings = Array.from({ length: 3 }, (_, i) => {
  const listingId = `12345678-1234-1234-1234-00000000000${i + 1}`;
  return { listingId, title: `Clutter ${i + 1}`, fabUrl: `https://www.fab.com/listings/${listingId}`, engineVersion: 'UE_5.8' };
});

async function fixture(t, entries = listings.slice(0, 1)) {
  const root = await mkdtemp(join(tmpdir(), 'asset-browser-queue-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scratch = join(root, 'scratch');
  const cache = join(root, 'cache');
  const db = join(root, 'catalog.sqlite');
  const stageWorker = join(root, 'stage.mjs');
  const codex = join(root, 'codex.mjs');
  const log = join(root, 'run.log');
  await mkdir(cache);
  await writeFile(join(cache, 'keep'), 'unrelated cache');
  await writeFile(join(root, 'inventory.json'), JSON.stringify(entries));
  await writeFile(stageWorker, `#!${process.execPath}
import {appendFileSync, writeFileSync, renameSync} from 'node:fs';
import {setTimeout} from 'node:timers/promises';
const {listingId,manifest} = JSON.parse(process.argv[2]);
if (process.env.TEST_SKIP === listingId) { console.error('Fab listing is marked NoAI'); process.exit(3); }
appendFileSync(process.env.TEST_LOG, 'stage ' + listingId + '\\n');
const count = Number(process.env.TEST_MESHES || 1);
const assets = Array.from({length:count}, (_, i) => {
  const name = 'SM_' + (100+i);
  const previews = ['preview-' + i + '.png'];
  const bytes = Buffer.concat([Buffer.from(${JSON.stringify(image)}, 'base64'), Buffer.from(String(i) + listingId)]);
  writeFileSync(previews[0], bytes);
  return {path:'/Game/Pack/' + name + '.' + name, name, kind:'static-mesh', previews};
});
if (process.env.TEST_BAD_PREVIEW) assets[0].previews = [process.env.TEST_BAD_PREVIEW];
writeFileSync(manifest + '.tmp', JSON.stringify({unrealVersion:'5.9',assets}));
renameSync(manifest + '.tmp', manifest);
if (process.env.TEST_INTERRUPT) await setTimeout(30_000);
`, { mode: 0o700 });
  await writeFile(codex, `#!${process.execPath}
import {appendFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }
if (args[0] !== 'exec' || !args.includes('--ephemeral')) process.exit(2);
readFileSync(0);
const images = args[args.indexOf('-i') + 1].split(',');
if (images.some(file => readFileSync(file).length < 50)) process.exit(3);
appendFileSync(process.env.TEST_LOG, 'vision ' + images.length + '\\n');
const count = readFileSync(process.env.TEST_LOG, 'utf8').split('vision ').length - 1;
if (process.env.TEST_LIMIT && count === Number(process.env.TEST_LIMIT)) {
  console.error('usage_limit_reached ' + (process.env.TEST_UNKNOWN ? '' : JSON.stringify({resets_in_seconds:2})));
  process.exit(1);
}
writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify({labels:images.map((_, i)=>({image:i+1,caption:'A wooden crate',tags:['crate','wooden container']}))}));
`, { mode: 0o700 });
  const env = { ...process.env, ASSET_BROWSER_CODEX: codex, ASSET_BROWSER_EMBEDDER: embedder, TEST_LOG: log };
  const runArgs = ['queue-run', '--stage-worker', stageWorker, '--scratch', scratch, '--cache', cache, '--min-free-gib', '1'];
  const argv = args => [cli, ...args, '--db', db];
  const invoke = async (args, extra = {}) => JSON.parse((await exec(process.execPath, argv(args), { env: { ...env, ...extra }})).stdout);
  const start = (args, extra = {}) => spawn(process.execPath, argv(args), { env: { ...env, ...extra }, stdio: 'ignore' });
  await invoke(['queue-add', join(root, 'inventory.json')]);
  return { cache, invoke, log, runArgs, scratch, start };
}

test('recovers a completed export after interruption, evicts only scratch and searches retained labels', async t => {
  const unsupported = { ...listings[1], engineVersion: '', reason: 'Complete project' };
  const f = await fixture(t, [listings[0], unsupported]);
  const child = f.start(f.runArgs, { TEST_INTERRUPT: '1' });
  const exit = once(child, 'exit');
  t.after(() => child.kill());
  let exported = false;
  for (let i = 0; i < 100; i++) {
    const { packs } = await f.invoke(['queue-status']);
    const workspace = packs[0].workspace;
    if (workspace && (await readdir(workspace)).includes('manifest.json')) { exported = true; break; }
    await sleep(25);
  }
  assert.ok(exported, 'mock worker published the manifest');
  const duplicate = f.start(f.runArgs);
  assert.equal((await once(duplicate, 'exit'))[0], 1);
  child.kill('SIGINT');
  assert.equal((await exit)[0], 1);
  const resumed = await f.invoke(f.runArgs);
  assert.deepEqual(resumed.packs.map(({ state, analyzed }) => [state, analyzed]), [['evicted', 1], ['listing-only', 0]]);
  assert.equal(resumed.packs[1].error, 'Complete project');
  assert.deepEqual(await readdir(f.scratch), []);
  assert.equal(await readFile(join(f.cache, 'keep'), 'utf8'), 'unrelated cache');
  const { results } = await f.invoke(['search', 'crate']);
  assert.equal(results[0].path, '/Game/Pack/SM_100.SM_100');
  assert.equal(results[0].metadata.fabUrl, listings[0].fabUrl);
  assert.ok((await readFile(results[0].previews[0])).length > 50);
  assert.deepEqual((await readFile(f.log, 'utf8')).trim().split('\n'), [`stage ${listings[0].listingId}`, 'vision 1']);
});

test('checkpoints completed batches and resumes automatically at the reported quota reset', async t => {
  const f = await fixture(t);
  const paused = await f.invoke([...f.runArgs, '--no-wait'], { TEST_MESHES: '7', TEST_LIMIT: '2' });
  assert.equal(paused.vision, 'paused');
  assert.equal(paused.packs[0].state, 'evicted');
  assert.equal(paused.packs[0].analyzed, 6);
  assert.ok(Number.isInteger(paused.pause.resetAt));
  const resumed = await f.invoke(['queue-run']);
  assert.equal(resumed.pause, null);
  assert.equal(resumed.packs[0].analyzed, 7);
  assert.deepEqual((await readFile(f.log, 'utf8')).trim().split('\n'), [`stage ${listings[0].listingId}`, 'vision 6', 'vision 1', 'vision 1']);
});

test('an unknown reset does not retry and staging continues only up to the backlog cap', async t => {
  const f = await fixture(t, listings);
  const paused = await f.invoke([...f.runArgs, '--backlog', '2'], { TEST_LIMIT: '1', TEST_UNKNOWN: '1' });
  assert.equal(paused.pause.resetAt, null);
  assert.equal(paused.staging, 'backlog-full');
  assert.deepEqual(paused.packs.map(pack => pack.state), ['evicted', 'evicted', 'listed']);
  const stopped = await f.invoke(['queue-run']);
  assert.equal(stopped.vision, 'paused');
  assert.equal((await readFile(f.log, 'utf8')).match(/vision /g).length, 1);
  const resumed = await f.invoke([...f.runArgs, '--retry-vision']);
  assert.deepEqual(resumed.packs.map(pack => [pack.state, pack.analyzed]), Array(3).fill(['evicted', 1]));
});

test('a NoAI listing is retained without downloading it or blocking the next pack', async t => {
  const f = await fixture(t, listings.slice(0, 2));
  const result = await f.invoke(f.runArgs, { TEST_SKIP: listings[0].listingId });
  assert.deepEqual(result.packs.map(pack => [pack.state, pack.analyzed]), [['listing-only', 0], ['evicted', 1]]);
  assert.equal(result.packs[0].error, 'Fab listing is marked NoAI');
  assert.deepEqual(await readdir(f.scratch), []);
  assert.deepEqual((await readFile(f.log, 'utf8')).trim().split('\n'), [`stage ${listings[1].listingId}`, 'vision 1']);
});

test('disk guard runs before launching the worker, and unsafe manifest previews prevent eviction', async t => {
  const f = await fixture(t);
  const lowDisk = f.runArgs.with(f.runArgs.length - 1, '100000');
  await assert.rejects(f.invoke(lowDisk), error => {
    assert.match(JSON.parse(error.stdout).packs[0].error, /Not enough free space/);
    return true;
  });
  await assert.rejects(() => readFile(f.log), { code: 'ENOENT' });
  const outside = join(f.cache, 'keep');
  await assert.rejects(f.invoke(f.runArgs, { TEST_BAD_PREVIEW: outside }), error => {
    const pack = JSON.parse(error.stdout).packs[0];
    assert.equal(pack.state, 'staging');
    assert.equal(pack.assets, 0);
    assert.match(pack.error, /outside its workspace/);
    return true;
  });
  assert.equal((await readdir(f.scratch)).length, 1);
  assert.equal(await readFile(outside, 'utf8'), 'unrelated cache');
});
