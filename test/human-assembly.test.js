import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openCatalog } from '../src/catalog.js';
import { draftStore } from '../src/drafts.js';
import { planFetch } from '../src/fetch.js';
import { ensureMetahumanBase, metahumanBase, validateMetahumanOptions } from '../src/ue-metahuman.js';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'human-assembly-'));
  return { dir, store: draftStore(dir), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('character drafts accept freeform and metahuman-garment assemblies', () => {
  const { store, cleanup } = setup();
  try {
    const draft = store.create({ kind: 'character', prompt: 'A courier', assembly: 'metahuman-garment' });
    assert.equal(draft.settings.assembly, 'metahuman-garment');

    const updated = store.update(draft.id, { assembly: 'freeform' });
    assert.equal(updated.settings.assembly, 'freeform');

    assert.throws(() => store.update(draft.id, { assembly: 'metahuman-splice' }), /Choose a character assembly/);
    assert.throws(() => store.update(draft.id, { assembly: 'metahuman-base' }), /Choose a character assembly/);
    assert.throws(() => store.update(draft.id, { assembly: 'invalid' }), /Choose a character assembly/);
    assert.throws(() => store.create({ kind: 'prop', prompt: 'A crate', assembly: 'metahuman-garment' }), /Choose a character assembly/);
  } finally {
    cleanup();
  }
});

test('finish step passes --assembly and keeps separate takes per assembly mode', async () => {
  const { store, cleanup } = setup();
  try {
    const draft = store.create({ kind: 'character', prompt: 'A courier', assembly: 'metahuman-garment' }, { supplied: Buffer.from('png') });
    const calls = [];
    const tools = {
      onStep: () => {},
      draw: async () => [],
      estimateSize: async () => ({ size: 1.8 }),
      drawBack: async () => ({ warning: 'No back in tests' }),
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
    assert.equal(finishCalls[0][finishCalls[0].indexOf('--assembly') + 1], 'metahuman-garment');
    assert.equal(store.picked(store.get(draft.id), 'finish').assembly, 'metahuman-garment');

    // Switching to freeform must run finish again rather than reusing the garment take
    store.update(draft.id, { assembly: 'freeform' });
    await store.run(draft.id, 'finish', false, tools);
    const afterFreeform = calls.filter((c) => c[0] === 'finish');
    assert.equal(afterFreeform.length, 2);
    assert.ok(!afterFreeform[1].includes('--assembly'));
    assert.equal(store.picked(store.get(draft.id), 'finish').assembly, 'freeform');

    // Switching back to metahuman-garment reuses the cached garment take without another finish run
    store.update(draft.id, { assembly: 'metahuman-garment' });
    await store.run(draft.id, 'finish', false, tools);
    assert.equal(calls.filter((c) => c[0] === 'finish').length, 2);
    assert.equal(store.picked(store.get(draft.id), 'finish').assembly, 'metahuman-garment');
  } finally {
    cleanup();
  }
});

test('metahuman preview validates preset/hair/color/motion and stores rendered view paths on finish take', async () => {
  const { store, cleanup } = setup();
  try {
    assert.deepEqual(validateMetahumanOptions({ preset: 'Celeste', hair: 'WI_Hair_L_Straight', hairColor: 'blonde', motion: true }), {
      preset: 'Celeste',
      hair: 'WI_Hair_L_Straight',
      hairColor: 'blonde',
      motion: true,
    });
    assert.throws(() => validateMetahumanOptions({ preset: 'NotAPreset' }), /Choose a MetaHuman preset/);
    assert.throws(() => validateMetahumanOptions({ preset: 'Celeste', hair: 'WI_Hair_Fake' }), /Unknown MetaHuman hairstyle/);
    assert.throws(() => validateMetahumanOptions({ preset: 'Celeste', hairColor: 'neon' }), /Choose a hair color/);

    const draft = store.create({ kind: 'character', prompt: 'A courier', assembly: 'metahuman-garment' }, { supplied: Buffer.from('png') });
    const tools = {
      onStep: () => {},
      draw: async () => [],
      estimateSize: async () => ({ size: 1.8 }),
      drawBack: async () => ({ warning: 'No back in tests' }),
      run: async (argv) => {
        if (argv[0] === 'finish') {
          const outDir = argv[2];
          return [{
            glb: join(outDir, 'assembled.glb'),
            fbx: join(outDir, 'rigged.fbx'),
            hands: join(outDir, 'hands.fbx'),
            textures: { base_color: join(outDir, 'textures', 'base_color.png') },
            preview: join(outDir, 'preview.png'),
            delivery: { sizeCm: [100, 40, 180], glow: null, warnings: [] },
            palette: ['#d4a84f'],
          }];
        }
        return [{}];
      },
    };
    await store.run(draft.id, undefined, true, tools);
    const finish = store.picked(store.get(draft.id), 'finish');
    assert.ok(finish.files.hands.endsWith('hands.fbx'));
    assert.ok(finish.textures.base_color.endsWith('textures/base_color.png'));

    const mhDir = join(store.folder(draft.id), 'finish', finish.id, 'metahuman');
    store.saveMetahuman(draft.id, finish.id, {
      preset: 'Celeste',
      hair: 'WI_Hair_L_Straight',
      hairColor: 'blonde',
      motion: true,
      seconds: 42.5,
      views: { full_front: join(mhDir, 'full_front.png'), motion_0: join(mhDir, 'motion_0.png') },
    });
    assert.equal(store.metahumanFile(draft.id, finish.id, 'full_front'), join(mhDir, 'full_front.png'));
    assert.equal(store.metahumanFile(draft.id, finish.id, 'motion_0'), join(mhDir, 'motion_0.png'));
    assert.equal(store.picked(store.get(draft.id), 'finish').metahuman.motion, true);
  } finally {
    cleanup();
  }
});

test('planFetch supports metahuman-garment without characterSkeleton and carries hands, textures and recipe', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-fetch-'));
  try {
    const db = openCatalog(join(dir, 'catalog.sqlite'));
    const packDir = join(dir, 'packs', 'Wardrobe');
    const texDir = join(packDir, 'courier_1-textures');
    mkdirSync(texDir, { recursive: true });
    const glb = join(packDir, 'courier_1.glb');
    const fbx = join(packDir, 'courier_1.fbx');
    const hands = join(packDir, 'courier_1-hands.fbx');
    const baseColor = join(texDir, 'base_color.png');
    writeFileSync(glb, 'glb');
    writeFileSync(fbx, 'fbx');
    writeFileSync(hands, 'hands');
    writeFileSync(baseColor, 'png');
    const source = JSON.stringify({
      file: glb,
      generated: {
        kind: 'character',
        delivery: { assembly: 'metahuman-garment', triangles: 30000 },
        metahuman: { preset: 'Celeste', hair: 'WI_Hair_L_Straight', hairColor: 'blonde' },
      },
    });
    db.prepare("INSERT INTO assets(pack, path, name, kind, source, previews, previewKey) VALUES (?, ?, ?, ?, ?, '[]', '')").run(
      packDir, 'courier_1.glb', 'courier_1', 'skeletal-mesh', source,
    );
    const projectDir = join(dir, 'Game');
    mkdirSync(join(projectDir, 'Content'), { recursive: true });
    const project = join(projectDir, 'Game.uproject');
    writeFileSync(project, JSON.stringify({ FileVersion: 3, EngineAssociation: '5.9' }));

    const plan = planFetch(db, [{ pack: packDir, path: 'courier_1.glb' }], project);
    assert.deepEqual(plan.blockers, []);
    assert.equal(plan.generated.length, 1);
    assert.equal(plan.generated[0].assembly, 'metahuman-garment');
    assert.equal(plan.generated[0].handsFbx, hands);
    assert.equal(plan.generated[0].textures.base_color, baseColor);
    assert.deepEqual(plan.generated[0].metahuman, { preset: 'Celeste', hair: 'WI_Hair_L_Straight', hairColor: 'blonde' });
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generate.human-assembly: the body comes from Unreal once, and a failed try leaves none behind', async t => {
  const { dir: scratch, cleanup } = setup();
  const before = process.env.SUPPLYDROP_UNREAL_EXE;
  process.env.SUPPLYDROP_UNREAL_EXE = join(scratch, 'UnrealEditor.exe');
  t.after(() => {
    if (before === undefined) delete process.env.SUPPLYDROP_UNREAL_EXE; else process.env.SUPPLYDROP_UNREAL_EXE = before;
    cleanup();
  });
  let started = 0;
  const get = () => ensureMetahumanBase({ scratch, onStart: () => started++ });
  await assert.rejects(get(), /Could not get the MetaHuman body from Unreal: MetaHumans need Unreal Engine 5\.9/);
  assert.ok(!existsSync(metahumanBase(scratch)));
  mkdirSync(metahumanBase(scratch));
  await get();
  assert.equal(started, 1);
});
