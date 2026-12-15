import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openCatalog } from '../src/catalog.js';
import { modelLibrary } from '../src/generation-models.js';

const installer = fileURLToPath(new URL('../mesh/install.py', import.meta.url));

// uv and git are stand-ins, so install.py runs for real without downloading anything.
function library(t, { uv = 'exit 0' } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'asset-browser-models-'));
  const root = join(directory, 'models');
  for (const folder of ['bin', 'models/trellis2', 'models/image']) mkdirSync(join(directory, folder), { recursive: true });
  for (const [name, body] of [['uv', uv], ['git', 'exit 0']]) {
    writeFileSync(join(directory, 'bin', name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(directory, 'bin', name), 0o755);
  }
  const db = openCatalog(join(directory, 'catalog.sqlite'));
  const open = () => modelLibrary(db, root, args => ['env', [`PATH=${join(directory, 'bin')}:${process.env.PATH}`, `MESH_MODELS=${root}`, 'python3', installer, args[0], '0']]);
  const models = open();
  t.after(async () => { await models.shutdown(); db.close(); rmSync(directory, { recursive: true, force: true }); });
  const named = id => Object.values(models.list()).flat().find(model => model.id === id);
  const settled = async id => { while (named(id).progress) await new Promise(done => setTimeout(done, 50)); return named(id); };
  return { root, open, models, named, settled };
}

test('generate.model-choice: a model turned off stays off after a restart, and the last one stays on', async t => {
  const { open, models } = library(t);
  assert.equal(models.first('image'), 'openai');
  await models.change('off', 'openai');
  assert.equal(open().first('image'), 'flux2');
  await assert.rejects(models.change('off', 'flux2'), /at least one/);
  await assert.rejects(models.change('on', 'pixal3d'), /Install it first/);
  await models.change('on', 'openai');
  assert.equal(models.first('image'), 'openai');
});

test('generate.model-install: an installed model is offered; a failed one says why and can go on', async t => {
  const { root, models, named, settled } = library(t, { uv: 'case "$*" in *"hf download"*) [ -e "$MESH_MODELS/accepted" ] || { echo "Access to this model is restricted" >&2; exit 1; };; esac' });
  await models.change('install', 'hidream');
  await assert.rejects(models.change('install', 'flux3'), /Wait for the other model/);
  const failed = await settled('hidream');
  assert.deepEqual([failed.installed, failed.on, failed.error], [false, false, 'Access to this model is restricted']);
  writeFileSync(join(root, 'accepted'), '');
  await models.change('install', 'hidream');
  const done = await settled('hidream');
  assert.deepEqual([done.installed, done.on, done.error], [true, true, undefined]);
  await assert.rejects(models.change('install', 'trellis2'), /already installed/);
  assert.equal(named('flux3').installed, false);
});

test('generate.model-install: cancelling ends the download and keeps what is there', async t => {
  const { root, models, named } = library(t, { uv: 'echo $$ > "$MESH_MODELS/pid"; sleep 60' });
  await models.change('install', 'flux3');
  while (!existsSync(join(root, 'pid'))) await new Promise(done => setTimeout(done, 50));
  const started = Date.now();
  await models.change('cancel', 'flux3');
  assert.ok(Date.now() - started < 10_000);
  assert.deepEqual([named('flux3').installed, named('flux3').error, existsSync(join(root, 'flux3'))], [false, undefined, true]);
});
