import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { packageOf } from './catalog.js';

const version = text => text?.match(/^(?:UE_)?(\d+)\.(\d+)$/)?.slice(1).map(Number);
const older = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

// Plans copying picked assets and every package they need into an Unreal project. Fab only downloads whole packs,
// so each pack is downloaded, the closure copied, and the download evicted. Nothing here touches the project.
export function planFetch(db, picks, project) {
  const known = db.prepare('SELECT 1 FROM assets WHERE pack = ? AND path = ?');
  const unknown = picks.find(pick => !known.get(pick.pack, pick.path));
  if (unknown) throw new Error(`Unknown asset: ${unknown.path} in pack ${unknown.pack}`);
  const engine = JSON.parse(readFileSync(project, 'utf8')).EngineAssociation;
  const content = join(dirname(project), 'Content');
  const byPack = Map.groupBy(picks, pick => pick.pack);
  const owner = new Map();
  const conflicts = [];
  const blockers = [];
  const uses = db.prepare('SELECT uses FROM package_uses WHERE pack = ? AND package = ?');
  const size = db.prepare('SELECT bytes FROM packages WHERE pack = ? AND package = ?');
  const packs = [...byPack].map(([pack, picked]) => {
    const info = db.prepare(`SELECT max(json_extract(source, '$.fabTitle')) AS title, max(json_extract(source, '$.fabUrl')) AS fabUrl,
      max(json_extract(source, '$.fabEngineVersion')) AS engineVersion FROM assets WHERE pack = ?`).get(pack);
    const closure = new Map();
    const missing = [];
    const visit = name => {
      if (closure.has(name) || missing.includes(name)) return;
      const row = size.get(pack, name);
      if (!row) return missing.push(name);
      closure.set(name, row.bytes);
      for (const { uses: next } of uses.all(pack, name)) visit(next);
    };
    for (const { path } of picked) visit(packageOf(path));
    for (const name of closure.keys()) {
      const file = join(content, name.replace(/^\/Game\//, ''));
      const existing = ['.uasset', '.umap'].map(ext => file + ext).find(existsSync);
      if (existing) conflicts.push({ package: name, file: existing });
      else if (owner.has(name)) conflicts.push({ package: name, packs: [owner.get(name), pack] });
      else owner.set(name, pack);
    }
    if (missing.length) blockers.push(`${pack}: ${missing.length} packages have no dependency graph; ingest a newer export of this pack`);
    if (version(engine) && version(info.engineVersion) && older(version(engine), version(info.engineVersion))) {
      blockers.push(`${pack}: needs Unreal ${info.engineVersion.replace('UE_', '')} or newer, the project uses ${engine}`);
    }
    return { pack, ...info, picked: picked.map(pick => pick.path), missing,
      packages: [...closure].map(([name, bytes]) => ({ package: name, bytes })),
      bytes: closure.values().reduce((sum, bytes) => sum + bytes, 0) };
  });
  if (conflicts.length) blockers.push(`${conflicts.length} packages already exist in the project or come from two packs`);
  return { project, engine, content, packs, conflicts, blockers };
}
