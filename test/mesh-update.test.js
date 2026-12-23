import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openCatalog } from '../src/catalog.js';
import { planFetch } from '../src/fetch.js';
import { publishUpdate, recoverUpdate, reviewUpdate } from '../src/mesh-update.js';

const digest = text => createHash('sha256').update(text).digest('hex');
const names = ['chest', 'M_winner', ...['BaseColor', 'Normal', 'ORM'].map(c => 'T_winner_' + c)];
// An import from before the shared material.
const before = ['chest', 'M_GeneratedPBR', 'M_winner', ...['BaseColor', 'Normal', 'Roughness', 'Metallic'].map(c => 'T_winner_' + c)];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'update-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'Trial.uproject');
  const item = { to: '/Game/Generated/Props/chest', masterId: 'chest', sha256: digest('new'), kind: 'static-mesh' };
  const folder = join(root, 'Content/Generated/Props/chest');
  const staged = join(root, 'scratch/chest');
  const store = join(root, 'Saved/AssetBrowser/Imports');
  mkdirSync(store, { recursive: true });
  const receipt = join(store, digest(item.to) + '.json');
  const pending = join(store, digest(item.to) + '.pending');
  function delivery(dir, version, names) {
    mkdirSync(dir, { recursive: true });
    const packages = {};
    for (const name of names) {
      const data = name.startsWith('M_') ? name : version + name;
      writeFileSync(join(dir, name + '.uasset'), data);
      packages[name + '.uasset'] = digest(data);
    }
    return { ...item, version: names === before ? 1 : 2, sha256: digest(version), packages, slot: 'M_winner', mesh: 'chest', nanite: true };
  }
  const old = delivery(folder, 'old', before), next = delivery(staged, 'new', names);
  writeFileSync(receipt, JSON.stringify(old));
  return { project, item, folder, staged, pending, receipt, old, next };
}

test('browse.update: approval pins the exact baseline, design and export; artist edits block updates', t => {
  const { project, item, folder, receipt, old } = fixture(t);
  const review = reviewUpdate(project, item);
  assert.equal(review.nanite, true);
  assert.notEqual(reviewUpdate(project, { ...item, sha256: digest('another') }).token, review.token);
  assert.throws(() => reviewUpdate(project, { ...item, masterId: 'different' }), /baseline/);
  assert.throws(() => reviewUpdate(project, { ...item, skeleton: '/Game/Changed' }), /rig/);
  writeFileSync(receipt, JSON.stringify({ ...old, nanite: false }));
  assert.notEqual(reviewUpdate(project, item).token, review.token);
  writeFileSync(join(folder, 'M_winner.uasset'), 'hand painted');
  assert.throws(() => reviewUpdate(project, item), /changed/);
});

test('browse.update: fetch needs a matching single-asset confirmation, never a general overwrite flag', t => {
  const { project, item, folder } = fixture(t);
  const db = openCatalog(project + '.sqlite');
  t.after(() => db.close());
  writeFileSync(project, JSON.stringify({ EngineAssociation: '5.9' }));
  const file = project + '.glb';
  writeFileSync(project + '.fbx', 'new');
  const source = { file, generated: { kind: 'prop', master: { id: item.masterId }, delivery: { sha256: item.sha256 } } };
  db.prepare(`INSERT INTO assets(pack,path,name,kind,source,previews,previewKey)
    VALUES ('Props','chest.glb','chest',?,?,'[]','')`).run(item.kind, JSON.stringify(source));
  const pick = { pack: 'Props', path: 'chest.glb' };
  const plan = planFetch(db, [pick], project);
  assert.match(plan.blockers.join(), /cannot overwrite/);
  const { token } = plan.review;
  assert.deepEqual(planFetch(db, [pick], project, 'inherit', token).blockers, []);
  assert.throws(() => planFetch(db, [pick, pick], project, 'inherit', token), /not approved/);
  assert.throws(() => planFetch(db, [pick], project, 'off', token), /not approved/);
  writeFileSync(join(folder, 'artist.uasset'), 'custom');
  assert.throws(() => planFetch(db, [pick], project, 'inherit', token), /not approved/);
});

test('browse.update: install at the existing path and commit the new receipt', t => {
  const f = fixture(t);
  publishUpdate(f, f.staged, f.next);
  assert.equal(readFileSync(join(f.folder, 'chest.uasset'), 'utf8'), 'newchest');
  assert.deepEqual(JSON.parse(readFileSync(f.receipt)), f.next);
  assert.equal(existsSync(f.pending), false);
  assert.throws(() => reviewUpdate(f.project, f.item), /already installed/);
});

test('browse.update: a late artist edit aborts publication and returns the original folder intact', t => {
  const f = fixture(t);
  reviewUpdate(f.project, f.item);
  const file = join(f.folder, 'M_winner.uasset');
  writeFileSync(file, 'edited after approval');
  assert.throws(() => publishUpdate(f, f.staged, f.next), /changed/);
  assert.equal(readFileSync(file, 'utf8'), 'edited after approval');
  assert.equal(readFileSync(join(f.folder, 'chest.uasset'), 'utf8'), 'oldchest');
  assert.deepEqual(JSON.parse(readFileSync(f.receipt)), f.old);
  assert.equal(existsSync(f.pending), false);
});

for (const step of ['before rename', 'missing folder', 'installed', 'committed', 'external edit']) {
  test(`browse.update: recover after interruption: ${step}`, t => {
    const f = fixture(t);
    mkdirSync(f.pending);
    writeFileSync(join(f.pending, 'delivery.json'), JSON.stringify(f.next));
    if (step !== 'before rename') renameSync(f.folder, join(f.pending, 'previous'));
    if (['installed', 'committed', 'external edit'].includes(step)) renameSync(f.staged, f.folder);
    if (step === 'committed') writeFileSync(f.receipt, JSON.stringify(f.next));
    assert.equal(reviewUpdate(f.project, f.item).recover, true);
    const mesh = join(f.folder, 'chest.uasset');
    if (step === 'external edit') {
      writeFileSync(mesh, 'external');
      assert.throws(() => recoverUpdate(f), /changed/);
      assert.equal(readFileSync(mesh, 'utf8'), 'external');
      assert.ok(existsSync(join(f.pending, 'previous')));
      return;
    }
    recoverUpdate(f);
    assert.equal(existsSync(f.pending), false);
    assert.equal(readFileSync(mesh, 'utf8'), step === 'committed' ? 'newchest' : 'oldchest');
    assert.deepEqual(JSON.parse(readFileSync(f.receipt)), step === 'committed' ? f.next : f.old);
  });
}
