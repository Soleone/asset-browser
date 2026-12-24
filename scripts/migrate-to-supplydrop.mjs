#!/usr/bin/env node
// One-time migration from Asset Browser to Supplydrop for local WSL + Windows installs.
// Dry-run by default; pass --apply to perform the renames.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nativePath } from '../src/windows.js';

const apply = process.argv.includes('--apply');
const actions = [];
const warnings = [];

function planMove(from, to, label) {
  if (!existsSync(from)) return;
  if (existsSync(to)) {
    warnings.push(`Skip ${label}: target already exists (${to})`);
    return;
  }
  actions.push({ from, to, label });
}

function collectHomes() {
  const homes = new Set([homedir()]);
  // When running in WSL, also check the matching Windows user home if accessible.
  if (process.platform === 'linux' && existsSync('/mnt/c/Users')) {
    const user = homedir().split('/').pop();
    const winHome = join('/mnt/c/Users', user);
    if (existsSync(winHome)) homes.add(winHome);
  }
  return [...homes];
}

const dbs = new Set();
const scratches = new Set();

for (const home of collectHomes()) {
  const oldConfig = join(home, '.config', 'asset-browser', 'config.json');
  const newConfig = join(home, '.config', 'supplydrop', 'config.json');
  planMove(oldConfig, newConfig, 'config.json');

  const configPath = existsSync(newConfig) ? newConfig : existsSync(oldConfig) ? oldConfig : null;
  if (configPath) {
    try {
      const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
      if (cfg.db) dbs.add(nativePath(cfg.db));
      if (cfg.scratch) scratches.add(nativePath(cfg.scratch));
    } catch (error) {
      warnings.push(`Could not parse ${configPath}: ${error.message}`);
    }
  }

  // Only move default catalog files if a catalog actually lives under ~/.local/share/asset-browser.
  // Avoid moving the whole folder in case meshModels points there.
  const oldDataDir = join(home, '.local', 'share', 'asset-browser');
  const newDataDir = join(home, '.local', 'share', 'supplydrop');
  for (const name of ['catalog.sqlite', 'catalog.sqlite-wal', 'catalog.sqlite-shm', 'catalog.sqlite.previews', 'catalog.sqlite.queue.log']) {
    const from = join(oldDataDir, name);
    if (existsSync(from)) {
      planMove(from, join(newDataDir, name), `default catalog (${name})`);
      if (name === 'catalog.sqlite') dbs.add(from);
    }
  }
}

// Retained pack markers in scratch/fetch-cache/<pack>/
for (const scratch of scratches) {
  const cacheDir = join(scratch, 'fetch-cache');
  if (!existsSync(cacheDir)) continue;
  for (const entry of readdirSync(cacheDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    planMove(
      join(cacheDir, entry.name, 'asset-browser-retained.json'),
      join(cacheDir, entry.name, 'supplydrop-retained.json'),
      `retained marker (${entry.name})`,
    );
  }
}

// Per-project settings & Unreal Saved folders from registered projects in the catalog
const projectDirs = new Set();
for (const dbPath of dbs) {
  if (!existsSync(dbPath) || !statSync(dbPath).isFile()) continue;
  const readProjects = path => {
    const conn = new DatabaseSync(path, { readOnly: true });
    try { return conn.prepare('SELECT file FROM projects').all(); }
    finally { conn.close(); }
  };
  try {
    let rows;
    try { rows = readProjects(dbPath); }
    catch { rows = readProjects(`file:${encodeURI(dbPath)}?immutable=1`); }
    for (const row of rows) {
      if (row.file) projectDirs.add(dirname(nativePath(row.file)));
    }
  } catch (error) {
    warnings.push(`Could not read projects from ${dbPath}: ${error.message}`);
  }
}

for (const dir of projectDirs) {
  planMove(join(dir, 'asset-browser.json'), join(dir, 'supplydrop.json'), 'project settings');
  planMove(join(dir, 'Saved', 'AssetBrowser', 'Imports'), join(dir, 'Saved', 'Supplydrop', 'Imports'), 'Unreal import receipts');
  planMove(join(dir, 'Saved', 'AssetBrowserRemoved'), join(dir, 'Saved', 'SupplydropRemoved'), 'Unreal removed assets');
}

if (!actions.length) {
  console.log('Nothing to migrate.');
} else {
  console.log(apply ? `Applying ${actions.length} migration(s):` : `Dry run (${actions.length} planned, pass --apply to run):`);
  for (const { from, to, label } of actions) {
    console.log(`  [${label}] ${from} -> ${to}`);
    if (apply) {
      mkdirSync(dirname(to), { recursive: true });
      renameSync(from, to);
    }
  }
}

if (warnings.length) {
  console.log('\nNotes:');
  for (const w of warnings) console.log(`  - ${w}`);
}

console.log('\nReminder: on Windows, uninstall the old "Asset Browser" app from Settings -> Installed Apps after installing Supplydrop.');
