import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { defaultDb, openCatalog } from '../src/catalog.js';
import { packsFolder } from '../src/fetch.js';
import { reviewUpdate } from '../src/mesh-update.js';
import { preferPath } from '../src/paths.js';
import { packRevision, retainedPack, touchRetainedPack } from '../src/retained-packs.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('preferPath chooses new path unless only legacy exists', () => {
  const dir = mkdtempSync(join(tmpdir(), 'supplydrop-paths-'));
  try {
    const next = join(dir, 'supplydrop', 'config.json');
    const legacy = join(dir, 'asset-browser', 'config.json');

    // Neither exists -> new path
    assert.equal(preferPath(next, legacy), next);

    // Only legacy exists -> legacy path
    mkdirSync(join(dir, 'asset-browser'), { recursive: true });
    writeFileSync(legacy, '{}');
    assert.equal(preferPath(next, legacy), legacy);

    // Both exist -> new path
    mkdirSync(join(dir, 'supplydrop'), { recursive: true });
    writeFileSync(next, '{}');
    assert.equal(preferPath(next, legacy), next);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fallback 1: config command reads legacy ~/.config/asset-browser/config.json when new is absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'supplydrop-fallback-config-'));
  try {
    const legacy = join(dir, 'asset-browser', 'config.json');
    mkdirSync(join(dir, 'asset-browser'), { recursive: true });
    writeFileSync(legacy, JSON.stringify({ port: 4999 }));
    const out = JSON.parse(execFileSync(process.execPath, [cli, 'config'], {
      env: { ...process.env, XDG_CONFIG_HOME: dir },
      encoding: 'utf8',
    }));
    assert.equal(out.file, legacy);
    assert.equal(out.settings.port, 4999);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fallback 2: defaultDb uses legacy ~/.local/share/asset-browser/catalog.sqlite when new is absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'supplydrop-fallback-data-'));
  const prevDb = process.env.SUPPLYDROP_DB;
  const prevXdg = process.env.XDG_DATA_HOME;
  try {
    delete process.env.SUPPLYDROP_DB;
    process.env.XDG_DATA_HOME = dir;
    const legacy = join(dir, 'asset-browser', 'catalog.sqlite');
    mkdirSync(join(dir, 'asset-browser'), { recursive: true });
    writeFileSync(legacy, '');
    assert.equal(defaultDb(), legacy);
  } finally {
    if (prevDb === undefined) delete process.env.SUPPLYDROP_DB;
    else process.env.SUPPLYDROP_DB = prevDb;
    if (prevXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevXdg;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fallback 3: project settings read legacy asset-browser.json when supplydrop.json is absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'supplydrop-fallback-project-'));
  try {
    const project = join(dir, 'Game.uproject');
    writeFileSync(project, '{}');
    writeFileSync(join(dir, 'asset-browser.json'), JSON.stringify({ packsFolder: '/Game/LegacyPacks' }));
    assert.equal(packsFolder(project), '/Game/LegacyPacks');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fallback 4: retained pack reads and touches legacy asset-browser-retained.json when new is absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'supplydrop-fallback-retained-'));
  const db = openCatalog(join(dir, 'catalog.sqlite'));
  try {
    const pack = '11111111-2222-3333-4444-555555555555';
    const scratch = join(dir, 'scratch');
    const kept = join(scratch, 'fetch-cache', pack);
    mkdirSync(join(kept, 'Content'), { recursive: true });
    writeFileSync(join(kept, 'asset-browser-retained.json'), JSON.stringify({
      catalog: db.location(),
      pack,
      revision: packRevision(db, pack),
    }));
    const found = retainedPack(db, scratch, pack);
    assert.equal(found, kept);
    touchRetainedPack(found);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fallback 5: mesh update review reads legacy Saved/AssetBrowser/Imports pending marker when new is absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'supplydrop-fallback-imports-'));
  try {
    const project = join(dir, 'Game.uproject');
    writeFileSync(project, '{}');
    const to = '/Game/Generated/Test/Crate';
    const id = createHash('sha256').update(to).digest('hex');
    const pending = join(dir, 'Saved', 'AssetBrowser', 'Imports', `${id}.pending`);
    mkdirSync(pending, { recursive: true });
    writeFileSync(join(pending, 'delivery.json'), JSON.stringify({ to }));
    const review = reviewUpdate(project, { to });
    assert.equal(review.recover, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
