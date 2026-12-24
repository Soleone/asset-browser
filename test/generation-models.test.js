import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openCatalog } from '../src/catalog.js';
import { modelLibrary } from '../src/generation-models.js';

const script = name => fileURLToPath(new URL(`../mesh/${name}`, import.meta.url));

// uv is a stand-in, so install.py runs for real without downloading anything.
function library(t, { uv = 'exit 0' } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'supplydrop-models-'));
  const root = join(directory, 'models');
  for (const folder of ['bin', 'models/trellis2', 'models/image']) mkdirSync(join(directory, folder), { recursive: true });
  writeFileSync(join(directory, 'bin/uv'), `#!/bin/sh\n${uv}\n`, { mode: 0o755 });
  const db = openCatalog(join(directory, 'catalog.sqlite'));
  const open = () => modelLibrary(db, root, (name, args) => ['env', [`PATH=${join(directory, 'bin')}:${process.env.PATH}`, `MESH_MODELS=${root}`, 'python3', script(name),
    ...(name === 'install.py' ? [args[0], '0'] : args)]]);
  const models = open();
  t.after(async () => { await models.shutdown(); db.close(); rmSync(directory, { recursive: true, force: true }); });
  const named = id => Object.values(models.list()).flat().find(model => model.id === id);
  const settled = async id => { while (named(id).progress) await new Promise(done => setTimeout(done, 50)); return named(id); };
  const moved = async folder => {
    await models.change('move', folder);
    while (models.move().progress) await new Promise(done => setTimeout(done, 50));
    return models.move().error;
  };
  return { directory, root, open, models, named, settled, moved };
}

// HiDream as an earlier try left it: with its code, which doesn't come through uv.
function hidreamCode(root) {
  mkdirSync(join(root, 'hidream/code'), { recursive: true });
  for (const file of ['.installing', 'code/inference.py']) writeFileSync(join(root, 'hidream', file), '');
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
  hidreamCode(root);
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

test('generate.model-folder: picking a folder or cancelling leaves downloads in place', async t => {
  const { directory, root, models } = library(t);
  const picker = join(directory, 'bin/powershell.exe');
  writeFileSync(picker, '#!/bin/sh\necho "D:/My Models"\n', { mode: 0o755 });
  writeFileSync(join(directory, 'bin/wslpath'), '#!/bin/sh\necho "/mnt/d/${2#D:/}"\n', { mode: 0o755 });
  assert.deepEqual(await models.files('pick'), { folder: '/mnt/d/My Models' });
  writeFileSync(picker, '#!/bin/sh\nexit 0\n');
  assert.deepEqual(await models.files('pick'), { folder: null });
  assert.equal((await models.files()).folder, realpathSync(root));
});

test('generate.model-folder: moving takes every download along, also from other folders and to another disk, and back', async t => {
  const { directory, root, models, settled, moved } = library(t, { uv: 'case "$*" in *"hf download"*) echo new > "$9/weights";; esac' });
  const read = path => readFileSync(join(root, path), 'utf8');
  mkdirSync(join(root, 'trellis2/hf/hub'), { recursive: true });
  writeFileSync(join(root, 'trellis2/hf/hub/blob'), 'trellis');
  symlinkSync('hub/blob', join(root, 'trellis2/hf/snapshot'));
  mkdirSync(join(directory, 'old'));
  writeFileSync(join(directory, 'old/weights'), 'flux');
  mkdirSync(join(root, 'flux3'));
  symlinkSync(join(directory, 'old'), join(root, 'flux3/model'));
  assert.deepEqual((await models.files()).models, { trellis2: { bytes: 7, elsewhere: false }, flux3: { bytes: 4, elsewhere: true } });

  assert.match(await moved('models'), /whole path/);
  assert.match(await moved(join(root, 'trellis2/hf/new')), /not inside a model/);
  const otherDisk = mkdtempSync('/dev/shm/supplydrop-models-');
  t.after(() => rmSync(otherDisk, { recursive: true, force: true }));
  for (const folder of [join(directory, 'new'), otherDisk, join(directory, 'again'), root]) {
    assert.equal(await moved(folder), undefined);
    const files = await models.files();
    assert.equal(files.folder, realpathSync(folder));
    assert.ok(Object.values(files.models).every(({ elsewhere }) => !elsewhere));
    assert.deepEqual([read('trellis2/hf/snapshot'), read('flux3/model/weights')], ['trellis', 'flux']);
    assert.equal(realpathSync(join(root, 'flux3/model')), join(realpathSync(folder), 'flux3/model'));
  }
  assert.ok(!lstatSync(join(root, 'flux3/model')).isSymbolicLink());
  assert.deepEqual([join(directory, 'old'), join(directory, 'new/flux3/model'), join(otherDisk, 'flux3/model')].map(existsSync), [false, false, false]);

  await moved(otherDisk);
  hidreamCode(root);
  await models.change('install', 'hidream');
  assert.equal((await settled('hidream')).installed, true);
  assert.equal(realpathSync(join(root, 'hidream/model')), join(otherDisk, 'hidream/model'));
});
