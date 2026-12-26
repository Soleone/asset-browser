import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { assetAt, characters, fitting, motionSets, openCatalog, packs, saveAssets, saveMotionSet, scene, search, setClipCategory, similarClips, workRevision } from '../src/catalog.js';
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

// A stored file with Epic's bone names, each lying along the X axis the mannequins use. A creature has them the other way around.
function writeRig(dir, name, { spine = 5, creature = false } = {}) {
  const side = creature ? -1 : 1;
  const nodes = [['pelvis', 0], ...Array.from({ length: spine }, (_, i) => [`spine_0${i + 1}`, 0.1]),
    ...[['l', 1], ['r', -1]].flatMap(([s, x]) => [[`clavicle_${s}`, x * 0.1], [`upperarm_${s}`, x * 0.2], [`lowerarm_${s}`, x * 0.3], [`hand_${s}`, x * 0.3],
      [`thigh_${s}`, x * -0.1], [`calf_${s}`, x * -0.4], [`foot_${s}`, x * -0.4]])];
  const json = Buffer.from(JSON.stringify({ nodes: nodes.map(([bone, x]) => ({ name: bone, translation: [x * side, 0, 0] })) }));
  const header = Buffer.alloc(20);
  header.writeUInt32LE(json.length, 12);
  writeFileSync(join(dir, name), Buffer.concat([header, json]));
}

test('agent.facts: a generated asset tells how it was made, without its nested measurements', t => {
  const { db, file, add } = catalog(t);
  add('Sword', { source: { generated: { prompt: 'a longsword', imageModel: null, delivery: { seed: 42 }, warnings: [{ kind: 'thin' }], seed: 7 } } });
  const { text } = assetAt(db, 'A', '/Game/Sword.Sword', dirname(file));
  assert.match(text, /^Generated: prompt a longsword, seed 7$/m);
});

