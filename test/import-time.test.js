import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openCatalog } from '../src/catalog.js';
import { followPack, packLeft, packsLeft, stepLeft } from '../src/import-time.js';
import { logPackTime, packEstimates } from '../src/pack-times.js';
import { initQueue } from '../src/queue.js';

function catalog(t) {
  const root = mkdtempSync(join(tmpdir(), 'supplydrop-import-time-'));
  const file = join(root, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  initQueue(db);
  const add = db.prepare("INSERT INTO fab_queue (id, title, url, engine, estimatedBytes, state, kinds) VALUES (?, ?, '', '', ?, 'imported', ?)");
  return { db, file, add: (id, gb, kinds) => add.run(id, `Pack ${id}`, gb * 1e9, JSON.stringify(kinds)) };
}
const near = (value, wanted) => assert.ok(Math.abs(value / wanted - 1) < 0.1, `${value} is not near ${wanted}`);

test('import.time-left: a pack goes by its size and assets when known, or else by the average, known after three', t => {
  const { db, add } = catalog(t);
  const seconds = (gb, meshes) => 60 + 100 * gb + 2 * meshes;
  const log = i => {
    const [gb, meshes] = [1 + i % 5, 50 * (i % 7)];
    add(String(i), gb, { 'static-mesh': meshes });
    logPackTime(db, { pack: String(i), seconds: seconds(gb, meshes), exportSeconds: 2 * meshes + 50 });
  };
  log(1);
  log(2);
  assert.equal(packEstimates(db)('seconds', {}), undefined);
  log(3);
  const average = (seconds(2, 50) + seconds(3, 100) + seconds(4, 150)) / 3;
  assert.equal(packEstimates(db)('seconds', { bytes: 9e9, kinds: {} }), average, 'three packs say nothing about sizes');
  for (let i = 4; i < 40; i++) log(i);
  const estimate = packEstimates(db);
  near(estimate('seconds', { bytes: 10e9, kinds: { 'static-mesh': 500 } }), seconds(10, 500));
  near(estimate('exportSeconds', { bytes: 1e9, kinds: { 'static-mesh': 500 } }), 1050);
  assert.ok(estimate('seconds', { bytes: 10e9 }) > estimate('seconds', { bytes: 1e9 }), 'a downloaded pack goes by its size');
});

test('import.time-left: earlier times are read from the import log once', t => {
  const { db, file, add } = catalog(t);
  add('a', 1, { 'static-mesh': 40, texture: 60 });
  add('b', 1, { sound: 30 });
  add('c', 1, { sound: 8 });
  writeFileSync(`${file}.queue.log`, `2026-11-29 asset-browser: 06:00 staging Pack a (3 packs left)
2026-11-29 asset-browser: 06:00 staging Pack b (3 packs left)
2026-11-29 asset-browser: 06:01 exported 30 assets and 30 previews in 20s
2026-11-29 asset-browser: 06:02 imported Pack b in 0m10s (verification 0m01s)
2026-11-29 asset-browser: 06:02 staged Pack b in 1m30s
2026-11-29 asset-browser: 06:02 staging Pack c (2 packs left)
2026-11-29 asset-browser: 06:03 imported Pack c in 0m10s
2026-11-29 asset-browser: 06:03 staged Pack c in 0m14s
2026-11-29 asset-browser: 06:05 exported 100 assets and 90 previews in 200s (assets 190s)
2026-11-29 asset-browser: 06:06 imported Pack a in 1m00s
2026-11-29 asset-browser: 06:06 staged Pack a in 6m00s
`);
  db.exec('DROP TABLE pack_times');
  initQueue(db);
  initQueue(db);
  assert.deepEqual(db.prepare('SELECT pack, seconds, exportSeconds FROM pack_times').all().map(row => Object.values(row)),
    [['b', 80, 20], ['a', 300, 200]], 'the third was exported in an earlier run');
});

test('import.time-left: a step that counts goes by its own pace from where it began', () => {
  const pack = {};
  followPack(pack, 'assets', '100 of 500', 0);
  assert.equal(stepLeft(pack, 0), undefined);
  followPack(pack, 'assets', '200 of 500', 50_000);
  assert.equal(stepLeft(pack, 50_000), 150_000);
  assert.equal(stepLeft(pack, 60_000), 140_000, 'it counts down between updates');
  assert.equal(stepLeft(pack, 300_000), undefined);
  followPack(pack, 'converting media', '0 of 500 files', 300_000);
  assert.equal(stepLeft(pack, 330_000), undefined);
  followPack(pack, 'writing catalog', '500 assets', 340_000);
  assert.equal(stepLeft(pack, 340_000), undefined);
});

test('import.time-left: a pack learns what it still takes from its download and then from its assets', () => {
  const estimate = (time, { bytes }) => time === 'seconds' ? 600 : bytes / 1e7;
  const pack = { step: 'starting', started: 0, contents: {} };
  assert.equal(packLeft(pack, estimate, 100_000), 500_000);
  followPack(pack, 'downloaded', '2.00 GB', 200_000);
  assert.equal(packLeft(pack, estimate, 250_000), 150_000);
  followPack(pack, 'exporting assets', '0 of 100', 250_000);
  followPack(pack, 'exporting assets', '10 of 100', 280_000);
  assert.equal(packLeft(pack, estimate, 280_000), 270_000);
  followPack(pack, 'reading thumbnails', '0 of 100', 550_000);
  assert.equal(packLeft(pack, estimate, 550_000), 0);
  assert.equal(packLeft({ ...pack, assetsDone: false }, estimate, 550_000), 0, 'it takes longer than it should');
  assert.equal(packLeft({ step: 'starting', started: 0, contents: {} }, () => undefined, 0), undefined);
});

test('import.time-left: packs are spread over the editors, and one keeps only one editor busy', () => {
  assert.equal(packsLeft([400, 400, 400, 400], 2), 800);
  assert.equal(packsLeft([1000, 100, 100], 4), 1000);
  assert.equal(packsLeft([0], 2), null, 'the last one takes longer than it should');
  assert.equal(packsLeft([400, undefined], 2), null);
});
