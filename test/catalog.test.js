import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { motionSets, openCatalog, packs, saveMotionSet, scene, search, workRevision, links } from '../src/catalog.js';
import { projects } from '../src/fetch.js';
import { record, redo } from '../src/steps.js';

function catalog(t) {
  const dir = mkdtempSync(join(tmpdir(), 'asset-catalog-'));
  const file = join(dir, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const put = db.prepare(`INSERT INTO assets(pack,path,name,kind,source,previews,previewKey,media)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`);
  const index = db.prepare(`INSERT INTO asset_search(rowid,name,source,caption,tags) VALUES (?,?,?,'','')`);
  function add(name, { pack = 'A', kind = 'static-mesh', source = {}, preview = '', media = '[]' } = {}) {
    const path = `/Game/${name}.${name}`;
    const { id } = put.get(pack, path, name, kind, JSON.stringify(source), JSON.stringify(preview ? [preview] : []), preview, media);
    index.run(id, name, path);
    return id;
  }
  return { db, file, add };
}

test('preview.manny: rigged generated models discover playable clips on a known Manny rig without claiming an Unreal skeleton', t => {
  const { db, add } = catalog(t);
  const source = { Skeleton: 'MannyRig' };
  const media = '[{"role":"animation","file":"walk.glb"}]';
  add('Undead', { kind: 'skeletal-mesh', source: { previewRig: 'manny' } });
  add('StaticPreview', { kind: 'skeletal-mesh', source: { generated: { kind: 'character' } } });
  add('SKM_Manny_Simple', { kind: 'skeletal-mesh', pack: 'B', source });
  add('Walk', { kind: 'animation', pack: 'B', source, media });
  add('Missing', { kind: 'animation', pack: 'B', source });
  add('OtherRig', { kind: 'animation', pack: 'B', source: { Skeleton: 'Creature' }, media });
  add('Generated', { kind: 'animation', pack: 'C', source: { generated: { kind: 'motion' } }, media });
  add('Unverified', { kind: 'animation', pack: 'C', source, media });
  const get = name => links(db, 'A', `/Game/${name}.${name}`, 'previews');
  assert.deepEqual(get('Undead').animations.map(a => a.name), ['Generated', 'Walk']);
  assert.equal(get('Undead').skeleton, null);
  assert.deepEqual(get('StaticPreview').animations, []);
  db.exec("INSERT INTO pack_preferences(pack,hidden) VALUES ('B',1)");
  assert.deepEqual(get('Undead').animations.map(a => a.name), ['Generated']);
});

test('a slot without preview media does not override the model material', t => {
  const { db, add } = catalog(t);
  add('SM_Sword', { source: { materialSlots: ['/Game/M_Empty.M_Empty', '/Game/M_Baked.M_Baked'] } });
  add('M_Empty', { kind: 'material' });
  add('M_Baked', { kind: 'material', media: '[{"role":"material","file":"baked.glb"}]' });
  assert.deepEqual(scene(db, 'A', '/Game/SM_Sword.SM_Sword', 'previews').materials,
    { M_Baked: { material: join('previews', 'baked.glb') } });
});

test('browse pages in preview order with filters and keeps pack counts current', async t => {
  const { db, add } = catalog(t);
  add('Alpha');
  const beta = add('Beta', { preview: 'beta.png', source: { fabTitle: 'Named pack', Skeleton: 'Rig' } });
  add('Cue', { kind: 'sound', source: { unrealClass: 'SoundCue' } });
  add('Elsewhere', { pack: 'B', preview: 'elsewhere.png' });
  const browse = opts => search(db, '', { limit: 2, offset: 0, ...opts }, 'previews');
  const names = page => page.results.map(asset => asset.name);
  const first = await browse();
  assert.deepEqual(names(first), ['Beta', 'Elsewhere']);
  assert.deepEqual(names(await browse({ offset: first.nextOffset })), ['Alpha', 'Cue']);
  assert.deepEqual(names(await browse({ pack: 'A,B', kind: '-sound,material', offset: 2 })), ['Alpha']);
  assert.deepEqual(names(await browse({ pack: '-B', composites: false })), ['Beta', 'Alpha']);
  assert.deepEqual(names(await browse({ pack: 'A', kind: 'static-mesh', skeleton: 'Rig' })), ['Beta']);
  assert.deepEqual(packs(db).find(pack => pack.pack === 'A'), { pack: 'A', title: 'Named pack', assets: 3, withMedia: 0 });
  db.prepare('UPDATE assets SET media = ? WHERE id = ?').run('[{"role":"model","file":"beta.glb"}]', beta);
  assert.equal(packs(db).find(pack => pack.pack === 'A').withMedia, 1);
});

test('animation filters keep assets whose skeleton has enough clips and a matching one, and tell a mesh its clips', async t => {
  const { db, add } = catalog(t);
  const on = Skeleton => ({ source: { Skeleton } });
  add('SK_Ogre', { kind: 'skeletal-mesh', ...on('Ogre') });
  add('SK_Imp', { kind: 'skeletal-mesh', ...on('Imp') });
  add('Ogre_Walk', { kind: 'animation', ...on('Ogre') });
  add('Ogre_Hit_Front', { kind: 'animation', pack: 'B', ...on('Ogre') });
  add('BS_Ogre_Move', { kind: 'animation', source: { Skeleton: 'Ogre', unrealClass: 'BlendSpace' } });
  add('Imp_Walk', { kind: 'animation', ...on('Imp') });
  add('Imp_Death', { kind: 'animation', ...on('Imp') });
  const meshes = opts => search(db, '', { kind: 'skeletal-mesh', limit: 10, offset: 0, ...opts }, 'previews');
  const names = page => page.results.map(asset => asset.name);
  assert.deepEqual(names(await meshes({ minAnimations: 2 })), ['SK_Imp', 'SK_Ogre'], 'counts clips from every pack');
  assert.deepEqual(names(await meshes({ minAnimations: 3 })), [], 'a blend space is not a clip');
  const [ogre] = (await meshes({ withAnimation: ['hit front'] })).results;
  assert.deepEqual([ogre.name, ogre.animations], ['SK_Ogre', { count: 2, matching: { 'hit front': ['Ogre_Hit_Front'] } }]);
  assert.deepEqual(names(await meshes({ withAnimation: ['hit', 'death'] })), [], 'every phrase must match');
  assert.deepEqual((await meshes({ withAnimation: ['death'] })).results[0].animations, { count: 2, matching: { death: ['Imp_Death'] } });
  await assert.rejects(meshes({ withAnimation: ['-'] }), /needs at least one word/);
});

test('animation discovery hides stock mannequins but finds clips on their rigs across packs', async t => {
  const { db, add } = catalog(t);
  const mesh = (name, Skeleton) => add(name, { kind: 'skeletal-mesh', source: { Skeleton } });
  const clip = (name, Skeleton) => add(name, { kind: 'animation', pack: 'B', source: { Skeleton } });
  mesh('SK_Mannequin', '/Game/Demo/UE4Rig.UE4Rig');
  mesh('SKM_Manny_Simple', '/Game/ThirdPerson/UE5Rig.UE5Rig');
  mesh('SK_Mannequin_Guard', '/Game/Demo/UE4Rig.UE4Rig');
  clip('UE4_Hit', '/Game/Demo/UE4Rig.UE4Rig');
  clip('UE5_Hit', '/Game/ThirdPerson/UE5Rig.UE5Rig');
  clip('Ogre_Hit', '/Game/Ogre/Rig.Rig');
  const names = async (opts, query = '') => (await search(db, query,
    { limit: 10, offset: 0, fields: ['name'], ...opts }, 'previews')).results.map(a => a.name);
  const meshes = { kind: 'skeletal-mesh' };
  assert.deepEqual(await names({ ...meshes, minAnimations: 1 }), ['SK_Mannequin_Guard']);
  assert.deepEqual(await names({ ...meshes, withAnimation: ['hit'] }, 'mannequin'), ['SK_Mannequin_Guard']);
  assert.deepEqual(await names({ ...meshes, withAnimation: ['hit'], includeMannequin: true }),
    ['SKM_Manny_Simple', 'SK_Mannequin', 'SK_Mannequin_Guard']);
  assert.deepEqual(await names({ ...meshes, skeleton: '/Game/Demo/UE4Rig.UE4Rig' }), ['SK_Mannequin', 'SK_Mannequin_Guard']);
  assert.deepEqual(await names({ kind: 'animation', pack: 'B', skeleton: 'mannequin' }), ['UE4_Hit', 'UE5_Hit']);
});

function vectors(db) {
  const update = db.prepare('UPDATE assets SET embedder = ?, embedding = ? WHERE id = ?');
  return (id, values) => {
    update.run('test:2', new Uint8Array(Float32Array.from(values).buffer), id);
    record(db, 'embed', { id, input: '' }, 'test:2');
  };
}

test('only scores related matches when the direct hits cannot prove the page and its next offset', async t => {
  const { db, add } = catalog(t);
  const saveVector = vectors(db);
  saveVector(add('PotA'), [1, 0]);
  saveVector(add('PotB'), [1, 0]);
  saveVector(add('Cauldron'), [1, 0]);
  let calls = 0;
  const embedder = { id: 'test:2', minScore: 0.4, embedQuery: async () => { calls++; return Float32Array.of(1, 0); } };
  const page = (limit, offset) => search(db, 'pot', { limit, offset }, 'previews', embedder);
  const first = await page(1, 0);
  assert.equal(first.results[0].name, 'PotA');
  assert.equal(first.nextOffset, 1);
  assert.equal(calls, 0);
  const second = await page(1, 1);
  assert.equal(second.results[0].name, 'PotB');
  assert.equal(second.nextOffset, 2, 'a remaining related hit makes another page');
  const last = await page(1, 2);
  assert.deepEqual(last.results.map(asset => [asset.name, asset.match]), [['Cauldron', 'related']]);
  assert.equal(last.nextOffset, null);
});

test('semantic searches see vector changes made on either catalog connection', async t => {
  const { db, file, add } = catalog(t);
  const jar = add('Jar');
  const box = add('Box', { pack: 'B' });
  const write = vectors(db);
  write(jar, [1, 0]);
  write(box, [0, 1]);
  const embedder = { id: 'test:2', minScore: 0.4, embedQuery: async () => Float32Array.of(1, 0) };
  const meaning = async pack => (await search(db, 'container', { fields: ['meaning'], limit: 5, offset: 0, pack }, 'previews', embedder))
    .results.map(asset => asset.name);
  assert.deepEqual(await meaning(), ['Jar']);
  assert.deepEqual(await meaning('B'), []);
  write(box, [1, 0]);
  assert.deepEqual(await meaning(), ['Jar', 'Box']);
  const other = openCatalog(file);
  try { other.prepare('DELETE FROM assets WHERE id = ?').run(jar); }
  finally { other.close(); }
  assert.deepEqual(await meaning(), ['Box']);
  assert.deepEqual(await meaning('B'), ['Box']);
});

test('a filtered search by meaning never narrows the next one, and leaves out packs hidden since', async t => {
  const { db, add } = catalog(t);
  const write = vectors(db);
  write(add('Jar'), [1, 0]);
  write(add('Box', { pack: 'B' }), [1, 0]);
  const embedder = { id: 'test:2', minScore: 0.4, embedQuery: async () => Float32Array.of(1, 0) };
  const meaning = async pack => (await search(db, 'container', { fields: ['meaning'], limit: 5, offset: 0, pack }, 'previews', embedder))
    .results.map(asset => asset.name);
  assert.deepEqual(await meaning('B'), ['Box']);
  assert.deepEqual(await meaning(), ['Jar', 'Box']);
  db.prepare("INSERT INTO pack_preferences(pack, hidden) VALUES ('B', 1)").run();
  assert.deepEqual(await meaning(), ['Jar']);
});

test('the work revision moves when assets arrive, their media change or a step is redone, not when labels are saved', t => {
  const { db, add } = catalog(t);
  const start = workRevision(db);
  const id = add('Crate');
  assert.equal(workRevision(db), start + 1);
  db.prepare("UPDATE assets SET caption = 'A crate', tags = '[\"wood\"]' WHERE id = ?").run(id);
  assert.equal(workRevision(db), start + 1);
  db.prepare("UPDATE assets SET media = '[{\"role\":\"render\"}]' WHERE id = ?").run(id);
  assert.equal(workRevision(db), start + 2);
  db.prepare("INSERT INTO asset_steps(asset, step, input, producer) VALUES (?, 'render', '', '')").run(id);
  redo(db, 'render');
  assert.equal(workRevision(db), start + 3);
});

test('a catalog from 0.7.0, which had no project notes, gets them when it opens', t => {
  const directory = mkdtempSync(join(tmpdir(), 'asset-browser-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'catalog.sqlite');
  const old = openCatalog(file);
  old.exec('DROP TABLE project_briefs; PRAGMA user_version = 7');
  old.close();
  const db = openCatalog(file);
  t.after(() => db.close());
  assert.deepEqual(projects(db), []);
});

test('preview.sets: a set is replaced as a whole, outlives its clips and goes without any', t => {
  const { db, add } = catalog(t);
  for (const name of ['Idle', 'Walk', 'Stop']) add(name, { kind: 'animation' });
  add('SM_Sword');
  const clip = role => ({ role, pack: 'A', path: `/Game/${role}.${role}` });
  saveMotionSet(db, ' Guard ', [clip('Idle'), clip('Walk')]);
  saveMotionSet(db, 'Guard', [clip('Idle'), clip('Stop')]);
  const saved = [{ name: 'Guard', clips: [clip('Idle'), clip('Stop')] }];
  assert.deepEqual(motionSets(db), saved);
  assert.throws(() => saveMotionSet(db, 'Guard', [clip('Idle'), clip('SM_Sword')]), /Unknown animation/);
  assert.deepEqual(motionSets(db), saved, 'a refused change keeps the old set');
  db.exec("DELETE FROM assets WHERE name = 'Stop'");
  assert.deepEqual(motionSets(db), saved);
  saveMotionSet(db, 'Guard', []);
  assert.deepEqual(motionSets(db), []);
});
