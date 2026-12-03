import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { embedAssets, ingest, openCatalog, renderTargets } from '../src/catalog.js';
import { record, redo, stateOf } from '../src/steps.js';
import { redoStep } from '../src/queue.js';

test('each step is redone when its input or version changes, and a failure waits for a redo', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asset-browser-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openCatalog(join(dir, 'catalog.sqlite'));
  const manifest = join(dir, 'manifest.json');
  writeFileSync(manifest, JSON.stringify({ pack: 'Ruins', assets: [
    { path: '/Game/M_Stone.M_Stone', name: 'M_Stone', kind: 'material' },
    { path: '/Game/SM_Pillar.SM_Pillar', name: 'SM_Pillar', kind: 'static-mesh' },
  ] }));
  await ingest(db, manifest, join(dir, 'previews'));
  const state = (step, name, version) => db.prepare(`SELECT ${stateOf(step, version)} AS s FROM assets a WHERE name = ?`).get(name).s;
  const embedder = id => ({ id, embedDocuments: texts => texts.map(() => new Float32Array([1, 0])) });

  assert.equal(state('render', 'SM_Pillar'), 'none', 'a mesh without an exported model has nothing to render');
  assert.equal(state('label', 'SM_Pillar'), 'none', 'nor a picture to label');
  assert.equal(state('embed', 'SM_Pillar', 'e1'), 'missing');
  assert.equal((await embedAssets(db, embedder('e1'))).embedded, 2);
  assert.equal(state('embed', 'SM_Pillar', 'e1'), 'done');
  assert.equal((await embedAssets(db, embedder('e1'))).selected, 0);
  db.prepare("UPDATE assets SET caption = 'A broken pillar.' WHERE name = 'SM_Pillar'").run();
  assert.equal(state('embed', 'SM_Pillar', 'e1'), 'stale');
  assert.equal((await embedAssets(db, embedder('e1'))).embedded, 1);
  assert.equal((await embedAssets(db, embedder('e2'))).embedded, 2, 'a new embedder embeds everything again');

  const [stone] = renderTargets(db);
  assert.equal(stone.path, '/Game/M_Stone.M_Stone');
  record(db, 'render', stone, 'render-v1', 'WebGL context lost');
  assert.equal(state('render', 'M_Stone'), 'failed');
  assert.equal(renderTargets(db).length, 0, 'a failed render is not retried by itself');
  assert.equal(redo(db, 'render', 'Ruins'), 1);
  assert.equal(state('render', 'M_Stone'), 'missing');
  record(db, 'render', stone, 'render-v0');
  assert.equal(state('render', 'M_Stone'), 'stale', 'an older render version is redone');
});

test('a pack the user redoes goes ahead of packs with fewer steps left', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asset-browser-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openCatalog(join(dir, 'catalog.sqlite'));
  for (const [pack, names] of [['Big', ['M_A', 'M_B']], ['Small', ['M_C']]]) {
    const manifest = join(dir, `${pack}.json`);
    writeFileSync(manifest, JSON.stringify({ pack, assets: names.map(name => ({ path: `/Game/${name}.${name}`, name, kind: 'material' })) }));
    await ingest(db, manifest, join(dir, 'previews'));
  }
  assert.equal(renderTargets(db)[0].pack, 'Small');
  redoStep(db, 'render', 'Big');
  assert.deepEqual(renderTargets(db).map(asset => asset.pack), ['Big', 'Big', 'Small']);
});
