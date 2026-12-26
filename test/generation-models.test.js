import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openCatalog } from '../src/catalog.js';
import { modelLibrary } from '../src/generation-models.js';

const script = name => fileURLToPath(new URL(`../mesh/${name}`, import.meta.url));

// uv is a stand-in, so install.py runs for real without downloading anything. The size of -5 GB cancels the 5 GB that
// install.py keeps free, so a full disk doesn't matter.
function library(t, { uv = 'exit 0' } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'supplydrop-models-'));
  const root = join(directory, 'models');
  for (const folder of ['bin', 'models/trellis2', 'models/image']) mkdirSync(join(directory, folder), { recursive: true });
  writeFileSync(join(directory, 'bin/uv'), `#!/bin/sh\n${uv}\n`, { mode: 0o755 });
  const db = openCatalog(join(directory, 'catalog.sqlite'));
  const open = () => modelLibrary(db, root, (name, args) => ['env', [`PATH=${join(directory, 'bin')}:${process.env.PATH}`, `MESH_MODELS=${root}`, 'python3', script(name),
    ...(name === 'install.py' ? [args[0], '-5'] : args)]]);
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
  await models.change('install', 'flux3');
  assert.equal(named('flux3').progress, 'Waiting for the others');
  await models.change('cancel', 'flux3');
  assert.equal(named('flux3').progress, undefined);
  const failed = await settled('hidream');
  assert.deepEqual([failed.installed, failed.on, failed.error], [false, false, 'Access to this model is restricted']);
  writeFileSync(join(root, 'accepted'), '');
  await models.change('install', 'hidream');
  const done = await settled('hidream');
  assert.deepEqual([done.installed, done.on, done.error], [true, true, undefined]);
  await assert.rejects(models.change('install', 'trellis2'), /already installed/);
  assert.equal(named('flux3').installed, false);
});

test('generate.model-install: the next model starts when the one before it is done', async t => {
  const { root, models, settled } = library(t);
  hidreamCode(root);
  await models.change('install', 'hidream');
  await models.change('install', 'flux3');
  assert.deepEqual([(await settled('flux3')).installed, (await settled('hidream')).installed], [true, true]);
});

test('generate.model-install: cancelling ends the download and keeps what is there', async t => {
  const { root, models, named } = library(t, { uv: 'echo $$ > "$MESH_MODELS/pid"; sleep 60' });
  await models.change('install', 'flux3');
  while (!existsSync(join(root, 'pid')) && named('flux3').progress) await new Promise(done => setTimeout(done, 50));
  const started = Date.now();
  await models.change('cancel', 'flux3');
  assert.ok(Date.now() - started < 10_000);
  assert.deepEqual([named('flux3').installed, named('flux3').error, existsSync(join(root, 'flux3'))], [false, undefined, true]);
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

test('models.link: adopts pre-existing shared weight folders without deleting local conflicts, and doctor catches LXSS symlinks', async t => {
  const { directory, root, models } = library(t);
  const shared = join(directory, 'windows-models');
  mkdirSync(join(shared, 'trellis2/hf/hub/models--test/snapshots/rev1'), { recursive: true });
  writeFileSync(join(shared, 'trellis2/hf/hub/models--test/snapshots/rev1/weights.bin'), 'shared-trellis');
  mkdirSync(join(shared, 'image/hf'), { recursive: true });
  writeFileSync(join(shared, 'image/hf/local.bin'), 'shared-flux2');
  mkdirSync(join(shared, 'flux3/model'), { recursive: true });
  writeFileSync(join(shared, 'flux3/model/w.bin'), 'shared-flux3');

  // Create a local conflict on image/hf (non-symlink) while trellis2/hf does not exist yet.
  mkdirSync(join(root, 'image/hf'), { recursive: true });
  writeFileSync(join(root, 'image/hf/mine.bin'), 'local-flux2');

  const res = await models.link(shared);
  assert.equal(res.folder, realpathSync(shared));
  assert.deepEqual(res.linked.map(item => `${item.model}/${item.part}`), ['trellis2/hf']);
  assert.deepEqual(res.conflicts.map(item => `${item.model}/${item.part}`), ['flux2/hf']);
  assert.deepEqual(res.available.map(item => `${item.model}/${item.part}`), ['flux3/model']);
  assert.equal(readFileSync(join(root, 'trellis2/hf/hub/models--test/snapshots/rev1/weights.bin'), 'utf8'), 'shared-trellis');
  assert.equal(readFileSync(join(root, 'image/hf/mine.bin'), 'utf8'), 'local-flux2', 'local conflict directory is preserved');

  const healthy = await models.doctor();
  assert.equal(healthy.ok, true);
  assert.deepEqual(healthy.brokenLinks, []);
});

test('models.uninstall: removes model and blocks uninstalling trellis2 while pixal3d depends on it', async t => {
  const { root, models, named } = library(t);
  mkdirSync(join(root, 'pixal3d/env'), { recursive: true });
  mkdirSync(join(root, 'pixal3d/model'), { recursive: true });
  writeFileSync(join(root, 'pixal3d/model/p.bin'), 'pixal-weights');
  mkdirSync(join(root, 'trellis2/env'), { recursive: true });

  // Uninstall trellis2 blocked while pixal3d exists.
  await assert.rejects(models.change('uninstall', 'trellis2'), /Pixal3D/);
  assert.equal(named('trellis2').installed, true);

  // Uninstall pixal3d succeeds and removes its files.
  await models.change('uninstall', 'pixal3d');
  assert.equal(named('pixal3d').installed, false);
  assert.equal(existsSync(join(root, 'pixal3d')), false);

  // Now trellis2 can be uninstalled cleanly.
  await models.change('uninstall', 'trellis2');
  assert.equal(named('trellis2').installed, false);
  assert.equal(existsSync(join(root, 'trellis2')), false);
  await assert.rejects(models.change('uninstall', 'openai'), /online/);
});
