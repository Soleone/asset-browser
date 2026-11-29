import { execFile, execFileSync } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { packageOf } from './catalog.js';

const exec = promisify(execFile);
const version = text => text?.match(/^(?:UE_)?(\d+)\.(\d+)$/)?.slice(1).map(Number);
const older = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
const relative = name => name.replace(/^\/Game\//, '');

// Every package the roots need, by following hard dependencies. lookup(name) gives { bytes, uses } or nothing.
function closure(roots, lookup) {
  const found = new Map();
  const missing = new Set();
  const visit = name => {
    if (found.has(name) || missing.has(name)) return;
    const entry = lookup(name);
    if (!entry) return missing.add(name);
    found.set(name, entry.bytes);
    entry.uses.forEach(visit);
  };
  roots.forEach(visit);
  return { found, missing: [...missing] };
}

// Plans copying picked assets and every package they need into an Unreal project. Fab only downloads whole packs,
// so each pack is downloaded, the closure copied, and the download evicted. Planning touches nothing.
export function planFetch(db, picks, project) {
  const known = db.prepare('SELECT 1 FROM assets WHERE pack = ? AND path = ?');
  const unknown = picks.find(pick => !known.get(pick.pack, pick.path));
  if (unknown) throw new Error(`Unknown asset: ${unknown.path} in pack ${unknown.pack}`);
  const engine = JSON.parse(readFileSync(project, 'utf8')).EngineAssociation;
  const content = join(dirname(project), 'Content');
  const owner = new Map();
  const conflicts = [];
  const blockers = [];
  const uses = db.prepare('SELECT uses FROM package_uses WHERE pack = ? AND package = ?');
  const size = db.prepare('SELECT bytes FROM packages WHERE pack = ? AND package = ?');
  const packs = [...Map.groupBy(picks, pick => pick.pack)].map(([pack, picked]) => {
    const info = db.prepare(`SELECT max(json_extract(source, '$.fabTitle')) AS title, max(json_extract(source, '$.fabUrl')) AS fabUrl,
      max(json_extract(source, '$.fabEngineVersion')) AS engineVersion FROM assets WHERE pack = ?`).get(pack);
    const { found, missing } = closure(picked.map(pick => packageOf(pick.path)), name => {
      const row = size.get(pack, name);
      return row && { bytes: row.bytes, uses: uses.all(pack, name).map(r => r.uses) };
    });
    for (const name of found.keys()) {
      const file = join(content, relative(name));
      const existing = ['.uasset', '.umap'].map(ext => file + ext).find(existsSync);
      if (existing) conflicts.push({ package: name, file: existing });
      else if (owner.has(name)) conflicts.push({ package: name, packs: [owner.get(name), pack] });
      else owner.set(name, pack);
    }
    if (missing.length) blockers.push(`${pack}: ${missing.length} packages have no dependency graph; ingest a newer export of this pack`);
    if (!info.fabUrl || !info.engineVersion) blockers.push(`${pack}: not a queued Fab pack, so it cannot be downloaded`);
    if (version(engine) && version(info.engineVersion) && older(version(engine), version(info.engineVersion))) {
      blockers.push(`${pack}: needs Unreal ${info.engineVersion.replace('UE_', '')} or newer, the project uses ${engine}`);
    }
    return { pack, ...info, picked: picked.map(pick => pick.path), missing,
      packages: [...found].map(([name, bytes]) => ({ package: name, bytes })),
      bytes: found.values().reduce((sum, bytes) => sum + bytes, 0) };
  });
  if (conflicts.length) blockers.push(`${conflicts.length} packages already exist in the project or come from two packs`);
  return { project, engine, content, packs, conflicts, blockers };
}

// shortcut: only sees Windows editors, for projects on a Windows drive under WSL; add a native process check
// when someone runs Unreal on Linux or macOS.
function openInEditor(project) {
  if (!project.startsWith('/mnt/')) return false;
  const target = execFileSync('wslpath', ['-w', project], { encoding: 'utf8' }).trim().replaceAll('\\', '/').toLowerCase();
  const lines = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name like 'UnrealEditor%'\" | ForEach-Object CommandLine"], { encoding: 'utf8' });
  return lines.replaceAll('\\', '/').toLowerCase().includes(target);
}

// Stages each pack with the queue's worker, then copies the closure from the fresh export: the live asset registry
// is authoritative over the catalog. Files are never overwritten. A failed pack keeps its workspace for inspection.
export async function applyFetch(plan, { worker, scratch, cache, signal }) {
  if (plan.blockers.length) throw new Error(`Fetch blocked: ${plan.blockers.join('; ')}`);
  if (openInEditor(plan.project)) throw new Error(`Close the editor that has ${plan.project} open, then fetch again`);
  mkdirSync(scratch, { recursive: true });
  const copied = [];
  for (const { pack, title, fabUrl, engineVersion, picked } of plan.packs) {
    const workspace = mkdtempSync(join(scratch, `fetch-${pack}-`));
    const manifest = join(workspace, 'manifest.json');
    await exec(worker, [JSON.stringify({ listingId: pack, title, fabUrl, engineVersion, workspace, cacheRoot: cache, manifest })],
      { cwd: workspace, signal, timeout: 2 * 3600_000 });
    const { packages = {} } = JSON.parse(readFileSync(manifest, 'utf8'));
    const { found, missing } = closure(picked.map(packageOf), name => packages[name]);
    if (missing.length) throw new Error(`${pack}: the staged pack lacks ${missing.join(', ')}; workspace kept at ${workspace}`);
    const files = [...found.keys()].flatMap(name => {
      const from = join(workspace, 'Content', dirname(relative(name)));
      const parts = readdirSync(from).filter(file => file.startsWith(`${basename(name)}.`));
      if (!parts.length) throw new Error(`${pack}: no files for ${name}; workspace kept at ${workspace}`);
      return parts.map(file => join(dirname(relative(name)), file));
    });
    for (const file of files) {
      mkdirSync(dirname(join(plan.content, file)), { recursive: true });
      copyFileSync(join(workspace, 'Content', file), join(plan.content, file), constants.COPYFILE_EXCL);
    }
    rmSync(workspace, { recursive: true });
    copied.push({ pack, assets: picked, packages: found.size, files: files.length });
  }
  return { project: plan.project, copied };
}
