import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { askFirst, chosenLlms, defaultLlms } from '../src/labelers.js';
import { openCatalog } from '../src/catalog.js';
import { serve } from '../src/server.js';
import { computer, editedSettings, storageOf } from '../src/setup.js';
import { agentModels } from '../src/agent-models.js';
import { agentCommand } from '../src/windows.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function folder(t) {
  const directory = mkdtempSync(join(tmpdir(), 'supplydrop-setup-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('settings.save: a change is kept in the settings file and takes effect on the same address, without a restart', async t => {
  const dir = folder(t);
  const file = join(dir, 'supplydrop', 'config.json');
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env: { ...process.env, XDG_CONFIG_HOME: dir, SUPPLYDROP_DB: join(dir, 'catalog.sqlite') } });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const get = async path => (await fetch(new URL(path, url))).json();
  const change = async body => (await fetch(new URL('api/setup', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const reopened = async before => {
    for (;;) {
      const now = await get('api/setup').catch(() => null);
      if (now && now.startedAt !== before) return now;
      await new Promise(done => setTimeout(done, 50));
    }
  };
  const before = await get('api/setup');
  assert.deepEqual([before.settings, (await get('api/projects')).canApply], [{}, false]);
  assert.match((await change({ port: 1 })).error, /Unknown setting port/);
  assert.match((await change({ unrealExe: dir })).error, /No Unreal Engine/);
  assert.equal(existsSync(file), false);

  await change({ scratch: join(dir, 'work'), cache: join(dir, 'packs'), vision: ['codex:gpt-6-luna:medium'] });
  const after = await reopened(before.startedAt);
  assert.deepEqual(after.settings, { scratch: join(dir, 'work'), cache: join(dir, 'packs'), vision: ['codex:gpt-6-luna:medium'] });
  assert.deepEqual([existsSync(join(dir, 'work')), (await get('api/projects')).canApply], [true, true]);

  const without = await change({ vision: null });
  assert.deepEqual([without.reopens, without.settings.vision, without.startedAt], [false, undefined, after.startedAt]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))), ['scratch', 'cache']);
});

test('settings.agent: an agent chosen while the server runs is the one that is asked, at once', async t => {
  const dir = folder(t);
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env: { ...process.env, XDG_CONFIG_HOME: dir, SUPPLYDROP_DB: join(dir, 'catalog.sqlite') } });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const asked = async () => { const { checkedBy, plannedBy } = await (await fetch(new URL('api/drafts', url))).json(); return [checkedBy, plannedBy]; };
  assert.deepEqual(await asked(), [[], []]);
  const { reopens } = await (await fetch(new URL('api/setup', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vision: ['codex:gpt-6-luna:medium'] }) })).json();
  assert.equal(reopens, false);
  assert.deepEqual(await asked(), [['ChatGPT'], ['ChatGPT']]);
});

