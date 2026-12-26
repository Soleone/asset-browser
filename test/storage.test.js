import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openCatalog, store } from '../src/catalog.js';
import { initQueue } from '../src/queue.js';
import { archiveGenerated, cleanPreviewOrphans, cleanStorage, compactStorage, findLeakedScratch, findPreviewOrphans, storageSummary } from '../src/storage.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function oldTime(msAgo) {
  const d = new Date(Date.now() - msAgo);
  return [d, d];
}

test('storage orphan GC respects referenced previews and grace window, and removes verified orphans', async t => {
  const root = mkdtempSync(join(tmpdir(), 'supplydrop-storage-gc-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'catalog.sqlite');
  const db = openCatalog(dbPath);
  t.after(() => db.close());
  const previewDir = `${dbPath}.previews`;
  mkdirSync(previewDir, { recursive: true });

  const liveThumb = store(previewDir, Buffer.from('live-thumb-data'), '.webp');
  const liveGlb = store(previewDir, Buffer.from('live-glb-data'), '.glb');
  const freshOrphan = store(previewDir, Buffer.from('fresh-orphan'), '.webp');
  const oldOrphan = store(previewDir, Buffer.from('old-orphan-bytes'), '.webp');
  utimesSync(join(previewDir, oldOrphan), ...oldTime(2 * 3600_000));

  db.prepare(`INSERT INTO assets (pack, path, name, kind, source, previews, previewKey, media)
    VALUES ('P', '/Game/A.A', 'A', 'static-mesh', '{}', ?, ?, ?)`).run(
    JSON.stringify([liveThumb]), liveThumb, JSON.stringify([{ role: 'model', file: liveGlb }]),
  );

  const found = await findPreviewOrphans(db, previewDir, { graceMs: 3600_000 });
  assert.equal(found.count, 1);
  assert.equal(found.skippedRecent, 1);
  assert.deepEqual(found.files, [oldOrphan]);

  const dry = await cleanPreviewOrphans(db, previewDir, { dryRun: true, graceMs: 3600_000 });
  assert.equal(dry.count, 1);
  assert.ok(existsSync(join(previewDir, oldOrphan)));

  const applied = await cleanPreviewOrphans(db, previewDir, { dryRun: false, graceMs: 3600_000 });
  assert.equal(applied.count, 1);
  assert.ok(!existsSync(join(previewDir, oldOrphan)));
  assert.ok(existsSync(join(previewDir, freshOrphan)), 'fresh file protected by grace window');
  assert.ok(existsSync(join(previewDir, liveThumb)), 'referenced thumbnail kept');
  assert.ok(existsSync(join(previewDir, liveGlb)), 'referenced media kept');
});

test('storage cleans leaked scratch workspaces without touching active staging packs or fetch-cache', async t => {
  const root = mkdtempSync(join(tmpdir(), 'supplydrop-storage-scratch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'catalog.sqlite');
  const db = openCatalog(dbPath);
  t.after(() => db.close());
  initQueue(db);

  const scratch = join(root, 'scratch');
  const mk = (rel, ageMs = 0) => {
    const dir = join(scratch, rel);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'payload.bin'), 'x'.repeat(1024));
    if (ageMs) utimesSync(dir, ...oldTime(ageMs));
    return dir;
  };

  const activePack = mk('pack-active');
  const unavailPack = mk('pack-unavail');
  const oldFetch = mk('fetch-old', 48 * 3600_000);
  const recentFetch = mk('fetch-recent');
  const oldInv = mk('inventory-old', 2 * 3600_000);
  const fetchCache = mk('fetch-cache');
  const ddc = mk('metahuman-preview/ddc');

  db.prepare(`INSERT INTO fab_queue (id, title, url, engine, estimatedBytes, state, workspace)
    VALUES ('active', 'Active', 'https://www.fab.com/listings/active', 'UE_5.9', 0, 'staging', ?)`).run(activePack);
  db.prepare(`INSERT INTO fab_queue (id, title, url, engine, estimatedBytes, state, workspace)
    VALUES ('unavail', 'Gone', 'https://www.fab.com/listings/unavail', 'UE_5.9', 0, 'unavailable', ?)`).run(unavailPack);

  const scanned = await findLeakedScratch(db, scratch);
  assert.equal(scanned.leakCount, 3);
  assert.equal(scanned.metahumanDdcBytes, 1024);

  const cleaned = await cleanStorage(db, dbPath, { scratch }, { target: 'scratch', dryRun: false });
  assert.equal(cleaned.count, 3);
  assert.ok(!existsSync(unavailPack));
  assert.ok(!existsSync(oldFetch));
  assert.ok(!existsSync(oldInv));
  assert.ok(existsSync(activePack), 'active staging pack preserved');
  assert.ok(existsSync(recentFetch), 'recent fetch workspace preserved');
  assert.ok(existsSync(fetchCache), 'fetch-cache preserved');
  assert.ok(existsSync(ddc), 'ddc only cleaned when target=ddc');
  assert.equal(db.prepare("SELECT workspace FROM fab_queue WHERE id = 'unavail'").get().workspace, null);
});

test('storage summary, unused HF cleanup, DB compact, and archive-before-free work end to end', async t => {
  const root = mkdtempSync(join(tmpdir(), 'supplydrop-storage-full-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const archive = join(root, 'archive');
  const dbPath = join(data, 'catalog.sqlite');
  const db = openCatalog(dbPath);
  t.after(() => db.close());

  const audioModels = join(data, 'audio-models');
  const meshModels = join(data, 'models');
  mkdirSync(join(audioModels, 'hf/hub/models--nvidia--audio-flamingo-next-captioner-hf'), { recursive: true });
  writeFileSync(join(audioModels, 'hf/hub/models--nvidia--audio-flamingo-next-captioner-hf/w.bin'), 'active');
  mkdirSync(join(audioModels, 'hf/hub/models--tencent--Hunyuan3D-2.1'), { recursive: true });
  writeFileSync(join(audioModels, 'hf/hub/models--tencent--Hunyuan3D-2.1/w.bin'), 'unused-hunyuan');

  // One saved draft (eligible for cold archiving) and one in-progress draft (never archived).
  mkdirSync(join(data, 'generated.drafts/d-saved'), { recursive: true });
  writeFileSync(join(data, 'generated.drafts/d-saved/draft.json'), JSON.stringify({ id: 'd-saved', saved: { pack: 'P', path: 'a.glb' } }));
  writeFileSync(join(data, 'generated.drafts/d-saved/mesh.glb'), 'saved-draft-glb');
  mkdirSync(join(data, 'generated.drafts/d-wip'), { recursive: true });
  writeFileSync(join(data, 'generated.drafts/d-wip/draft.json'), JSON.stringify({ id: 'd-wip' }));

  const summary = await storageSummary(db, dbPath, { audioModels, meshModels });
  assert.equal(summary.tiers.library.drafts.savedCount, 1);
  assert.equal(summary.tiers.library.drafts.inProgressCount, 1);
  assert.equal(summary.tiers.models.audioModels.unusedHfCount, 1);
  assert.ok(summary.safeReclaimableBytes > 0);

  // Clean unused HF repo -> active Audio Flamingo untouched, Hunyuan removed.
  const hf = await cleanStorage(db, dbPath, { audioModels, meshModels }, { target: 'unused-hf', dryRun: false });
  assert.equal(hf.count, 1);
  assert.ok(!existsSync(join(audioModels, 'hf/hub/models--tencent--Hunyuan3D-2.1')));
  assert.ok(existsSync(join(audioModels, 'hf/hub/models--nvidia--audio-flamingo-next-captioner-hf/w.bin')));

  // Archive saved drafts -> verified copy written to archive before live copy freed; wip draft untouched.
  const archived = await archiveGenerated(dbPath, {}, { target: 'saved-drafts', archiveDir: archive, dryRun: false });
  assert.equal(archived.count, 1);
  assert.ok(existsSync(join(archive, 'drafts/d-saved/mesh.glb')));
  assert.ok(!existsSync(join(data, 'generated.drafts/d-saved')));
  assert.ok(existsSync(join(data, 'generated.drafts/d-wip/draft.json')));

  // DB compact dry-run + apply.
  const dbCompact = await compactStorage(db, dbPath, {}, { target: 'db', dryRun: false });
  assert.equal(dbCompact.dryRun, false);
});

test('CLI backup and storage commands run cleanly end to end', async t => {
  const root = mkdtempSync(join(tmpdir(), 'supplydrop-cli-storage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const backupDir = join(root, 'backup');
  const dbPath = join(data, 'catalog.sqlite');
  const db = openCatalog(dbPath);
  db.prepare(`INSERT INTO assets (pack, path, name, kind, source, previews, previewKey)
    VALUES ('P', '/Game/X.X', 'X', 'static-mesh', '{}', '[]', '')`).run();
  db.close();

  const env = { ...process.env, XDG_CONFIG_HOME: join(root, 'cfg') };
  const runCli = async (...args) => JSON.parse((await exec(process.execPath, [cli, ...args], { env })).stdout);

  const summary = await runCli('storage', '--db', dbPath);
  assert.ok(summary.tiers.library.catalog.bytes > 0);

  const dryClean = await runCli('storage', 'clean', 'orphans', '--db', dbPath);
  assert.equal(dryClean.dryRun, true);

  const backed = await runCli('backup', backupDir, '--tier', 'essential', '--db', dbPath);
  assert.equal(backed.verified, true);

  const verified = await runCli('backup', backupDir, '--verify', '--db', dbPath);
  assert.equal(verified.ok, true);

  // models link + doctor run locally against meshModels without requiring a running server.
  const localModels = join(root, 'local-models');
  const sharedModels = join(root, 'shared-models');
  mkdirSync(join(localModels, 'image'), { recursive: true });
  mkdirSync(join(sharedModels, 'image', 'hf'), { recursive: true });
  writeFileSync(join(sharedModels, 'image', 'hf', 'w.bin'), 'w');
  const linkedEnv = { ...env, SUPPLYDROP_MESH_MODELS: localModels };
  const runLocalCli = async (...args) => JSON.parse((await exec(process.execPath, [cli, ...args], { env: linkedEnv })).stdout);
  const linked = await runLocalCli('models', 'link', sharedModels);
  assert.equal(linked.linked.length, 1);
  const doc = await runLocalCli('models', 'doctor');
  assert.equal(doc.ok, true);
});
