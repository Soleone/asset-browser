import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { approvedDirection, directorPrompt, suggestDirection } from '../src/direction.js';
import { draftStore } from '../src/drafts.js';
import { motionStore } from '../src/motion.js';

const sample = (medium, raw, effective = `${raw}\nWaxed canvas.`) => ({
  medium,
  raw,
  effective,
  resolver: 'medium-note-1',
  overridden: false,
  layers: [{ layer: 'Project', id: 'fort', revision: 1 }],
});

test('approvedDirection validates medium, raw match, layers and motion one-sentence rule', () => {
  const ok = approvedDirection('Character', 'A sentry', sample('Character', 'A sentry'));
  assert.equal(ok.effective, 'A sentry\nWaxed canvas.');
  assert.throws(() => approvedDirection('Character', 'Other', sample('Character', 'A sentry')), /different request/);
  assert.throws(() => approvedDirection('Sound', 'A sentry', sample('Character', 'A sentry')), /Expected approved sound direction/);
  assert.throws(
    () => approvedDirection('Motion', 'Walk forward', sample('Motion', 'Walk forward', 'Walk forward. Turn left.')),
    /single sentence/,
  );
  const motionOk = approvedDirection('Motion', 'Walk forward', sample('Motion', 'Walk forward', 'Walk forward, balancing against wind'));
  assert.equal(motionOk.effective, 'Walk forward, balancing against wind');
});

test('draftStore preserves raw prompt, sends directed wording to draw, and ignores direction for supplied references', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'direction-drafts-'));
  try {
    const store = draftStore(dir);
    const direction = sample('Character', 'A sentry', 'A sentry\nWaxed canvas.\nWeathered face.');
    const created = store.create({ kind: 'character', prompt: 'A sentry', style: 'Grounded', direction });
    assert.equal(created.prompt, 'A sentry');
    assert.deepEqual(created.direction, direction);

    let drawnPrompt;
    await store.run(created.id, 'image', false, {
      onStep() {},
      async draw({ prompt }, onPicture) {
        drawnPrompt = prompt;
        onPicture({ bytes: Buffer.from('png'), seed: 83 });
      },
    });
    assert.equal(drawnPrompt, direction.effective);
    const after = store.get(created.id);
    assert.equal(after.takes.image[0].prompt, direction.effective);
    assert.equal(after.prompt, 'A sentry');

    const withRef = store.create({ kind: 'prop', prompt: 'A knife', style: 'Grounded', direction: sample('Prop', 'A knife') }, { supplied: Buffer.from('png') });
    assert.equal(withRef.direction, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('motionStore validates and stores frozen direction on motion records', () => {
  const dir = mkdtempSync(join(tmpdir(), 'direction-motions-'));
  try {
    const store = motionStore(dir);
    const direction = sample('Motion', 'Beckon twice', 'Beckon twice, steady economical gestures');
    const created = store.create({ prompt: 'Beckon twice', duration: 3, direction });
    assert.equal(created.prompt, 'Beckon twice');
    assert.deepEqual(created.direction, direction);
    assert.throws(
      () => store.create({ prompt: 'Beckon twice', duration: 3, direction: sample('Motion', 'Beckon twice', 'Beckon twice. Pause.') }),
      /single sentence/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('suggestDirection verifies confirmed prompt, passes only locked-down CLI args, and validates proposals and holds', async () => {
  const snapshot = {
    medium: 'Sound',
    raw: 'Draw sidearm.',
    resolver: 'medium-note-1',
    effective: 'Draw sidearm.\nStone walls.\nMuted handling.',
    layers: [
      { layer: 'Project', id: 'fort', revision: 1, name: 'Breakwater', text: 'Stone walls.' },
      { layer: 'Persona', id: 'vet', revision: 1, name: 'The Veteran', text: 'Muted handling.' },
    ],
  };
  const confirmedPrompt = directorPrompt(snapshot);
  assert.doesNotMatch(confirmedPrompt, /Breakwater|The Veteran/);

  let seen;
  const proposed = await suggestDirection({ agent: 'pi', snapshot, confirmedPrompt }, async (agent, args, prompt) => {
    seen = { agent, args, prompt };
    return JSON.stringify({ use: ['Project', 'Persona'], cue: 'Muted slide in a stone guardhouse.' });
  });
  assert.equal(seen.agent, 'pi');
  assert.ok(seen.args.includes('--no-tools'));
  assert.equal(seen.prompt, confirmedPrompt);
  assert.deepEqual(proposed, {
    effective: 'Draw sidearm.\nMuted slide in a stone guardhouse.',
    use: ['Project', 'Persona'],
  });

  const held = await suggestDirection({ agent: 'claude', snapshot, confirmedPrompt }, async () =>
    JSON.stringify({ hold: 'Right arm is in a sling.' }),
  );
  assert.deepEqual(held, { hold: 'Right arm is in a sling.' });

  await assert.rejects(
    () => suggestDirection({ agent: 'pi', snapshot, confirmedPrompt: 'tampered' }, async () => '{}'),
    /Review the current direction/,
  );
  await assert.rejects(
    () =>
      suggestDirection({ agent: 'pi', snapshot, confirmedPrompt }, async () =>
        JSON.stringify({ use: ['Project'], cue: 'ok', action: 'point' }),
      ),
    /Unexpected reply/,
  );
});
