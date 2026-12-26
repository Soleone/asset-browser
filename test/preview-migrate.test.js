import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { ingest, openCatalog, store } from '../src/catalog.js';
import { migratePngPreviews } from '../src/preview-migrate.js';
import { pending, record, stateOf } from '../src/steps.js';

async function realPng(width = 256, height = 256, seed = 0) {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      raw[i] = (x + seed * 17) & 255;
      raw[i + 1] = (y + seed * 31) & 255;
      raw[i + 2] = ((x ^ y) + seed * 53) & 255;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

test('ingest stores real PNG thumbnails as WebP', async t => {
  const root = mkdtempSync(join(tmpdir(), 'supplydrop-webp-ingest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = openCatalog(join(root, 'catalog.sqlite'));
  t.after(() => db.close());
  const previewDir = join(root, 'catalog.sqlite.previews');
  const pngFile = join(root, 'thumb.png');
  const pngBytes = await realPng(256, 256, 1);
  writeFileSync(pngFile, pngBytes);
  const manifest = join(root, 'manifest.json');
  writeFileSync(manifest, JSON.stringify({
    pack: 'PackA',
    assets: [{ path: '/Game/SM_Rock.SM_Rock', name: 'SM_Rock', kind: 'static-mesh', previews: ['thumb.png'] }],
  }));

  await ingest(db, manifest, previewDir);
  const row = db.prepare('SELECT previews, previewKey FROM assets WHERE name = ?').get('SM_Rock');
  const files = JSON.parse(row.previews);
  assert.equal(files.length, 1);
  assert.ok(files[0].endsWith('.webp'), `expected .webp preview, got ${files[0]}`);
  assert.equal(row.previewKey, files[0]);
  assert.ok(existsSync(join(previewDir, files[0])));
});

test('migratePngPreviews converts legacy PNG thumbnails to WebP without invalidating vision labels', async t => {
  const root = mkdtempSync(join(tmpdir(), 'supplydrop-webp-migrate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = openCatalog(join(root, 'catalog.sqlite'));
  t.after(() => db.close());
  const previewDir = join(root, 'catalog.sqlite.previews');
  mkdirSync(previewDir, { recursive: true });

  const png1 = store(previewDir, await realPng(256, 256, 2), '.png');
  const png2 = store(previewDir, await realPng(256, 256, 3), '.png');

  db.prepare(`INSERT INTO assets (pack, path, name, kind, source, previews, previewKey, caption, tags, analyzer)
    VALUES ('PackA', '/Game/SM_A.SM_A', 'SM_A', 'static-mesh', '{}', ?, ?, 'A rock.', '["rock"]', 'codex:v1')`)
    .run(JSON.stringify([png1]), png1);
  db.prepare(`INSERT INTO assets (pack, path, name, kind, source, previews, previewKey, caption, tags, analyzer)
    VALUES ('PackA', '/Game/SM_B.SM_B', 'SM_B', 'static-mesh', '{}', ?, ?, 'A crate.', '["crate"]', 'codex:v1')`)
    .run(JSON.stringify([png1, png2]), `${png1}:${png2}`);

  const assets = db.prepare('SELECT id, previewKey FROM assets ORDER BY id').all();
  for (const a of assets) record(db, 'label', { id: a.id, input: a.previewKey }, 'codex:v1');

  const countPending = () => db.prepare(`SELECT count(*) AS n FROM assets a WHERE ${pending('label')}`).get().n;
  assert.equal(countPending(), 0);

  // Dry run reports savings and touches nothing.
  const dry = await migratePngPreviews(db, previewDir, { dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.filesConverted, 2);
  assert.equal(dry.assetsUpdated, 2);
  assert.ok(dry.savedBytes > 0);
  assert.ok(existsSync(join(previewDir, png1)));
  assert.equal(readdirSync(previewDir).filter(f => f.endsWith('.webp')).length, 0);

  // Real migration converts PNGs, updates previews + previewKey + asset_steps.input, and removes old PNGs.
  const applied = await migratePngPreviews(db, previewDir, { dryRun: false, batchSize: 1 });
  assert.equal(applied.filesConverted, 2);
  assert.equal(applied.assetsUpdated, 2);
  assert.equal(applied.deletedOldFiles, 2);
  assert.ok(applied.savedBytes > 0);
  assert.ok(!existsSync(join(previewDir, png1)));
  assert.ok(!existsSync(join(previewDir, png2)));

  // Vision labels must STILL be done (zero newly-pending assets!).
  assert.equal(countPending(), 0);
  for (const row of db.prepare(`SELECT previews, previewKey, ${stateOf('label')} AS labelState FROM assets a`).all()) {
    assert.equal(row.labelState, 'done');
    for (const file of JSON.parse(row.previews)) {
      assert.ok(file.endsWith('.webp'));
      assert.ok(existsSync(join(previewDir, file)));
    }
  }

  // Re-running is a no-op.
  const again = await migratePngPreviews(db, previewDir, { dryRun: false });
  assert.equal(again.assetsChecked, 0);
  assert.equal(again.filesConverted, 0);
});
