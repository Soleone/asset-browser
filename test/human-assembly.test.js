import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { draftStore } from '../src/drafts.js';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'human-assembly-'));
  return { dir, store: draftStore(dir), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('character drafts accept freeform, metahuman-garment, metahuman-splice, and metahuman-base assemblies', () => {
  const { store, cleanup } = setup();
  try {
    const draft = store.create({ kind: 'character', prompt: 'A courier', assembly: 'metahuman-garment' });
    assert.equal(draft.settings.assembly, 'metahuman-garment');

    const updated = store.update(draft.id, { assembly: 'metahuman-base' });
    assert.equal(updated.settings.assembly, 'metahuman-base');

    assert.throws(() => store.update(draft.id, { assembly: 'invalid' }), /Choose a character assembly/);
    assert.throws(() => store.create({ kind: 'prop', prompt: 'A crate', assembly: 'metahuman-garment' }), /Choose a character assembly/);
  } finally {
    cleanup();
  }
});

test('finish step passes --assembly and keeps separate takes per assembly mode', async () => {
  const { dir, store, cleanup } = setup();
  try {
    const draft = store.create({ kind: 'character', prompt: 'A courier', assembly: 'metahuman-splice' }, Buffer.from('png'));
    const calls = [];
    const tools = {
      onStep: () => {},
      draw: async () => [],
      estimateSize: async () => 1,
      run: async (argv) => {
        calls.push(argv);
        if (argv[0] === 'finish') {
          const outDir = argv[2];
          return [{
            glb: join(outDir, 'assembled.glb'),
            fbx: join(outDir, 'rigged.fbx'),
            preview: join(outDir, 'preview.png'),
            delivery: { sizeCm: [100, 40, 180], glow: null, warnings: [] },
            palette: ['#d4a84f'],
          }];
        }
        return [{}];
      },
    };

    await store.run(draft.id, undefined, true, tools);
    const finishCalls = calls.filter((c) => c[0] === 'finish');
    assert.equal(finishCalls.length, 1);
    assert.ok(finishCalls[0].includes('--assembly'));
    assert.equal(finishCalls[0][finishCalls[0].indexOf('--assembly') + 1], 'metahuman-splice');
    assert.equal(store.picked(store.get(draft.id), 'finish').assembly, 'metahuman-splice');

    // Switching to metahuman-base must run finish again rather than reusing the splice take
    store.update(draft.id, { assembly: 'metahuman-base' });
    await store.run(draft.id, 'finish', false, tools);
    const afterBase = calls.filter((c) => c[0] === 'finish');
    assert.equal(afterBase.length, 2);
    assert.equal(afterBase[1][afterBase[1].indexOf('--assembly') + 1], 'metahuman-base');
    assert.equal(store.picked(store.get(draft.id), 'finish').assembly, 'metahuman-base');

    // Switching back to metahuman-splice reuses the cached splice take without another finish run
    store.update(draft.id, { assembly: 'metahuman-splice' });
    await store.run(draft.id, 'finish', false, tools);
    assert.equal(calls.filter((c) => c[0] === 'finish').length, 2);
    assert.equal(store.picked(store.get(draft.id), 'finish').assembly, 'metahuman-splice');
  } finally {
    cleanup();
  }
});