test('preview.fits: clips and characters find each other across packs by their bones', t => {
  const { db, file, add } = catalog(t);
  const previews = dirname(file);
  for (const [name, options] of [['manny.glb'], ['ue4.glb', { spine: 3 }], ['cat.glb', { creature: true }]]) writeRig(previews, name, options);
  const clip = (name, pack, Skeleton, glb) => add(name, { pack, kind: 'animation', source: { Skeleton }, media: `[{"role":"animation","file":"${glb}"}]` });
  const mesh = (name, pack, source, glb = 'manny.glb') => add(name, { pack, kind: 'skeletal-mesh', source, media: `[{"role":"model","file":"${glb}"}]` });
  clip('Walk', 'New', 'Manny', 'manny.glb');
  clip('Run', 'Old', 'UE4', 'ue4.glb');
  clip('Walk', 'Old', 'UE4', 'ue4.glb');
  clip('Pounce', 'Zoo', 'Cat', 'cat.glb');
  add('Montage', { pack: 'New', kind: 'animation', source: { Skeleton: 'Manny', unrealClass: 'AnimMontage' }, media: '[{"role":"animation","file":"manny.glb"}]' });
  add('Talk', { pack: 'Mine', kind: 'animation', source: { generated: { kind: 'motion' } }, media: '[{"role":"animation","file":"talk.glb"}]' });
  mesh('SKM_Manny', 'New', { Skeleton: 'Manny', Triangles: 900, sizeCm: [110, 40, 180] });
  mesh('Manny_Trousers', 'New', { Skeleton: 'Manny', sizeCm: [40, 40, 100] });
  mesh('Knight', 'Old', { Skeleton: 'UE4', sizeCm: [110, 40, 190] }, 'ue4.glb');
  mesh('Cat', 'Zoo', { Skeleton: 'Cat', sizeCm: [30, 80, 40] }, 'cat.glb');
  mesh('Guard', 'Mine', { previewRig: 'manny', sizeCm: [110, 40, 180], generated: { kind: 'character' } });
  mesh('Statue', 'Mine', { generated: { kind: 'character' } });
  const fits = (pack, name) => {
    const found = fitting(db, pack, `/Game/${name}.${name}`, previews);
    return [found.rig, ...found.fits.map(fit => `${fit.pack}/${fit.name}${fit.close ? ' (close)' : ''}`)];
  };
  assert.deepEqual(fits('Mine', 'Guard'), ['ue5', 'Mine/Talk', 'New/Walk', 'Old/Run (close)'], 'a name once, the closest copy');
  assert.deepEqual(fits('Old', 'Knight'), ['ue4', 'Old/Run', 'Old/Walk', 'Mine/Talk (close)']);
  assert.deepEqual(fits('New', 'Manny_Trousers'), fits('New', 'SKM_Manny'), 'a part plays clips too');
  assert.deepEqual(fits('New', 'Walk'), ['ue5', 'New/SKM_Manny', 'Mine/Guard', 'Old/Knight (close)'], 'but is not offered as a character');
  assert.deepEqual(fits('Mine', 'Talk'), fits('New', 'Walk'), 'a generated motion starts on Manny');
  assert.deepEqual([fits('Zoo', 'Cat'), fits('Zoo', 'Pounce')], [[null, 'Zoo/Pounce'], [null, 'Zoo/Cat']], 'an animal with the same bone names keeps to its own');
  assert.deepEqual(fits('Mine', 'Statue'), [null]);

  const plays = (clip, on) => scene(db, ...clip, previews, on).mesh?.name;
  const walk = ['New', '/Game/Walk.Walk'];
  assert.deepEqual([plays(walk), plays(walk, 'Mine\n/Game/Guard.Guard'), plays(walk, 'Zoo\n/Game/Cat.Cat')], ['SKM_Manny', 'Guard', 'SKM_Manny']);

  db.exec("INSERT INTO pack_preferences(pack,hidden) VALUES ('Old',1)");
  assert.deepEqual(fits('Mine', 'Guard'), ['ue5', 'Mine/Talk', 'New/Walk']);
  assert.deepEqual(fits('Old', 'Knight').slice(1, 3), ['Old/Run', 'Old/Walk'], 'a hidden pack keeps its own');
});

