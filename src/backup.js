import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { configFile } from './settings.js';
import { nativePath } from './windows.js';

export const backupTiers = ['essential', 'with-masters', 'full-generated'];

function isInside(child, parent) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/') && !/^[A-Za-z]:/.test(rel));
}

function walkFiles(root, prefix = '') {
  const results = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = join(root, entry.name);
    const rel = prefix ? join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) results.push(...walkFiles(full, rel));
    else if (entry.isFile()) {
      const stat = lstatSync(full);
      results.push({ full, rel, size: stat.size, mtimeMs: stat.mtimeMs });
    }
  }
  return results;
}

function sameFile(source, dest) {
  const stat = lstatSync(dest, { throwIfNoEntry: false });
  return Boolean(stat?.isFile() && stat.size === source.size && Math.abs(stat.mtimeMs - source.mtimeMs) < 2000);
}

/** Directories and files included in a backup tier for a catalog and config. */
export function backupSources(catalog, config = {}, { tier = 'with-masters', configPath = configFile() } = {}) {
  if (!backupTiers.includes(tier)) throw new Error(`Choose a backup tier: ${backupTiers.join(', ')}`);
  const dbPath = resolve(nativePath(catalog));
  const dataDir = dirname(dbPath);
  const generatedRoot = resolve(nativePath(config.generatedSounds ?? join(dataDir, 'generated')));
  const dirs = [
    { name: 'generated', source: generatedRoot },
    { name: 'generated.motions', source: `${generatedRoot}.motions` },
    { name: 'generated.briefs', source: `${generatedRoot}.briefs` },
    { name: 'libraries', source: join(dataDir, 'libraries') },
    { name: 'agent', source: join(dataDir, 'agent') },
    { name: 'catalog.sqlite.projects', source: `${dbPath}.projects` },
  ];
  if (tier === 'with-masters' || tier === 'full-generated') {
    dirs.push({ name: 'generated.masters', source: `${generatedRoot}.masters` });
  }
  if (tier === 'full-generated') {
    dirs.push({ name: 'generated.drafts', source: `${generatedRoot}.drafts` });
  }
  const existingDirs = dirs.filter(({ source }) => lstatSync(source, { throwIfNoEntry: false })?.isDirectory());
  const resolvedConfig = configPath && lstatSync(configPath, { throwIfNoEntry: false })?.isFile() ? resolve(configPath) : null;
  return { dbPath, dataDir, dirs: existingDirs, configPath: resolvedConfig };
}

function existingMount(target) {
  let current = resolve(target);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

/** Plans a tiered backup without modifying disk. */
export function backupPlan(catalog, config = {}, { tier = 'with-masters', target, configPath = configFile() } = {}) {
  if (typeof target !== 'string' || !target.trim()) throw new Error('Choose a target folder for the backup');
  const dest = resolve(nativePath(target.trim()));
  const sources = backupSources(catalog, config, { tier, configPath });
  if (isInside(dest, sources.dataDir) || sources.dirs.some(({ source }) => isInside(dest, source))) {
    throw new Error('Choose a backup folder outside the Supplydrop data folder');
  }
  const dbBytes = lstatSync(sources.dbPath, { throwIfNoEntry: false })?.size ?? 0;
  let totalFiles = existsSync(sources.dbPath) ? 1 : 0;
  let totalBytes = dbBytes;
  let toCopyFiles = totalFiles;
  let toCopyBytes = dbBytes;
  let skippedFiles = 0;
  let skippedBytes = 0;
  const entries = [];
  for (const { name, source } of sources.dirs) {
    const files = walkFiles(source);
    let dirBytes = 0;
    let dirCopy = 0;
    for (const file of files) {
      totalFiles++;
      totalBytes += file.size;
      dirBytes += file.size;
      if (sameFile(file, join(dest, name, file.rel))) {
        skippedFiles++;
        skippedBytes += file.size;
      } else {
        toCopyFiles++;
        toCopyBytes += file.size;
        dirCopy++;
      }
    }
    entries.push({ name, source, files: files.length, bytes: dirBytes, toCopy: dirCopy });
  }
  if (sources.configPath) {
    const size = lstatSync(sources.configPath).size;
    totalFiles++;
    totalBytes += size;
    toCopyFiles++;
    toCopyBytes += size;
  }
  const stat = statfsSync(existingMount(dest));
  const freeBytes = stat.bavail * stat.bsize;
  return {
    target: dest,
    tier,
    dbBytes,
    files: totalFiles,
    bytes: totalBytes,
    toCopyFiles,
    toCopyBytes,
    skippedFiles,
    skippedBytes,
    freeBytes,
    entries,
    sources,
  };
}

function quickCheck(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const row = db.prepare('PRAGMA quick_check').get();
    return Object.values(row ?? {})[0] ?? 'unknown';
  } finally {
    db.close();
  }
}

