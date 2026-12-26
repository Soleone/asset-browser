import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCatalog } from '../src/catalog.js';
import { runBackup, verifyBackup } from '../src/backup.js';

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'supplydrop-backup-'));
  const data = join(root, 'data');
  const backup = join(root, 'backup');
  const dbPath = join(data, 'catalog.sqlite');
  const db = openCatalog(dbPath);
  // Seed a row while DB stays open with WAL active.
  db.prepare(`INSERT INTO assets (pack, path, name, kind, source, previews, previewKey)
    VALUES ('pack-a', '/Game/Chair.Chair', 'Chair', 'static-mesh', '{}', '[]', '')`).run();

  const write = (rel, text) => {
    const file = join(data, rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
  };
  write('generated/MyPack/chair_1.glb', 'glb-bytes');
  write('generated.masters/m1/inputs', 'master-bytes');
  write('generated.drafts/d1/draft.json', '{"id":"d1"}');
  write('libraries/ref.json', '{"ref":1}');
  write('agent/notes.md', '# notes');
  write('catalog.sqlite.projects/proj.json', '{"name":"Game"}');
  // Rebuildable caches that must NOT be backed up.
  write('catalog.sqlite.previews/abc.webp', 'preview-bytes');
  write('cache/pack-a/huge.bin', 'cache-bytes');
  write('scratch/pack-a/temp.bin', 'scratch-bytes');

  const configPath = join(root, 'config.json');
  writeFileSync(configPath, JSON.stringify({ db: dbPath }));
  return { root, data, backup, dbPath, db, configPath };
}

test('backup tiers include only irreplaceable data and exclude caches', () => {
  const { root, backup, dbPath, db, configPath } = makeFixture();
  try {
    const essential = runBackup(db, dbPath, {}, { tier: 'essential', target: join(backup, 'essential'), configPath, reserveBytes: 0 });
    assert.equal(essential.verified, true);
    assert.ok(existsSync(join(backup, 'essential', 'catalog.sqlite')));
    assert.ok(existsSync(join(backup, 'essential', 'generated/MyPack/chair_1.glb')));
    assert.ok(existsSync(join(backup, 'essential', 'libraries/ref.json')));
    assert.ok(existsSync(join(backup, 'essential', 'agent/notes.md')));
    assert.ok(existsSync(join(backup, 'essential', 'catalog.sqlite.projects/proj.json')));
    assert.ok(existsSync(join(backup, 'essential', 'config.json')));
    assert.ok(!existsSync(join(backup, 'essential', 'generated.masters')));
    assert.ok(!existsSync(join(backup, 'essential', 'generated.drafts')));
    assert.ok(!existsSync(join(backup, 'essential', 'catalog.sqlite.previews')));
    assert.ok(!existsSync(join(backup, 'essential', 'cache')));
    assert.ok(!existsSync(join(backup, 'essential', 'scratch')));

    const withMasters = runBackup(db, dbPath, {}, { tier: 'with-masters', target: join(backup, 'masters'), configPath, reserveBytes: 0 });
    assert.ok(existsSync(join(backup, 'masters', 'generated.masters/m1/inputs')));
    assert.ok(!existsSync(join(backup, 'masters', 'generated.drafts')));
    assert.equal(withMasters.verified, true);

    const full = runBackup(db, dbPath, {}, { tier: 'full-generated', target: join(backup, 'full'), configPath, reserveBytes: 0 });
    assert.ok(existsSync(join(backup, 'full', 'generated.masters/m1/inputs')));
    assert.ok(existsSync(join(backup, 'full', 'generated.drafts/d1/draft.json')));
    assert.equal(verifyBackup(full.target).ok, true);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('backup dry-run writes nothing, incremental skips unchanged files, and verify catches tampering', () => {
  const { root, data, backup, dbPath, db, configPath } = makeFixture();
  try {
    const target = join(backup, 'inc');
    const dry = runBackup(db, dbPath, {}, { tier: 'with-masters', target, dryRun: true, configPath, reserveBytes: 0 });
    assert.equal(dry.dryRun, true);
    assert.ok(!existsSync(target));

    const first = runBackup(db, dbPath, {}, { tier: 'with-masters', target, configPath, reserveBytes: 0 });
    assert.ok(first.copiedFiles >= 6);
    assert.equal(first.skippedFiles, 0);

    const second = runBackup(db, dbPath, {}, { tier: 'with-masters', target, configPath, reserveBytes: 0 });
    assert.ok(second.skippedFiles >= 5);
    assert.equal(second.copiedFiles, 2); // catalog.sqlite + config.json

    assert.equal(verifyBackup(target).ok, true);

    // Tamper with a backed-up file and confirm verifyBackup catches it.
    rmSync(join(target, 'generated/MyPack/chair_1.glb'));
    const broken = verifyBackup(target);
    assert.equal(broken.ok, false);
    assert.ok(broken.mismatches.some(msg => msg.includes('generated')));

    // Refuse backing up inside the data directory itself.
    assert.throws(() => runBackup(db, dbPath, {}, { target: join(data, 'nested-backup'), configPath }), /outside/);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