test('browse.mannequin: a mannequin filter lists the clips and meshes with its bones', async t => {
  const { db, file, add } = catalog(t);
  const previews = dirname(file);
  writeRig(previews, 'manny.glb');
  writeRig(previews, 'ue4.glb', { spine: 3 });
  add('Walk', { kind: 'animation', source: { Skeleton: 'A' }, media: '[{"role":"animation","file":"manny.glb"}]' });
  add('Knight', { kind: 'skeletal-mesh', source: { Skeleton: 'B' }, media: '[{"role":"model","file":"ue4.glb"}]' });
  add('Guard', { kind: 'skeletal-mesh', source: { previewRig: 'manny' } });
  const names = async skeleton => (await search(db, '', { skeleton, limit: 9, offset: 0 }, previews, null)).results.map(a => a.name).sort();
  assert.deepEqual([await names('ue5-mannequin'), await names('ue4-mannequin')], [['Guard', 'Walk'], ['Knight']]);
  const replaced = { path: '/Game/Knight.Knight', name: 'Knight', kind: 'skeletal-mesh', source: '{"Skeleton":"B"}', previews: '[]', previewKey: '', media: [{ role: 'model', file: 'manny.glb' }] };
  saveAssets(db, 'A', [replaced]);
  assert.deepEqual(await names('ue5-mannequin'), ['Knight'], 'a pack imported again is read again');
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
  const directory = mkdtempSync(join(tmpdir(), 'supplydrop-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'catalog.sqlite');
  const old = openCatalog(file);
  old.exec('DROP TABLE project_briefs; PRAGMA user_version = 7');
  old.close();
  const db = openCatalog(file);
  t.after(() => db.close());
  assert.deepEqual(projects(db), []);
  const backup = new DatabaseSync(`${file}.backup`, { readOnly: true });
  t.after(() => backup.close());
  assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 7, 'the catalog as it was is kept beside it');
});

test('a new catalog needs no backup, and one from a newer version is left alone', t => {
  const directory = mkdtempSync(join(tmpdir(), 'supplydrop-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'catalog.sqlite');
  const newer = openCatalog(file);
  assert.equal(existsSync(`${file}.backup`), false);
  newer.exec('PRAGMA user_version = 99');
  newer.close();
  assert.throws(() => openCatalog(file), /Update Supplydrop/);
  assert.throws(() => openCatalog(file, { readOnly: true }), /Update Supplydrop/);
  const db = new DatabaseSync(file, { readOnly: true });
  t.after(() => db.close());
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 99);
});

test('animations.sets: a set is replaced as a whole, outlives its clips and goes without any', t => {
  const { db, add } = catalog(t);
  for (const name of ['Idle', 'Walk', 'Stop']) add(name, { kind: 'animation' });
  add('SM_Sword');
  const clip = role => ({ role, pack: 'A', path: `/Game/${role}.${role}` });
  saveMotionSet(db, { name: ' Guard ', clips: [clip('Idle'), clip('Walk')] });
  saveMotionSet(db, { name: 'Guard', clips: [clip('Idle'), clip('Stop')] });
  const saved = [{ name: 'Guard', clips: [clip('Idle'), clip('Stop')], characters: [] }];
  assert.deepEqual(motionSets(db), saved);
  assert.throws(() => saveMotionSet(db, { name: 'Guard', clips: [clip('Idle'), clip('SM_Sword')] }), /Unknown animation/);
  assert.deepEqual(motionSets(db), saved, 'a refused change keeps the old set');
  db.exec("DELETE FROM assets WHERE name = 'Stop'");
  assert.deepEqual(motionSets(db), saved);
  saveMotionSet(db, { name: 'Guard', clips: [clip('Stop'), clip('Walk')] });
  assert.deepEqual(motionSets(db)[0].clips, [clip('Stop'), clip('Walk')], 'the rest can change while one is gone');
  saveMotionSet(db, { name: 'Guard', clips: [] });
  assert.deepEqual(motionSets(db), []);
});

test('animations.sets: characters share a set, use one at a time, and a renamed set keeps them', t => {
  const { db, add } = catalog(t);
  add('Idle', { kind: 'animation' });
  const clips = [{ role: 'Idle', pack: 'A', path: '/Game/Idle.Idle' }];
  const [captain, guard] = ['Captain', 'Guard'].map(name => ({ pack: 'A', path: `/Game/${name}.${name}` }));
  saveMotionSet(db, { name: 'On duty', clips, characters: [captain, guard] });
  saveMotionSet(db, { name: 'Patrol', clips: [], characters: [guard] });
  assert.deepEqual(motionSets(db), [{ name: 'On duty', clips, characters: [captain] }, { name: 'Patrol', clips: [], characters: [guard] }]);
  assert.throws(() => saveMotionSet(db, { name: 'Patrol', was: 'On duty', clips }), /already a set called Patrol/);
  saveMotionSet(db, { name: 'Alert', was: 'On duty', clips });
  assert.deepEqual(motionSets(db)[0], { name: 'Alert', clips, characters: [captain] });
});

test('animations.categories: a corrected category holds for every copy of a clip until it is taken back', t => {
  const { db, file, add } = catalog(t);
  const previews = dirname(file);
  writeRig(previews, 'cat.glb', { creature: true });
  for (const pack of ['A', 'B']) add('Pounce', { pack, kind: 'animation', source: { Skeleton: 'Cat', SequenceLength: '1.5' }, media: '[{"role":"animation","file":"cat.glb"}]' });
  add('Cat', { kind: 'skeletal-mesh', source: { Skeleton: 'Cat' }, media: '[{"role":"model","file":"cat.glb"}]' });
  const filed = () => fitting(db, 'A', '/Game/Cat.Cat', previews).fits.map(({ name, category, seconds }) => [name, category, seconds]);
  setClipCategory(db, ['Pounce'], 'Attack');
  assert.deepEqual(filed(), [['Pounce', 'Attack', 1.5]]);
  setClipCategory(db, ['pounce'], null);
  assert.deepEqual(filed(), [['Pounce', null, 1.5]]);
});

test('animations.character: whole bodies and animals that have animations can be chosen, parts and weapons not', t => {
  const { db, file, add } = catalog(t);
  const previews = dirname(file);
  for (const [name, options] of [['manny.glb'], ['cat.glb', { creature: true }]]) writeRig(previews, name, options);
  const mesh = (name, pack, source, glb = 'manny.glb') => add(name, { pack, kind: 'skeletal-mesh', source, media: `[{"role":"model","file":"${glb}"}]` });
  mesh('Knight', 'A', { Skeleton: 'Manny', sizeCm: [110, 40, 180] });
  mesh('Knight', 'B', { Skeleton: 'Manny', sizeCm: [110, 40, 180] });
  mesh('Trousers', 'A', { Skeleton: 'Manny', sizeCm: [40, 40, 100] });
  mesh('Cat', 'Zoo', { Skeleton: 'Cat', sizeCm: [30, 80, 40] }, 'cat.glb');
  mesh('Collar', 'Zoo', { Skeleton: 'Cat', sizeCm: [10, 10, 5] }, 'cat.glb');
  mesh('Statue', 'Zoo', { Skeleton: 'Stone', sizeCm: [30, 80, 40] }, 'cat.glb');
  add('Pounce', { pack: 'Zoo', kind: 'animation', source: { Skeleton: 'Cat' }, media: '[{"role":"animation","file":"cat.glb"}]' });
  const clips = { Idle: { frames: 73, metres_per_second: 0 }, Slither: { frames: 30, metres_per_second: 0.4 } };
  mesh('Cobra', 'Mine', { generated: { kind: 'creature', clips } }, 'cat.glb');
  setClipCategory(db, ['Slither'], 'Sneaky');
  const { fits } = fitting(db, 'Mine', '/Game/Cobra.Cobra', previews);
  assert.deepEqual(fits.map(({ name, seconds, category }) => [name, seconds, category]), [['Idle', 3, null], ['Slither', 1.25, 'Sneaky']], 'a creature plays its own');
  const { model, animation, clip } = scene(db, 'Mine', fits[1].path, previews);
  assert.deepEqual([model, animation, clip], [join(previews, 'cat.glb'), null, 'Slither']);
  assert.deepEqual(characters(db, previews).map(({ pack, name, on }) => [pack, name, on]), [['Mine', 'Cobra', 'Mine\n/Game/Cobra.Cobra'], ['Zoo', 'Cat', 'Cat'], ['A', 'Knight', 'mannequin']]);
});

test('animations.similar: animations come by how alike their descriptions are, each name once', async t => {
  const { db, add } = catalog(t);
  const describe = db.prepare("UPDATE assets SET embedding = ?, embedder = 'test' WHERE id = ?");
  const clip = (name, pack, ...vector) => describe.run(new Uint8Array(new Float32Array(vector).buffer), add(name, { pack, kind: 'animation' }));
  clip('Sneak', 'A', 1, 0);
  clip('Dance', 'A', 0, 1);
  clip('Creep', 'A', 0.8, 0.6);
  clip('creep', 'B', 0.8, 0.6);
  assert.deepEqual(await similarClips(db, 'A', '/Game/Sneak.Sneak'), ['creep', 'dance']);
  add('New', { kind: 'animation' });
  assert.deepEqual(await similarClips(db, 'A', '/Game/New.New'), []);
});
