import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { generationQueue } from '../src/generation-queue.js';
import { countProgress, packsLeft, stepLeft } from '../src/import-time.js';
import { stepTimes } from '../src/step-times.js';

const picture = number => ({ id: `image ${number}`, name: `Draw picture ${number}`, time: 'image flux3', model: 'flux3' });
const ids = steps => steps.map(({ id }) => id);

test('generate.estimate: a step usually takes the middle of its latest 20 times, and the last 1000 are kept', () => {
  const db = new DatabaseSync(':memory:');
  const times = stepTimes(db);
  assert.equal(times.usual('image flux3'), undefined);
  for (let i = 0; i < 1005; i++) times.log('image flux3', 500);
  for (let i = 0; i < 18; i++) times.log('image flux3', 45);
  times.log('image flux3', 9000);
  times.log('mesh trellis2 standard', 70);
  assert.equal(times.usual('image flux3'), 45);
  assert.equal(times.usual('mesh trellis2 standard'), 70);
  assert.equal(db.prepare("SELECT count(*) AS n FROM step_times WHERE step = 'image flux3'").get().n, 1000);
});

test('generate.estimate: loading is a step of its own, only while the model is not loaded', async t => {
  const db = new DatabaseSync(':memory:');
  const times = stepTimes(db);
  times.log('load flux3', 120);
  times.log('image flux3', 45);
  const queue = generationQueue(db);
  const unload = async () => queue.tell('flux3', 'off', unload);
  t.after(unload);
  const steps = [picture(1), picture(2)];
  const job = { id: 'rat' };
  const next = { id: 'badger' };
  for (const planned of [job, next]) queue.plan(planned, steps);
  const drawn = queue.add(job, () => {
    assert.deepEqual(job.steps.map(({ id, usual }) => [id, usual]), [['load flux3', 120], ['image 1', 45], ['image 2', 45]]);
    assert.deepEqual(ids(queue.list().order[0].steps), ['image 1', 'image 2'], 'the next one finds it loaded');
    queue.reach(job, 'image 1');
    assert.ok(job.steps[0].startedAt && !job.steps[1].startedAt);
    queue.tell('flux3', 'loading', unload);
    queue.tell('flux3', 'ready', unload);
    assert.ok(job.steps[0].endedAt && job.steps[1].startedAt);
    queue.reach(job, 'image 1');
    queue.reach(job, 'image 2');
  }, { needs: 'flux3' });
  const failed = queue.add(next, () => { queue.reach(next, 'image 1'); throw new Error('Stopped'); }, { needs: 'flux3' });
  await drawn;
  await assert.rejects(failed, /Stopped/);
  assert.ok(job.steps.every(({ endedAt }) => endedAt));
  assert.equal(next.steps[0].id, 'image 1');
  assert.equal(db.prepare("SELECT count(*) AS n FROM step_times WHERE step = 'image flux3'").get().n, 3, 'the stopped picture is not kept');
});

test('generate.estimate: a waiting job says what its next turn takes and what comes later', () => {
  const db = new DatabaseSync(':memory:');
  const queue = generationQueue(db);
  const job = { id: 'rat' };
  const cutout = { id: 'cutout', turn: 'cutout', time: 'cutout' };
  const mesh = { id: 'mesh', turn: 'mesh', time: 'mesh trellis2 standard', model: 'trellis2' };
  queue.plan(job, [{ ...picture(1), turn: 'image' }, cutout, mesh]);
  queue.add(job, () => {}, { needs: 'flux3' });
  const [{ steps, later }] = queue.list().order;
  assert.deepEqual([ids(steps), ids(later)], [['load flux3', 'image 1'], ['cutout', 'load trellis2', 'mesh']]);
  queue.next(job, [cutout]);
  queue.next(job, [cutout]);
  assert.deepEqual(ids(job.steps), ['cutout', 'load trellis2', 'mesh']);
  queue.reach(job, 'cutout');
  queue.next(job, [cutout]);
  assert.deepEqual(ids(job.steps), ['cutout', 'cutout', 'load trellis2', 'mesh'], 'a step can be done again');
});

test('generate.estimate: loading in the middle of a step is not part of its usual time', async t => {
  const db = new DatabaseSync(':memory:');
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const queue = generationQueue(db);
  const unload = async () => queue.tell('flux2', 'off', unload);
  t.after(unload);
  const job = { id: 'crate' };
  queue.plan(job, [{ id: 'finish', name: 'Make the game mesh', time: 'finish prop underside' }]);
  await queue.add(job, () => {
    queue.reach(job, 'finish');
    t.mock.timers.tick(10_000);
    queue.tell('flux2', 'loading', unload);
    t.mock.timers.tick(60_000);
    queue.tell('flux2', 'ready', unload);
    t.mock.timers.tick(5000);
  }, { needs: 'flux2' });
  assert.equal(stepTimes(db).usual('finish prop underside'), 15);
});

test('import.time-left: packs take their average, known after three, spread over the editors', () => {
  const times = stepTimes(new DatabaseSync(':memory:'));
  times.log('fab pack', 100);
  times.log('fab pack', 100);
  assert.equal(times.average('fab pack'), undefined);
  times.log('fab pack', 1000);
  assert.equal(times.average('fab pack'), 400);
  const now = 10_000;
  assert.equal(packsLeft({ waiting: 6, started: [now - 100, now - 900], editors: 2, usual: 400 }, now), 1350);
  assert.equal(packsLeft({ waiting: 1, started: [], editors: 4, usual: 400 }, now), 400, 'one pack keeps only one editor busy');
  assert.equal(packsLeft({ waiting: 0, started: [now - 900], editors: 2, usual: 400 }, now), null, 'the last one takes longer than usual');
  assert.equal(packsLeft({ waiting: 6, started: [], editors: 2, usual: undefined }, now), null);
});

test('import.time-left: a step that counts goes by its own pace from where it began', () => {
  const pack = {};
  const update = (step, detail, now) => { countProgress(pack, step, detail, now); pack.step = step; };
  update('assets', '100 of 500', 0);
  assert.equal(stepLeft(pack, 0), undefined);
  update('assets', '200 of 500', 50_000);
  assert.equal(stepLeft(pack, 50_000), 150_000);
  assert.equal(stepLeft(pack, 60_000), 140_000, 'it counts down between updates');
  assert.equal(stepLeft(pack, 300_000), undefined);
  update('converting media', '0 of 500 files', 300_000);
  assert.equal(stepLeft(pack, 330_000), undefined);
  update('writing catalog', '500 assets', 340_000);
  assert.equal(stepLeft(pack, 340_000), undefined);
});