/** Runs an online SQLite VACUUM INTO snapshot plus incremental copy of irreplaceable data. */
export function runBackup(db, catalog, config = {}, { tier = 'with-masters', target, dryRun = false, configPath = configFile(), reserveBytes = 1e9, onProgress, signal } = {}) {
  const plan = backupPlan(catalog, config, { tier, target, configPath });
  if (dryRun) {
    const { sources: _, ...summary } = plan;
    return { dryRun: true, ...summary };
  }
  if (plan.freeBytes < plan.toCopyBytes + reserveBytes) {
    throw new Error(`Not enough free space in ${plan.target}: needs ${(plan.toCopyBytes / 1e9).toFixed(1)} GB, ${(plan.freeBytes / 1e9).toFixed(1)} GB free`);
  }
  mkdirSync(plan.target, { recursive: true });
  let copiedFiles = 0;
  let copiedBytes = 0;
  let skippedFiles = 0;
  let skippedBytes = 0;

  // 1. Consistent online SQLite snapshot via VACUUM INTO.
  signal?.throwIfAborted();
  onProgress?.({ phase: 'catalog', copiedFiles, totalFiles: plan.toCopyFiles });
  const dbDest = join(plan.target, 'catalog.sqlite');
  const dbPart = `${dbDest}.part`;
  rmSync(dbPart, { force: true });
  db.prepare('VACUUM INTO ?').run(dbPart);
  const check = quickCheck(dbPart);
  if (check !== 'ok') {
    rmSync(dbPart, { force: true });
    throw new Error(`Backup catalog failed integrity check: ${check}`);
  }
  renameSync(dbPart, dbDest);
  const snapshotBytes = lstatSync(dbDest).size;
  copiedFiles++;
  copiedBytes += snapshotBytes;

  // 2. Incremental copy of each included data folder.
  const manifestEntries = [];
  for (const { name, source } of plan.sources.dirs) {
    signal?.throwIfAborted();
    onProgress?.({ phase: name, copiedFiles, totalFiles: plan.toCopyFiles });
    const files = walkFiles(source);
    let entryBytes = 0;
    mkdirSync(join(plan.target, name), { recursive: true });
    for (const file of files) {
      signal?.throwIfAborted();
      const destFile = join(plan.target, name, file.rel);
      entryBytes += file.size;
      if (sameFile(file, destFile)) {
        skippedFiles++;
        skippedBytes += file.size;
        continue;
      }
      mkdirSync(dirname(destFile), { recursive: true });
      copyFileSync(file.full, destFile);
      const mtime = new Date(file.mtimeMs);
      utimesSync(destFile, mtime, mtime);
      copiedFiles++;
      copiedBytes += file.size;
    }
    manifestEntries.push({ name, files: files.length, bytes: entryBytes });
  }

  // 3. Config file copy (if present).
  let hasConfig = false;
  if (plan.sources.configPath) {
    copyFileSync(plan.sources.configPath, join(plan.target, 'config.json'));
    copiedFiles++;
    copiedBytes += lstatSync(plan.sources.configPath).size;
    hasConfig = true;
  }

  // 4. Write verification manifest atomically.
  const manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    tier,
    catalog: { file: 'catalog.sqlite', bytes: snapshotBytes, quickCheck: check },
    config: hasConfig ? 'config.json' : null,
    entries: manifestEntries,
    files: copiedFiles + skippedFiles,
    bytes: snapshotBytes + manifestEntries.reduce((sum, entry) => sum + entry.bytes, 0),
  };
  const manifestPath = join(plan.target, 'manifest.json');
  const manifestPart = `${manifestPath}.part`;
  writeFileSync(manifestPart, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(manifestPart, manifestPath);

  return {
    dryRun: false,
    target: plan.target,
    tier,
    copiedFiles,
    copiedBytes,
    skippedFiles,
    skippedBytes,
    dbBytes: snapshotBytes,
    verified: true,
    manifest,
  };
}

/** Verifies an existing backup folder against its manifest and runs PRAGMA quick_check on catalog.sqlite. */
export function verifyBackup(target) {
  if (typeof target !== 'string' || !target.trim()) throw new Error('Choose a backup folder to verify');
  const dir = resolve(nativePath(target.trim()));
  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`No backup manifest found at ${manifestPath}`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const missing = [];
  const mismatches = [];

  const dbPath = join(dir, manifest.catalog?.file ?? 'catalog.sqlite');
  let dbQuickCheck = 'missing';
  if (!existsSync(dbPath)) {
    missing.push(manifest.catalog?.file ?? 'catalog.sqlite');
  } else {
    dbQuickCheck = quickCheck(dbPath);
    if (dbQuickCheck !== 'ok') mismatches.push(`catalog.sqlite failed quick_check: ${dbQuickCheck}`);
    const actualBytes = lstatSync(dbPath).size;
    if (manifest.catalog?.bytes && actualBytes !== manifest.catalog.bytes) {
      mismatches.push(`catalog.sqlite size ${actualBytes} != expected ${manifest.catalog.bytes}`);
    }
  }

  let files = existsSync(dbPath) ? 1 : 0;
  let bytes = existsSync(dbPath) ? lstatSync(dbPath).size : 0;

  for (const entry of manifest.entries ?? []) {
    const entryDir = join(dir, entry.name);
    if (!lstatSync(entryDir, { throwIfNoEntry: false })?.isDirectory()) {
      missing.push(entry.name);
      continue;
    }
    const found = walkFiles(entryDir);
    const actualBytes = found.reduce((sum, f) => sum + f.size, 0);
    files += found.length;
    bytes += actualBytes;
    if (found.length !== entry.files) mismatches.push(`${entry.name}: ${found.length} files != expected ${entry.files}`);
    if (actualBytes !== entry.bytes) mismatches.push(`${entry.name}: ${actualBytes} bytes != expected ${entry.bytes}`);
  }

  if (manifest.config && !existsSync(join(dir, manifest.config))) missing.push(manifest.config);

  return {
    ok: missing.length === 0 && mismatches.length === 0 && dbQuickCheck === 'ok',
    target: dir,
    tier: manifest.tier,
    createdAt: manifest.createdAt,
    dbQuickCheck,
    missing,
    mismatches,
    files,
    bytes,
  };
}