test('settings.save: a folder for the models takes effect without opening the server anew', async t => {
  const dir = folder(t);
  const before = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = dir;
  t.after(() => { if (before === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = before; });
  const file = join(dir, 'catalog.sqlite');
  const db = openCatalog(file);
  const server = await serve(db, `${file}.previews`, 0, null, null, null, { file, meshModels: join(dir, 'old') }, () => assert.fail('opened anew'));
  t.after(async () => { server.closeAllConnections(); await new Promise(done => server.close(done)); db.close(); });
  const post = async (path, body) => (await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  assert.equal((await post('setup', { meshModels: join(dir, 'new') })).reopens, false);
  assert.equal((await (await fetch(`http://127.0.0.1:${server.address().port}/api/models`)).json()).folder, join(dir, 'new'));
});

test('settings.save: a model being installed goes on while other settings take effect', async t => {
  const dir = folder(t);
  for (const name of ['supplydrop', 'bin', 'models']) mkdirSync(join(dir, name), { recursive: true });
  // In place of install.py, and like it ends when stdin closes.
  writeFileSync(join(dir, 'bin', 'python3'), '#!/bin/sh\necho $$ >> "$MESH_MODELS/started"\nexec cat\n', { mode: 0o755 });
  writeFileSync(join(dir, 'supplydrop', 'config.json'), JSON.stringify({ meshModels: join(dir, 'models') }));
  const server = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, XDG_CONFIG_HOME: dir, SUPPLYDROP_DB: join(dir, 'catalog.sqlite') } });
  t.after(() => server.kill());
  const { url } = JSON.parse((await once(server.stdout, 'data'))[0]);
  const get = async path => (await fetch(new URL(path, url))).json();
  const post = async (path, body) => (await fetch(new URL(path, url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const started = join(dir, 'models', 'started');
  await post('api/models', { action: 'install', id: 'hidream' });
  while (!existsSync(started)) await new Promise(done => setTimeout(done, 50));
  assert.match((await post('api/setup', { meshModels: join(dir, 'other') })).error, /Wait until the models are installed/);
  const { startedAt } = await post('api/setup', { cache: join(dir, 'packs') });
  while ((await get('api/setup').catch(() => ({ startedAt }))).startedAt === startedAt) await new Promise(done => setTimeout(done, 50));
  assert.ok((await get('api/drafts')).models.image.find(({ id }) => id === 'hidream').progress);
  const pids = readFileSync(started, 'utf8').trim().split('\n');
  assert.equal(pids.length, 1);
  server.kill();
  await once(server, 'exit');
  assert.throws(() => process.kill(Number(pids[0]), 0), /ESRCH/);
});

test('settings.unreal: a version folder and a project folder are enough', t => {
  const dir = folder(t);
  const editor = join(dir, 'UE_5.9', 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe');
  mkdirSync(join(editor, '..'), { recursive: true });
  writeFileSync(editor, '');
  writeFileSync(join(dir, 'Heroes.uproject'), '{}');
  assert.deepEqual(editedSettings({ unrealExe: join(dir, 'UE_5.9'), metahumanProject: dir, cache: '' }), { unrealExe: editor, metahumanProject: join(dir, 'Heroes.uproject'), cache: null });
});

test('settings.storage: one folder holds the packs and the work, and what is apart stays apart', async t => {
  const dir = folder(t);
  const config = editedSettings({ storage: dir });
  assert.deepEqual(config, { cache: join(dir, 'Fab packs'), scratch: join(dir, 'Unreal work') });
  assert.ok(existsSync(config.cache) && existsSync(config.scratch));
  assert.equal(storageOf(config), dir);
  assert.equal(storageOf({ ...config, scratch: join(dir, 'elsewhere') }), null);
  assert.equal(storageOf({}), null);
  assert.equal((await computer(config)).suggested.storage, dir);
});

test('settings.agent: the models are the ones the agent lists, by their full names', async t => {
  const dir = folder(t);
  const claude = join(dir, 'claude.mjs');
  writeFileSync(claude, `#!${process.execPath}
process.stdin.once('data', () => console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { models: [
  { value: 'default', resolvedModel: 'claude-opus-9', displayName: 'Default' }, { value: 'opus', resolvedModel: 'claude-opus-9', displayName: 'Opus 9', supportedEffortLevels: ['low', 'medium', 'max'] },
  { value: 'claude-old-1', displayName: 'Old 1' }] } } })));
setTimeout(() => {}, 10_000);
`, { mode: 0o700 });
  process.env.SUPPLYDROP_CLAUDE = claude;
  t.after(() => { delete process.env.SUPPLYDROP_CLAUDE; });
  assert.deepEqual(await agentModels('claude'), [{ id: 'claude-opus-9', label: 'Opus 9', efforts: ['low', 'medium', 'max'] }, { id: 'claude-old-1', label: 'Old 1', efforts: [] }]);
  process.env.SUPPLYDROP_CLAUDE = join(dir, 'missing');
  await assert.rejects(agentModels('claude'), /isn't installed/);
  await assert.rejects(agentModels('constructor'), /Unknown agent/);
});

test('settings.agent: only efforts that fit a single answer are offered, as far as the model supports them', async t => {
  const dir = folder(t);
  const agent = (name, answer) => {
    const file = join(dir, name);
    writeFileSync(file, `#!${process.execPath}\nprocess.stdin.once('data', () => console.log(${JSON.stringify(JSON.stringify(answer))}));\nsetTimeout(() => {}, 10_000);\n`, { mode: 0o700 });
    process.env[`SUPPLYDROP_${name.toUpperCase()}`] = file;
    t.after(() => { delete process.env[`SUPPLYDROP_${name.toUpperCase()}`]; });
  };
  const efforts = async name => (await agentModels(name)).map(model => model.efforts);
  agent('codex', { id: 2, result: { data: [{ model: 'a', displayName: 'A', supportedReasoningEfforts: ['low', 'max', 'ultra'].map(reasoningEffort => ({ reasoningEffort })) }] } });
  assert.deepEqual(await efforts('codex'), [['low', 'max']]);
  const pi = model => ({ provider: 'x', id: 'y', name: 'Y', input: ['image'], ...model });
  agent('pi', { type: 'response', command: 'get_available_models', data: { models: [
    pi({ reasoning: false }), pi({ reasoning: true }), pi({ reasoning: true, thinkingLevelMap: { off: null, minimal: null, max: 'max' } })] } });
  assert.deepEqual(await efforts('pi'), [[], ['off', 'minimal', 'low', 'medium', 'high'], ['low', 'medium', 'high', 'max']]);
});

test('settings.agent: nothing is asked of an agent nobody chose', async () => {
  assert.deepEqual(chosenLlms({}), { smart: [], small: [] });
  await assert.rejects(askFirst([])('Anyone?', {}), /Choose an agent/);
  assert.deepEqual(chosenLlms({ vision: ['claude:claude-haiku-5-5:medium'] }).small, ['claude:claude-haiku-5-5:medium']);
  assert.deepEqual(chosenLlms({ vision: ['codex:a:low', 'claude:b:low'] }), defaultLlms);
  const llms = { smart: ['pi:x/y:low'], small: ['pi:x/z:low'] };
  assert.deepEqual(chosenLlms({ vision: ['codex:a:low'], llms }), llms);
});

test('settings.agent: an agent npm installed on Windows is run with Node', t => {
  const dir = folder(t);
  writeFileSync(join(dir, 'codex.cmd'), '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\codex\\bin\\codex.js" %*\r\n');
  assert.deepEqual(agentCommand('codex', dir, true), [process.execPath, join(dir, 'node_modules/codex/bin/codex.js')]);
  assert.deepEqual([agentCommand('claude', dir, true), agentCommand('/usr/bin/codex', dir, true)], [['claude'], ['/usr/bin/codex']]);
});
