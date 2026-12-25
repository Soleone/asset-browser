import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { openCatalog } from '../src/catalog.js';
import { initQueue, packQueue, queueAdd, queueDiscard, queueFirst, queueMove, queueSkip } from '../src/queue.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
// Tests never read the settings file of whoever runs them.
process.env.XDG_CONFIG_HOME = join(tmpdir(), 'supplydrop-tests-no-config');
const embedder = fileURLToPath(new URL('./fake-embedder.mjs', import.meta.url));
const codexAnalyzer = 'codex:gpt-6-luna:medium:thumbnail-v1';
const claudeAnalyzer = 'claude:claude-haiku-5-5:medium:thumbnail-v1';
const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBfoAAAAASUVORK5CYII=';
const listings = Array.from({ length: 3 }, (_, i) => {
  const listingId = `12345678-1234-1234-1234-00000000000${i + 1}`;
  return { listingId, title: `Clutter ${i + 1}`, fabUrl: `https://www.fab.com/listings/${listingId}`, engineVersion: 'UE_5.8' };
});

async function fixture(t, entries = listings.slice(0, 1)) {
  const root = await mkdtemp(join(tmpdir(), 'supplydrop-queue-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scratch = join(root, 'scratch');
  const cache = join(root, 'cache');
  const db = join(root, 'catalog.sqlite');
  const stageWorker = join(root, 'stage.mjs');
  const codex = join(root, 'codex.mjs');
  const claude = join(root, 'claude.mjs');
  const log = join(root, 'run.log');
  await mkdir(cache);
  await writeFile(join(cache, 'keep'), 'unrelated cache');
  await writeFile(join(root, 'inventory.json'), JSON.stringify(entries));
  await writeFile(stageWorker, `#!${process.execPath}
import {appendFileSync, writeFileSync, renameSync} from 'node:fs';
import {existsSync, readFileSync} from 'node:fs';
import {setTimeout} from 'node:timers/promises';
if (process.argv[2] === 'inventory') { console.log(readFileSync(process.env.TEST_INVENTORY, 'utf8')); process.exit(0); }
const {listingId,manifest} = JSON.parse(process.argv[2]);
appendFileSync(process.env.TEST_LOG, 'stage ' + listingId + '\\n');
if (process.env.TEST_STAGE_DELAY) {
  console.error('status: reading thumbnails, 3 of 9');
  appendFileSync(process.env.TEST_LOG, 'port ' + process.env.SUPPLYDROP_UNREAL_PORT + '\\n');
  await setTimeout(Number(process.env.TEST_STAGE_DELAY));
  appendFileSync(process.env.TEST_LOG, 'done ' + listingId + '\\n');
}
if (process.env.TEST_FAIL_ALL || process.env.TEST_FAIL === listingId) { console.error('Fab could not open the editor'); process.exit(1); }
if (process.env.TEST_GONE === listingId) { console.error('Fab has no such listing, or this account does not have the agents API enabled'); process.exit(1); }
if (process.env.TEST_CRASH === listingId) { console.error('fab-windows: Unreal crashed on this pack'); process.exit(1); }
if (process.env.TEST_START_OVER && !existsSync('../started-once')) { writeFileSync('../started-once', ''); process.exit(75); }
const count = Number(process.env.TEST_MESHES || 1);
const assets = Array.from({length:count}, (_, i) => {
  const name = 'SM_' + (100+i);
  const previews = ['preview-' + i + '.png'];
  const bytes = Buffer.concat([Buffer.from(${JSON.stringify(image)}, 'base64'), Buffer.from(String(i) + listingId)]);
  writeFileSync(previews[0], bytes);
  return {path:'/Game/Pack/' + name + '.' + name, name, kind:process.env.TEST_KINDS?.split(',')[i] ?? 'static-mesh', previews,
    metadata:JSON.parse(process.env.TEST_METADATA || '[]')[i]};
});
if (process.env.TEST_BAD_PREVIEW) assets[0].previews = [process.env.TEST_BAD_PREVIEW];
const packages = Object.fromEntries(assets.map(a => [a.path.split('.')[0], {uses:[], bytes:1}]));
writeFileSync(manifest + '.tmp', JSON.stringify({unrealVersion:'5.9',fabNoAI:process.env.TEST_NOAI === listingId,assets,packages}));
renameSync(manifest + '.tmp', manifest);
if (process.env.TEST_INTERRUPT) await setTimeout(30_000);
`, { mode: 0o700 });
  await writeFile(codex, `#!${process.execPath}
import {appendFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }
if (args[0] === 'app-server') {
  if (!process.env.TEST_USAGE) process.exit(1);
  const { resetAt, weekly } = JSON.parse(readFileSync(process.env.TEST_USAGE, 'utf8'));
  const rateLimits = {
    primary: Date.now() < resetAt ? {usedPercent:95,resetsAt:resetAt/1000} : {usedPercent:3,resetsAt:Date.now()/1000+18000},
    secondary: {usedPercent:weekly,resetsAt:Date.now()/1000+3*86400}};
  for await (const line of (await import('node:readline')).createInterface({input:process.stdin})) {
    const {id} = JSON.parse(line);
    if (id) console.log(JSON.stringify({id,result:{rateLimits}}));
  }
  process.exit(0);
}
if (args[0] !== 'exec' || !args.includes('--ephemeral')) process.exit(2);
readFileSync(0);
const images = args[args.indexOf('-i') + 1].split(',');
if (images.some(file => readFileSync(file).length < 50)) process.exit(3);
if (process.env.TEST_CODEX_DELAY) appendFileSync(process.env.TEST_LOG, 'started\\n');
if (process.env.TEST_CODEX_DELAY) await new Promise(resolve => setTimeout(resolve, Number(process.env.TEST_CODEX_DELAY)));
appendFileSync(process.env.TEST_LOG, 'vision ' + images.length + '\\n');
if (process.env.TEST_KINDS) appendFileSync(process.env.TEST_LOG, args.at(-1) + '\\n');
const count = readFileSync(process.env.TEST_LOG, 'utf8').split('vision ').length - 1;
if (process.env.TEST_LIMIT && count === Number(process.env.TEST_LIMIT)) {
  console.error('usage_limit_reached ' + (process.env.TEST_UNKNOWN ? '' : JSON.stringify({resets_in_seconds:2})));
  process.exit(1);
}
writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify({labels:images.map((_, i)=>({image:i+1,caption:'A wooden crate',tags:['crate','wooden container']}))}));
`, { mode: 0o700 });
  await writeFile(claude, `#!${process.execPath}
import {appendFileSync, readdirSync, readFileSync} from 'node:fs';
const args = process.argv.slice(2);
if (args.join(' ') === 'auth status') { console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai'})); process.exit(0); }
if (args[0] !== '-p' || !args.includes('--safe-mode') || args[args.indexOf('--tools') + 1] !== 'Read') process.exit(2);
const images = readdirSync('.').filter(file => file.startsWith('image-'));
const calls = readFileSync(process.env.TEST_LOG, 'utf8').split('claude').length;
if (calls === Number(process.env.TEST_CLAUDE_LIMIT)) {
  appendFileSync(process.env.TEST_LOG, 'claude-limit ' + images.length + '\\n');
  console.log(JSON.stringify({is_error:true,result:"You've hit your limit · resets 3am (UTC)"}));
  process.exit(1);
}
appendFileSync(process.env.TEST_LOG, 'claude ' + images.length + '\\n');
console.log(JSON.stringify({is_error:false,structured_output:{labels:images.map((_, i)=>({image:i+1,caption:'A wooden box',tags:['box']}))}}));
`, { mode: 0o700 });
  const env = { ...process.env, SUPPLYDROP_CODEX: codex, SUPPLYDROP_CLAUDE: claude, SUPPLYDROP_EMBEDDER: embedder, TEST_LOG: log, TEST_INVENTORY: join(root, 'inventory.json') };
  const runArgs = ['import', '--stage-worker', stageWorker, '--scratch', scratch, '--cache', cache, '--min-free-gib', '1'];
  const config = join(root, 'default-config');
  await mkdir(join(config, 'supplydrop'), { recursive: true });
  await writeFile(join(config, 'supplydrop', 'config.json'), JSON.stringify({ vision: ['codex:gpt-6-luna:medium'] }));
  env.XDG_CONFIG_HOME = config;
  const argv = args => [cli, ...args, '--db', db];
  const invoke = async (args, extra = {}) => JSON.parse((await exec(process.execPath, argv(args), { env: { ...env, ...extra }})).stdout);
  const start = (args, extra = {}, stdio = 'ignore') => spawn(process.execPath, argv(args), { env: { ...env, ...extra }, stdio });
  return { cache, db, invoke, log, root, runArgs, scratch, start };
}

// Tests mostly wait on their own processes and share no state, so a few run at once.
describe('queue', { concurrency: 8 }, () => {

test('import.fab-stopped: shows export progress and a separate outcome when the editor gives up', async t => {
  const f = await fixture(t, listings);
  const server = f.start(['serve', '--port', '0', ...f.runArgs.slice(1)], {
    // Progress is sampled once a second; keep the fake worker in its export step for two ticks.
    TEST_FAIL_ALL: '1', TEST_STAGE_DELAY: '2200',
  }, ['ignore', 'pipe', 'ignore']);
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const response = await fetch(new URL('/api/import/events', url), { signal: AbortSignal.timeout(15_000) });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    const request = await fetch(new URL('/api/import/start', url), { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage: true }) });
    assert.equal(request.status, 200);
    let stream = '';
    while (!/"state":"done"/.test(stream)) stream += (await reader.read()).value;
    const jobs = stream.split('\n').filter(line => line.startsWith('data: {"state":')).map(line => JSON.parse(line.slice(6)));
    assert.ok(jobs.some(job => job.fab === 'checking'));
    assert.ok(jobs.some(job => job.status.some(line => line.includes('Clutter 1: reading thumbnails, 3 of 9'))));
    assert.ok(jobs.some(job => job.state === 'running' && job.fab === 'failed'));
    assert.equal(jobs.at(-1).fab, 'failed');
    assert.ok(jobs.at(-1).status.some(line => line.includes('Fab downloads stopped')));
    const details = await (await fetch(new URL('/api/import', url))).json();
    assert.equal(details.summary.failed, 3);
  } finally { await reader.cancel(); }
});

test('import.choose: looking through Fab downloads nothing, and ticked packs come alone', async t => {
  const f = await fixture(t, listings);
  const server = f.start(['serve', '--port', '0', ...f.runArgs.slice(1)], {}, ['ignore', 'pipe', 'ignore']);
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const run = async body => {
    const events = (await fetch(new URL('/api/import/events', url), { signal: AbortSignal.timeout(15_000) })).body.pipeThrough(new TextDecoderStream()).getReader();
    await events.read();
    const started = await (await fetch(new URL('/api/import/start', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
    if (started.error) return started;
    let stream = '';
    while (!/"state":"(done|failed)"/.test(stream)) stream += (await events.read()).value;
    await events.cancel();
    assert.match(stream, /"state":"done"/);
    return (await (await fetch(new URL('/api/import/queue', url))).json()).packs.map(({ title, phase }) => `${title} ${phase}`).sort();
  };
  assert.deepEqual(await run({ list: true }), ['Clutter 1 waiting', 'Clutter 2 waiting', 'Clutter 3 waiting']);
  assert.equal(existsSync(f.log), false, 'nothing was downloaded or described');
  assert.deepEqual(await run({ packs: [listings[1].listingId] }), ['Clutter 1 waiting', 'Clutter 2 imported', 'Clutter 3 waiting']);
  assert.match((await run({ packs: [] })).error, /at least one pack/);
  assert.deepEqual(await run({}), ['Clutter 1 waiting', 'Clutter 2 imported', 'Clutter 3 waiting']);
});

test('labels thumbnails of every kind, telling the model what each image shows', async t => {
  const f = await fixture(t);
  const { packs } = await f.invoke(f.runArgs, { TEST_MESHES: '3', TEST_KINDS: 'static-mesh,material,texture' });
  assert.deepEqual([packs[0].withPreviews, packs[0].analyzed], [3, 3]);
  const log = await readFile(f.log, 'utf8');
  assert.match(log, /image 1 is a 3D model; image 2 is a material shown on a preview shape.*; image 3 is a texture image/);
});

test('normal and mask maps are labeled from their Unreal settings, only color textures go to vision', async t => {
  const f = await fixture(t);
  const metadata = [{ srgb: false, compression: 'TC_NORMALMAP' }, { srgb: false, compression: 'TC_MASKS' }, { srgb: true, compression: 'TC_DEFAULT' }];
  const result = await f.invoke(f.runArgs, { TEST_MESHES: '3', TEST_KINDS: 'texture,texture,texture', TEST_METADATA: JSON.stringify(metadata) });
  assert.deepEqual([result.summary.labeled, result.summary.toLabel], [3, 0]);
  assert.match(await readFile(f.log, 'utf8'), /^vision 1$/m);
  const captions = async query => (await f.invoke(['search', query])).results.map(a => a.caption);
  assert.deepEqual(await captions('normal map'), ['A normal map.']);
  assert.deepEqual(await captions('crate'), ['A wooden crate']);
});

test('recovers a completed export after interruption, evicts only scratch and searches retained labels', async t => {
  const unsupported = { ...listings[1], engineVersion: '', reason: 'Complete project' };
  const f = await fixture(t, [listings[0], unsupported]);
  // Exercise interruption recovery without racing import and status to create the catalog.
  openCatalog(f.db).close();
  const child = f.start(f.runArgs, { TEST_INTERRUPT: '1' });
  const exit = once(child, 'exit');
  t.after(() => child.kill());
  let exported = false;
  for (let i = 0; i < 100; i++) {
    const { packs } = await f.invoke(['status']);
    const workspace = packs[0]?.workspace;
    if (workspace && (await readdir(workspace)).includes('manifest.json')) { exported = true; break; }
    await sleep(25);
  }
  assert.ok(exported, 'mock worker published the manifest');
  const duplicate = f.start(f.runArgs);
  assert.equal((await once(duplicate, 'exit'))[0], 1);
  child.kill('SIGINT');
  assert.equal((await exit)[0], 1);
  const resumed = await f.invoke(f.runArgs);
  assert.deepEqual(resumed.packs.map(({ state, analyzed }) => [state, analyzed]), [['imported', 1], ['listing-only', 0]]);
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
  assert.equal(paused.lanes[codexAnalyzer], 'paused');
  assert.equal(paused.packs[0].state, 'imported');
  assert.equal(paused.packs[0].analyzed, 6);
  assert.ok(Number.isInteger(paused.vision[0].pause.resetAt));
  const resumed = await f.invoke(['import']);
  assert.equal(resumed.vision[0].pause, null);
  assert.equal(resumed.packs[0].analyzed, 7);
  assert.deepEqual((await readFile(f.log, 'utf8')).trim().split('\n'), [`stage ${listings[0].listingId}`, 'vision 6', 'vision 1', 'vision 1']);
});

test('an unknown reset stops the lane for this run and the next run tries again', async t => {
  const f = await fixture(t, listings);
  const paused = await f.invoke(f.runArgs, { TEST_LIMIT: '1', TEST_UNKNOWN: '1' });
  assert.equal(paused.vision[0].pause.resetAt, null);
  assert.deepEqual(paused.packs.map(pack => pack.state), ['imported', 'imported', 'imported']);
  assert.equal((await readFile(f.log, 'utf8')).match(/vision /g).length, 1);
  const resumed = await f.invoke(f.runArgs);
  assert.deepEqual(resumed.packs.map(pack => [pack.state, pack.analyzed]), Array(3).fill(['imported', 1]));
});

test('a restaged pack is exported again, keeps its labels and gains the dependency graph', async t => {
  const f = await fixture(t);
  await f.invoke(f.runArgs);
  const { redone, packs } = await f.invoke([...f.runArgs, '--redo', 'stage', '--pack', listings[0].listingId]);
  assert.deepEqual(redone, { stage: 1 });
  assert.deepEqual(packs.map(pack => [pack.state, pack.analyzed]), [['imported', 1]]);
  assert.deepEqual((await readFile(f.log, 'utf8')).trim().split('\n'), [`stage ${listings[0].listingId}`, 'vision 1', `stage ${listings[0].listingId}`]);
  const project = join(f.root, 'Game', 'Game.uproject');
  await mkdir(join(f.root, 'Game'));
  await writeFile(project, '{}');
  const plan = await f.invoke(['fetch', '--path', '/Game/Pack/SM_100.SM_100', '--pack', listings[0].listingId, '--project', project]);
  assert.deepEqual(plan.blockers, []);
});

test('a NoAI listing is staged and labeled like any other pack, keeping the flag as metadata', async t => {
  const f = await fixture(t, listings.slice(0, 2));
  const result = await f.invoke(f.runArgs, { TEST_NOAI: listings[0].listingId });
  assert.deepEqual(result.packs.map(pack => [pack.state, pack.analyzed]), [['imported', 1], ['imported', 1]]);
  const flags = async pack => (await f.invoke(['search', 'crate', '--pack', pack])).results.map(a => a.metadata.fabNoAI);
  assert.deepEqual(await flags(listings[0].listingId), [true]);
  assert.deepEqual(await flags(listings[1].listingId), [false]);
});

test('two vision lanes share the backlog, and one keeps labeling while the other waits for its reset', async t => {
  const f = await fixture(t);
  const lanes = ['--vision', 'codex:gpt-6-luna:medium', '--vision', 'claude:claude-haiku-5-5:medium'];
  const result = await f.invoke([...f.runArgs, ...lanes, '--no-wait'], { TEST_MESHES: '13', TEST_CLAUDE_LIMIT: '2', TEST_CODEX_DELAY: '500' });
  assert.deepEqual(result.lanes, { [codexAnalyzer]: 'finished', [claudeAnalyzer]: 'paused' });
  assert.equal(result.packs[0].analyzed, 13);
  const [codex, claude] = result.vision;
  assert.equal(codex.analyzed + claude.analyzed, 13);
  assert.ok(claude.analyzed > 0);
  const reset = new Date(claude.pause.resetAt);
  assert.deepEqual([reset.getUTCHours(), reset.getUTCMinutes()], [3, 0]);
  assert.ok(claude.pause.resetAt - Date.now() <= 86400_000);
  const sent = (await readFile(f.log, 'utf8')).trim().split('\n').filter(line => /^(vision|claude) /.test(line));
  assert.equal(sent.reduce((n, line) => n + Number(line.split(' ')[1]), 0), 13, 'no thumbnail is labeled twice');
});

test('disk guard runs before launching the worker, and unsafe manifest previews prevent eviction', async t => {
  const f = await fixture(t);
  const lowDisk = [...f.runArgs.with(f.runArgs.length - 1, '100000'), '--no-wait'];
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

test('import queues new packs from the Fab library, exports updated ones again and goes on past a failed pack', async t => {
  const f = await fixture(t);
  const inventory = join(f.root, 'library.json');
  await writeFile(inventory, JSON.stringify(listings));
  await assert.rejects(f.invoke(f.runArgs, { TEST_INVENTORY: inventory, TEST_FAIL: listings[1].listingId }), error => {
    const result = JSON.parse(error.stdout);
    assert.deepEqual(result.synced, { added: 3, updated: [] });
    assert.deepEqual(result.packs.map(pack => pack.state), ['imported', 'staging', 'imported']);
    assert.equal(result.summary.failed, 1);
    return true;
  });
  await writeFile(inventory, JSON.stringify(listings.with(0, { ...listings[0], engineVersion: 'UE_5.9' })));
  const resumed = await f.invoke(f.runArgs, { TEST_INVENTORY: inventory });
  assert.deepEqual(resumed.synced, { added: 0, updated: [{ listingId: listings[0].listingId, title: 'Clutter 1', from: 'UE_5.8', to: 'UE_5.9', restaged: true }] });
  assert.equal((await readFile(f.log, 'utf8')).split(`stage ${listings[0].listingId}`).length - 1, 2);
  assert.deepEqual(resumed.packs.map(pack => [pack.state, pack.analyzed]), Array(3).fill(['imported', 1]));
  assert.deepEqual(resumed.summary, { packs: 3, imported: 3, failed: 0, listingOnly: 0, assets: 3, labeled: 3, toLabel: 0 });
  assert.deepEqual(await readdir(f.scratch), []);
});

test('a pack gone from Fab is left out once another pack downloaded, without counting as a failure', async t => {
  const f = await fixture(t);
  const inventory = join(f.root, 'library.json');
  await writeFile(inventory, JSON.stringify(listings));
  const result = await f.invoke(f.runArgs, { TEST_INVENTORY: inventory, TEST_GONE: listings[1].listingId });
  assert.deepEqual(result.packs.map(pack => pack.state), ['imported', 'unavailable', 'imported']);
  await f.invoke(f.runArgs, { TEST_INVENTORY: inventory });
  assert.equal((await readFile(f.log, 'utf8')).split(`stage ${listings[1].listingId}`).length - 1, 1, 'not tried again');
});

test('a pack that crashes Unreal is left out until it is redone, without counting as a failure in a row', async t => {
  const f = await fixture(t);
  const inventory = join(f.root, 'library.json');
  await writeFile(inventory, JSON.stringify(listings));
  const result = await f.invoke(f.runArgs, { TEST_INVENTORY: inventory, TEST_CRASH: listings[0].listingId });
  assert.deepEqual(result.packs.map(pack => pack.state), ['crashed', 'imported', 'imported']);
  await f.invoke(f.runArgs, { TEST_INVENTORY: inventory });
  const tries = () => readFile(f.log, 'utf8').then(text => text.split(`stage ${listings[0].listingId}`).length - 1);
  assert.equal(await tries(), 1, 'not tried again');
  const redone = await f.invoke([...f.runArgs, '--redo', 'stage', '--pack', listings[0].listingId], { TEST_INVENTORY: inventory });
  assert.deepEqual(redone.redone, { stage: 1 });
  assert.equal(redone.packs[0].state, 'imported');
  assert.equal(await tries(), 2);
});

test('a download whose editor is gone starts over in a fresh workspace', async t => {
  const f = await fixture(t);
  const { packs } = await f.invoke(f.runArgs, { TEST_START_OVER: '1' });
  assert.equal(packs[0].state, 'imported');
  assert.equal((await readFile(f.log, 'utf8')).match(/stage /g).length, 2);
  assert.deepEqual((await readdir(f.scratch)).filter(name => name.startsWith('pack-')), []);
});

test('settings.agent: one chosen during an import describes once it is done, and one that is replaced is sent nothing more', async t => {
  const f = await fixture(t, listings);
  const server = f.start(['serve', '--port', '0', ...f.runArgs.slice(1)], { TEST_STAGE_DELAY: '1500', XDG_CONFIG_HOME: join(f.root, 'chosen-later') }, ['ignore', 'pipe', 'ignore']);
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const post = async (path, body) => (await fetch(new URL(`/api/${path}`, url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const log = () => readFile(f.log, 'utf8').catch(() => '');
  const until = async done => { for (const end = Date.now() + 30_000; !done(await log()); await sleep(50)) assert.ok(Date.now() < end, await log()); };
  await post('import/start', { stage: true });
  await until(text => text.includes('stage '));
  assert.equal((await post('setup', { vision: ['codex:gpt-6-luna:medium'] })).reopens, false);
  // Three packs come in one after the other before Codex is asked, in a run of its own.
  await until(text => text.includes('vision '));
  assert.ok((await log()).lastIndexOf('done ') < (await log()).indexOf('vision '));
  assert.equal((await log()).split('stage ').length - 1, 3);
});

test('settings.agent: turning the agent off during an import ends what is being sent, and the import goes on', async t => {
  const f = await fixture(t, listings);
  const server = f.start(['serve', '--port', '0', ...f.runArgs.slice(1)], { TEST_STAGE_DELAY: '1000', TEST_CODEX_DELAY: '3000' }, ['ignore', 'pipe', 'ignore']);
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const post = async (path, body) => (await fetch(new URL(`/api/${path}`, url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const log = () => readFile(f.log, 'utf8').catch(() => '');
  await post('import/start', { stage: true });
  while (!(await log()).includes('started')) await sleep(50);
  await post('setup', { vision: null });
  while ((await post('setup', {})).waiting) await sleep(100);
  assert.equal((await log()).split('done ').length - 1, 3);
  assert.equal((await log()).split('started').length - 1, 1);
  assert.doesNotMatch(await log(), /vision /);
});

test('settings.agent: another effort for the smart model leaves the describing of an import alone', async t => {
  const f = await fixture(t);
  const server = f.start(['serve', '--port', '0', ...f.runArgs.slice(1)], { TEST_CODEX_DELAY: '1000' }, ['ignore', 'pipe', 'ignore']);
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const post = async (path, body) => (await fetch(new URL(`/api/${path}`, url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const log = () => readFile(f.log, 'utf8').catch(() => '');
  await post('import/start', { stage: true });
  while (!(await log()).includes('started')) await sleep(50);
  await post('setup', { vision: ['codex:gpt-6-luna:medium'], llms: { small: ['codex:gpt-6-luna:medium'], smart: ['codex:gpt-6.2-sol:high'] } });
  while ((await post('setup', {})).waiting) await sleep(100);
  assert.equal((await log()).split('started').length - 1, 1);
  assert.match(await log(), /vision /);
});

test('nothing is sent for labeling until a provider is chosen', async t => {
  const f = await fixture(t);
  const result = await f.invoke(f.runArgs, { XDG_CONFIG_HOME: join(f.root, 'no-config') });
  assert.equal(result.packs[0].state, 'imported');
  assert.deepEqual(result.lanes, {});
  assert.equal((await readFile(f.log, 'utf8')).trim(), `stage ${listings[0].listingId}`);
});

test('a lane keeps the reserve and stops after its configured 5-hour windows', async t => {
  const f = await fixture(t);
  const reported = join(f.root, 'usage.json');
  const report = (resetAt, weekly) => writeFile(reported, JSON.stringify({ resetAt, weekly }));
  const settings = async limits => {
    await mkdir(join(f.root, 'config', 'supplydrop'), { recursive: true });
    await writeFile(join(f.root, 'config', 'supplydrop', 'config.json'), JSON.stringify({ limits, vision: ['codex:gpt-6-luna:medium'] }));
  };
  const env = { HOME: f.root, XDG_CONFIG_HOME: join(f.root, 'config'), TEST_USAGE: reported };

  await settings({ codex: { windows: 1, reserve: 10 } });
  await report(Date.now() + 60_000, 30);
  const held = await f.invoke(f.runArgs, env);
  assert.equal(held.lanes[codexAnalyzer], 'paused');
  assert.match(held.vision[0].pause.reason, /at 95% of its 5-hour window, keeping 10%/);
  assert.equal(held.packs[0].analyzed, 0);

  await settings({ codex: { windows: 2, reserve: 10 } });
  await report(Date.now() + 2000, 30);
  const waited = await f.invoke(f.runArgs, env);
  assert.equal(waited.lanes[codexAnalyzer], 'finished');
  assert.equal(waited.packs[0].analyzed, 1);

  // Three days before the weekly reset, 3/7 of the reserve is kept: 92% still labels. A full weekly window resets in days,
  // so at 97% the lane stops instead of waiting.
  await report(0, 92);
  await settings({ codex: { windows: 3, reserve: 10 } });
  const weeklyOpen = await f.invoke([...f.runArgs, '--redo', 'stage'], { ...env, TEST_MESHES: '2' });
  assert.equal(weeklyOpen.packs[0].analyzed, 2);
  await report(0, 97);
  const weeklyHeld = await f.invoke([...f.runArgs, '--redo', 'stage'], { ...env, TEST_MESHES: '3' });
  assert.equal(weeklyHeld.lanes[codexAnalyzer], 'paused');
  assert.match(weeklyHeld.vision[0].pause.reason, /at 97% of its weekly window, keeping 4%/);
});

test('two editors stage two packs at once, each with its own block of MCP ports', async t => {
  const f = await fixture(t, listings.slice(0, 2));
  const result = await f.invoke([...f.runArgs, '--editors', '2'], { TEST_STAGE_DELAY: '500' });
  assert.deepEqual(result.packs.map(pack => pack.state), ['imported', 'imported']);
  const lines = (await readFile(f.log, 'utf8')).trim().split('\n').filter(line => /^(stage|done) /.test(line));
  assert.deepEqual(lines.slice(0, 2).map(line => line.split(' ')[0]), ['stage', 'stage'], 'both packs start before either finishes');
  const ports = (await readFile(f.log, 'utf8')).match(/^port \d+$/gm).sort();
  assert.deepEqual(ports, ['port 8016', 'port 8026']);
  assert.match(await readFile(f.db + '.queue.log', 'utf8'), /staged .* in 0m0\ds/);
});

test('a lane with parallel set sends that many batches at once and labels each thumbnail once', async t => {
  const f = await fixture(t);
  await mkdir(join(f.root, 'config', 'supplydrop'), { recursive: true });
  await writeFile(join(f.root, 'config', 'supplydrop', 'config.json'), JSON.stringify({ vision: ['codex:gpt-6-luna:medium'], limits: { codex: { parallel: 3 } } }));
  const result = await f.invoke(f.runArgs, { XDG_CONFIG_HOME: join(f.root, 'config'), TEST_MESHES: '18', TEST_CODEX_DELAY: '500' });
  assert.equal(result.packs[0].analyzed, 18);
  const lines = (await readFile(f.log, 'utf8')).trim().split('\n').filter(line => !line.startsWith('stage '));
  assert.deepEqual(lines.slice(0, 3), ['started', 'started', 'started']);
  assert.equal(lines.filter(line => line.startsWith('vision ')).reduce((n, line) => n + Number(line.split(' ')[1]), 0), 18);
});

test('import brings in a folder of sounds and pictures, a pack per subfolder, and later only what changed', async t => {
  const f = await fixture(t, []);
  const audio = { SUPPLYDROP_AUDIO_WORKER: fileURLToPath(new URL('./fake-audio-worker.mjs', import.meta.url)) };
  const source = join(f.root, 'Downloads');
  const pack = join(source, 'Forest Pack');
  await mkdir(join(pack, 'Doors'), { recursive: true });
  const tone = (file, seconds) => exec('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=duration=${seconds}`, file]);
  await tone(join(pack, 'Doors', 'Door.wav'), 1);
  await tone(join(source, 'Loose.wav'), 1);
  await sharp({ create: { width: 2048, height: 1024, channels: 3, background: '#3a5' } }).png().toFile(join(pack, 'Leaf.png'));
  await writeFile(join(pack, 'readme.txt'), 'not an asset');
  assert.deepEqual((await f.invoke(['folders', 'add', source])).folders, [{ path: source, found: true }]);
  await assert.rejects(f.invoke(['folders', 'add', pack]), /overlaps/);
  const run = () => f.invoke(['import', '--no-stage'], audio);
  const first = await run();
  assert.deepEqual(first.scanned, { files: 3, toConvert: 3, converted: 3, failed: 0, done: true });
  assert.equal(first.heard.listen.heard, 2);
  const all = async () => (await f.invoke(['search', ''])).results;
  const assets = Object.fromEntries((await all()).map(asset => [asset.name, asset]));
  assert.deepEqual(Object.keys(assets).sort(), ['Door', 'Leaf', 'Loose']);
  assert.deepEqual([assets.Door.pack, assets.Door.path, assets.Loose.pack], [`${source}/Forest Pack`, 'Doors/Door.wav', source]);
  assert.match(assets.Door.text, /Pack: Forest Pack/);
  assert.match(assets.Door.text, /Length: 1\.0 s/);
  assert.equal(assets.Door.caption, 'A wooden door creaks open.');
  assert.equal(assets.Leaf.caption, 'A wooden crate', 'a picture is labeled from itself');
  assert.match(assets.Leaf.text, /Resolution: 2048 × 1024/);
  assert.equal((await sharp(assets.Leaf.previews[0]).metadata()).width, 1024);
  const [listed] = (await f.invoke(['status'])).folders;
  assert.deepEqual(listed.packs.map(({ pack, title, assets, steps }) => [pack, title, assets, steps.listen]),
    [[source, 'Downloads', 1, { done: 1 }], [`${source}/Forest Pack`, 'Forest Pack', 2, { done: 1, none: 1 }]], 'status counts each pack\'s steps');

  const second = await run();
  assert.deepEqual([second.scanned.converted, second.heard.listen.heard], [0, 0], 'unchanged files keep what they have');
  await tone(join(pack, 'Doors', 'Door.wav'), 2);
  await rm(join(source, 'Loose.wav'));
  const third = await run();
  assert.deepEqual([third.scanned.converted, third.heard.listen.heard], [1, 1]);
  assert.deepEqual((await all()).map(asset => asset.name).sort(), ['Door', 'Leaf']);

  assert.deepEqual((await f.invoke(['folders', 'remove', source])).folders, []);
  assert.deepEqual(await all(), []);
  assert.ok((await readdir(pack)).includes('Leaf.png'), 'the folder itself is never touched');
});

async function queueCatalog(t) {
  const root = await mkdtemp(join(tmpdir(), 'supplydrop-queue-actions-'));
  const db = openCatalog(join(root, 'catalog.sqlite'));
  t.after(() => {
    db.close();
    return rm(root, { recursive: true, force: true });
  });
  initQueue(db);
  const project = { listingId: '12345678-1234-1234-1234-000000000009', title: 'A project', fabUrl: 'https://www.fab.com/listings/12345678-1234-1234-1234-000000000009', reason: 'A complete project' };
  queueAdd(db, [...listings, project]);
  // The second pack failed after its download, which its workspace keeps.
  const scratch = join(root, 'scratch');
  const kept = join(scratch, `pack-${listings[1].listingId}-abc`);
  await mkdir(kept, { recursive: true });
  await writeFile(join(kept, 'download-complete'), '');
  db.prepare("UPDATE fab_queue SET state = 'staging', workspace = ?, error = 'Scratch editor did not become ready' WHERE id = ?").run(kept, listings[1].listingId);
  const phases = () => packQueue(db).map(pack => `${pack.title}: ${pack.phase}${pack.kept ? ', kept' : ''}`);
  return { db, scratch, kept, phases, ids: listings.map(listing => listing.listingId), project: project.listingId };
}

test('import.queue: lists packs in the order import takes them, each in its phase', async t => {
  const { db, ids, phases } = await queueCatalog(t);
  assert.deepEqual(phases(), ['Clutter 1: waiting', 'Clutter 3: waiting', 'Clutter 2: retry, kept', 'A project: unsupported']);
  assert.deepEqual(packQueue(db).map(pack => pack.stage?.step), ['downloading', 'downloading', 'exporting', undefined]);
});

test('import.queue: a pack that gains a usable format, such as fbx, joins the queue', async t => {
  const { db, project, phases } = await queueCatalog(t);
  const { title, fabUrl } = packQueue(db).find(pack => pack.id === project);
  assert.deepEqual(queueAdd(db, [{ listingId: project, title, fabUrl, engineVersion: 'fbx' }]).updated,
    [{ listingId: project, title, from: '', to: 'fbx', restaged: true }]);
  assert.equal(phases().at(-2), 'A project: waiting');
  assert.equal(packQueue(db).find(pack => pack.id === project).error, null);
});

test('import.pack-card: an imported pack keeps its size for the next download', async t => {
  const { db, ids } = await queueCatalog(t);
  const add = db.prepare('INSERT INTO packages (pack, package, bytes) VALUES (?, ?, ?)');
  add.run(ids[0], '/Game/A', 300);
  add.run(ids[0], '/Game/B', 200);
  db.prepare("UPDATE fab_queue SET state = 'imported' WHERE id = ?").run(ids[0]);
  initQueue(db);
  db.prepare("UPDATE fab_queue SET state = 'listed' WHERE id = ?").run(ids[0]);
  const sizes = Object.fromEntries(packQueue(db).map(({ id, bytes }) => [id, bytes]));
  assert.deepEqual([sizes[ids[0]], sizes[ids[2]]], [500, null]);
});

test('import.pack-actions: a pack goes first, tries again, is left out or deletes what it kept', async t => {
  const { db, scratch, kept, ids, project, phases } = await queueCatalog(t);
  // A move pins the pack and those before it, and only a waiting pack no editor has can move.
  queueMove(db, ids[2], 0, new Set());
  assert.deepEqual(phases().slice(0, 2), ['Clutter 3: waiting', 'Clutter 1: waiting']);
  queueMove(db, ids[2], 1, new Set());
  assert.deepEqual(phases().slice(0, 2), ['Clutter 1: waiting', 'Clutter 3: waiting']);
  assert.throws(() => queueMove(db, ids[1], 0, new Set()), /not waiting/);
  assert.throws(() => queueMove(db, ids[2], 0, new Set([ids[2]])), /not waiting/);
  await sleep(2);
  queueFirst(db, ids[2]);
  await sleep(2);
  // Retrying a failed pack clears its error and keeps its download.
  queueFirst(db, ids[1]);
  assert.deepEqual(phases().slice(0, 3), ['Clutter 2: interrupted, kept', 'Clutter 3: waiting', 'Clutter 1: waiting']);
  queueSkip(db, ids[0]);
  assert.equal(phases().at(-2), 'Clutter 1: left-out');
  assert.throws(() => queueSkip(db, project), /Only a pack waiting/);
  queueDiscard(db, ids[1], scratch);
  assert.equal(existsSync(kept), false);
  assert.equal(phases()[0], 'Clutter 2: waiting');
  assert.throws(() => queueDiscard(db, ids[1], scratch), /keeps no files/);
  queueFirst(db, ids[0]);
  assert.equal(phases()[0], 'Clutter 1: waiting');
});

});
