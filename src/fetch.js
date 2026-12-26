import { execFile, execFileSync } from 'node:child_process';
import { constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { motionSet, packageOf, picks, resolveAssetPaths } from './catalog.js';
import { checkSpace, editorLock } from './queue.js';
import { setPackPreference } from './pack-management.js';
import { discardRetainedPack, fabId, packRevision, pruneRetainedPacks, retainPack, retainedPack, touchRetainedPack } from './retained-packs.js';
import { connectPython } from './unreal-mcp.js';
import { media } from './direction.js';
import { reviewUpdate, updateGenerated } from './mesh-update.js';
import { modelHost } from './model-host.js';
import { nativePath, workerCommand } from './windows.js';

const exec = promisify(execFile);
export const fabWorker = fileURLToPath(new URL('../unreal/fab-windows.mjs', import.meta.url));
const importScript = fileURLToPath(new URL('../unreal/import_generated.py', import.meta.url));
const linkScript = fileURLToPath(new URL('../unreal/link_skeletons.py', import.meta.url));
const motionScript = fileURLToPath(new URL('../motion/fbx.py', import.meta.url));
const version = text => text?.match(/^(?:UE_)?(\d+)\.(\d+)$/)?.slice(1).map(Number);
const older = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
const relative = name => name.replace(/^\/Game\//, '');
const phaseMinutes = { starting: 20, downloading: 91, dependencies: 16, exporting: 95, moving: 50, copying: 30 };
const phaseLimits = Object.fromEntries(Object.entries(phaseMinutes).map(([phase, minutes]) => [phase, minutes * 60_000]));
const stalled = (phase, ms) => new Error(`Fetch stalled in ${phase} after ${ms / 1000} seconds`);

// A project's supplydrop.json, beside the .uproject. {"packsFolder": "/Game/Packs"} keeps every fetched pack under
// one folder: /Game/DarkRuins/SM_Wall lands at /Game/Packs/DarkRuins/SM_Wall. Generated characters and motions are imported
// on "characterSkeleton", which also learns to play the clips of fetched packs, characters with "characterPostProcess" as their post-process Anim Blueprint.
function projectSettings(project) {
  const settings = join(dirname(project), 'supplydrop.json');
  if (!existsSync(settings)) return {};
  const values = JSON.parse(readFileSync(settings, 'utf8'));
  for (const key of ['packsFolder', 'characterSkeleton', 'characterPostProcess']) {
    if (values[key] !== undefined && !/^\/Game(\/\w+)+$/.test(values[key])) throw new Error(`${settings}: ${key} must be a ${key === 'packsFolder' ? 'folder' : 'path'} under /Game, such as /Game/Packs`);
  }
  return values;
}
export const packsFolder = project => projectSettings(project).packsFolder;

// The folder in a project that one generated asset is imported into.
export const generatedFolder = (folder = '/Game', pack, path) =>
  `${folder}/Generated/${basename(pack).replace(/\W+/g, '_')}/${basename(path, extname(path)).replace(/\W+/g, '_')}`;

// The material all generated meshes of a project share.
const sharedMaterial = (folder = '/Game') => `${folder}/Generated/M_Generated`;

// Generated meshes import from their FBX into a fresh folder each: re-importing over old textures keeps stale ones.
// A motion has no FBX until it is added.
function planGenerated(db, chosen, project, content, nanite, keepExisting) {
  const { packsFolder: folder, characterSkeleton, characterPostProcess } = projectSettings(project);
  const get = db.prepare('SELECT kind, source FROM assets WHERE pack = ? AND path = ?');
  const blockers = [];
  const conflicts = [];
  const picks = keepExisting ? chosen.filter(({ pack, path }) => !existsSync(join(content, relative(generatedFolder(folder, pack, path))))) : chosen;
  const items = picks.map(({ pack, path }) => {
    const { kind, source } = get.get(pack, path);
    const { file, generated } = JSON.parse(source);
    const assembly = generated.delivery?.assembly;
    const isMetahuman = assembly === 'metahuman-garment';
    const to = generatedFolder(folder, pack, path);
    if (existsSync(join(content, relative(to)))) conflicts.push({ package: to, file: join(content, relative(to)) });
    if (kind === 'animation') {
      if (!existsSync(nativePath(file))) blockers.push(`${path}: its file is missing at ${file}`);
      return { pack, path, kind, clip: file, to, skeleton: characterSkeleton };
    }
    if (kind === 'sound') {
      if (!existsSync(nativePath(file))) blockers.push(`${path}: its file is missing at ${file}`);
      return { pack, path, kind, sound: file, to };
    }
    const fbx = file.replace(/\.glb$/i, '.fbx');
    if (!existsSync(nativePath(fbx))) blockers.push(`${path}: its FBX is missing at ${fbx}`);
    let extra = {};
    if (isMetahuman) {
      const hands = file.replace(/\.glb$/i, '-hands.fbx');
      const texDir = file.replace(/\.glb$/i, '-textures');
      const textures = Object.fromEntries(
        ['base_color', 'normal', 'roughness', 'metallic', 'ao']
          .map(channel => [channel, join(texDir, `${channel}.png`)])
          .filter(([, p]) => existsSync(nativePath(p))),
      );
      extra = {
        assembly,
        handsFbx: existsSync(nativePath(hands)) ? hands : null,
        textures,
        metahuman: generated.metahuman ?? { preset: 'Celeste', hair: null, hairColor: null },
      };
    }
    return { pack, path, kind, fbx, to, material: sharedMaterial(folder), sha256: generated.delivery?.sha256, masterId: generated.master?.id, glow: generated.delivery?.glow?.strength, glass: generated.delivery?.glass || undefined,
      triangles: generated.delivery?.triangles, route: generated.delivery?.route,
      ...(kind === 'static-mesh' && { nanite }),
      ...(generated.kind === 'creature' && { clips: Object.keys(generated.clips) }),
      ...(generated.kind === 'character' && !isMetahuman && { skeleton: characterSkeleton, postProcess: characterPostProcess }),
      ...extra };
  });
  if (!['inherit', 'on', 'off'].includes(nanite)) throw new Error('Choose Nanite inherit, on or off');
  if (nanite !== 'inherit' && !items.some(item => item.kind === 'static-mesh')) throw new Error('Nanite overrides need a generated static mesh');
  if (items.some(item => !['static-mesh', 'sound'].includes(item.kind) && !item.clips && item.assembly !== 'metahuman-garment' && !item.skeleton)) {
    blockers.push(`Set characterSkeleton (and characterPostProcess) in ${join(dirname(project), 'supplydrop.json')} to import generated characters and motions`);
  }
  return { items, blockers, conflicts };
}
const inContent = (content, name) => ['.uasset', '.umap'].map(ext => join(content, relative(name)) + ext).find(existsSync);
const placed = (name, folder) => folder ? name.replace(/^\/Game(?=\/)/, folder) : name;

// Projects assets are fetched into, listed by hand so nothing writes to a project nobody chose.
export function projects(db) {
  return db.prepare(`SELECT name, file, revision, general, cues, style, pictures FROM projects LEFT JOIN project_briefs ON project = name
    ORDER BY name COLLATE NOCASE`).all().map(row => ({ ...row, file: nativePath(row.file) })).map(({ name, file, revision, general, cues, style, pictures }) => ({ name, file,
    engine: existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).EngineAssociation ?? '' : null,
    ...(revision && { brief: { revision, general, cues: JSON.parse(cues), ...(style && { style }), ...(pictures !== '[]' && { pictures: JSON.parse(pictures) }) } }) }));
}

export function setProjectBrief(db, { project, general, cues, style = '', pictures }) {
  const { name } = findProject(db, project);
  if (typeof general !== 'string' || !cues || typeof cues !== 'object' || Object.entries(cues).some(([medium, note]) => !media.has(medium) || typeof note !== 'string')) {
    throw new Error('Give a general note and notes for Prop, Character, Sound or Motion as text');
  }
  if (typeof style !== 'string' || style.length > 500) throw new Error('A style needs up to 500 characters');
  db.prepare(`INSERT INTO project_briefs(project, revision, general, cues, style, pictures) VALUES (?, 1, ?, ?, ?, ?)
    ON CONFLICT(project) DO UPDATE SET revision = revision + 1, general = excluded.general, cues = excluded.cues, style = excluded.style, pictures = excluded.pictures`)
    .run(name, general, JSON.stringify(cues), style.trim(), JSON.stringify(pictures));
}

// Takes a .uproject file or its folder, as a WSL path or a Windows one such as D:\Games\Game.
export function addProject(db, input) {
  let file = resolve(nativePath(input));
  if (existsSync(file) && statSync(file).isDirectory()) {
    const found = readdirSync(file).filter(name => name.endsWith('.uproject'));
    if (found.length !== 1) throw new Error(`${file} has ${found.length} .uproject files; give the file itself`);
    file = join(file, found[0]);
  }
  if (!file.endsWith('.uproject') || !existsSync(file)) throw new Error(`No Unreal project at ${file}`);
  JSON.parse(readFileSync(file, 'utf8'));
  const name = basename(file, '.uproject');
  const listed = db.prepare('SELECT file FROM projects WHERE name = ?').get(name);
  if (listed && nativePath(listed.file) !== file) throw new Error(`A project named ${name} is already listed at ${listed.file}`);
  db.prepare('INSERT OR IGNORE INTO projects(name, file) VALUES (?, ?)').run(name, file);
  return projects(db);
}

export function removeProject(db, name) {
  db.prepare('DELETE FROM projects WHERE name = ?').run(name);
  return projects(db);
}

export function findProject(db, name) {
  const row = db.prepare(`SELECT name, file, revision, general, cues, style, pictures FROM projects LEFT JOIN project_briefs ON project = name
    WHERE name = ?`).get(name);
  if (!row) throw new Error(`Unknown project ${name}`);
  const file = nativePath(row.file);
  return { name: row.name, file,
    ...(row.revision && { brief: { revision: row.revision, general: row.general, cues: JSON.parse(row.cues),
      ...(row.style && { style: row.style }), ...(row.pictures !== '[]' && { pictures: JSON.parse(row.pictures) }) } }) };
}

// A listed project's name, or a path to any .uproject file.
export function projectFile(db, value) {
  const listed = db.prepare('SELECT file FROM projects WHERE name = ?').get(value);
  if (listed) return nativePath(listed.file);
  if (value.endsWith('.uproject')) return resolve(nativePath(value));
  throw new Error(`Unknown project ${value}; add it with supplydrop projects add <file.uproject>`);
}

export function fetchChoices(db, { list, path, pack, set }, previewDir) {
  if (set !== undefined) {
    if (list !== undefined || path !== undefined || pack !== undefined) throw new Error('Use --set alone, without --list, --path or --pack');
    // One clip can have several roles.
    const paths = Map.groupBy(motionSet(db, set).clips, clip => clip.pack);
    return [...paths].flatMap(([pack, clips]) => resolveAssetPaths(db, [...new Set(clips.map(clip => clip.path))], pack));
  }
  if (list !== undefined) {
    if (typeof list !== 'string' || !list.trim() || path !== undefined || pack !== undefined) throw new Error('Use either --list or --path with optional --pack');
    const chosen = picks(db, list, previewDir);
    if (!chosen.length) throw new Error(`No picks in list ${list}`);
    return chosen;
  }
  if (path === undefined) throw new Error('Fetch needs --list, --set or --path');
  return resolveAssetPaths(db, typeof path === 'string' ? [path] : path, pack);
}

// A set with the package each clip has in the project, or null while it isn't there.
export function setInProject(db, set, project) {
  const content = join(dirname(project), 'Content');
  const folder = packsFolder(project);
  const added = ({ pack, path }) => {
    if (path.startsWith('/Game/')) {
      const to = placed(packageOf(path), folder);
      return inContent(content, to) ? to : null;
    }
    const to = generatedFolder(folder, pack, path);
    const file = existsSync(join(content, relative(to))) && readdirSync(join(content, relative(to))).find(name => name.endsWith('.uasset'));
    return file ? `${to}/${basename(file, '.uasset')}` : null;
  };
  return { ...set, clips: set.clips.map(clip => ({ ...clip, inProject: added(clip) })) };
}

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

// The skeletons these clips were made on that the project's characterSkeleton doesn't list as compatible yet, so its
// characters can't play them. A package names every other it uses in its file, each name ending in a null byte.
function unlinkedSkeletons(db, clips, project, content) {
  const { packsFolder: folder, characterSkeleton: character } = projectSettings(project);
  if (!character) return;
  const skeletonOf = db.prepare("SELECT json_extract(source, '$.Skeleton') AS skeleton FROM assets WHERE pack = ? AND path = ? AND kind = 'animation'");
  const skeletons = new Set(clips.map(({ pack, path }) => /\/Game\/[^.']+/.exec(skeletonOf.get(pack, path)?.skeleton)?.[0])
    .filter(Boolean).map(name => placed(name, folder)));
  const file = inContent(content, character);
  const uses = file && readFileSync(file);
  const others = [...skeletons].filter(name => name !== character && !uses?.includes(`${name}\0`));
  return others.length ? { character, others } : undefined;
}

function catalogPackages(db, pack) {
  const uses = db.prepare('SELECT uses FROM package_uses WHERE pack = ? AND package = ?');
  const size = db.prepare('SELECT bytes FROM packages WHERE pack = ? AND package = ?');
  return name => {
    const row = size.get(pack, name);
    return row && { bytes: row.bytes, uses: uses.all(pack, name).map(r => r.uses) };
  };
}

// Plans copying picked assets and every package they need into an Unreal project. Fab only downloads whole packs,
// so we stage whole packs when necessary, but copy only the closure. Planning touches nothing.
// With keepExisting, what the project already has stays and only the rest is added. Clips need little more than their
// skeleton, which one set shares with the next.
export function planFetch(db, chosen, project, nanite = 'inherit', update, { keepExisting = false } = {}) {
  const engine = JSON.parse(readFileSync(project, 'utf8')).EngineAssociation;
  const content = join(dirname(project), 'Content');
  const isGenerated = db.prepare("SELECT 1 FROM assets WHERE pack = ? AND path = ? AND json_extract(source, '$.generated') IS NOT NULL");
  const generated = planGenerated(db, chosen.filter(pick => isGenerated.get(pick.pack, pick.path)), project, content, nanite, keepExisting);
  let review;
  if (chosen.length === 1 && generated.items.length && generated.items[0].fbx && !generated.items[0].clips && engine === '5.9') {
    try {
      const candidate = reviewUpdate(project, generated.items[0]);
      if (candidate.recover || !generated.blockers.length) review = candidate;
    } catch (error) {
      if (generated.conflicts.length || update !== undefined) generated.blockers.push(error.message);
    }
  }
  if (update !== undefined) {
    if (!review || review.token !== update || nanite !== 'inherit') throw new Error('Update not approved for this delivery. Review the fetch plan again.');
    if (review.recover) generated.blockers = [];
  } else if (generated.conflicts.length || review?.recover) {
    generated.blockers.push(review?.recover ? 'Recover the interrupted update before fetching.' : 'Generated asset already imported. Normal fetch cannot overwrite it.');
  }
  const folder = packsFolder(project);
  const picks = chosen.filter(pick => !isGenerated.get(pick.pack, pick.path) && !(keepExisting && inContent(content, placed(packageOf(pick.path), folder))));
  const present = chosen.length - picks.length - generated.items.length;
  const owner = new Map();
  const conflicts = [];
  const blockers = [];
  const estimates = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fab_queue'").get()
    && db.prepare('SELECT estimatedBytes FROM fab_queue WHERE id = ? AND engine = ?');
  const stagedSizes = db.prepare('SELECT sum(bytes) AS bytes FROM packages WHERE pack = ?');
  const packs = [...Map.groupBy(picks, pick => pick.pack)].map(([pack, picked]) => {
    const info = db.prepare(`SELECT max(json_extract(source, '$.fabTitle')) AS title, max(json_extract(source, '$.fabUrl')) AS fabUrl,
      max(json_extract(source, '$.fabEngineVersion')) AS engineVersion FROM assets WHERE pack = ?`).get(pack);
    const label = info.title ?? pack;
    const { found, missing } = closure(picked.map(pick => packageOf(pick.path)), catalogPackages(db, pack));
    for (const name of found.keys()) {
      const to = placed(name, folder);
      const existing = inContent(content, to);
      if (keepExisting && (existing || owner.has(to))) found.delete(name);
      else if (existing) conflicts.push({ package: to, file: existing });
      else if (owner.has(to)) conflicts.push({ package: to, packs: [owner.get(to), pack] });
      else owner.set(to, pack);
    }
    if (missing.length) blockers.push(`${label}: ${missing.length} packages have no dependency graph; ingest a newer export of this pack`);
    if (!info.fabUrl || !info.engineVersion) blockers.push(`${label}: not a queued Fab pack, so it cannot be downloaded`);
    if (version(engine) && version(info.engineVersion) && older(version(engine), version(info.engineVersion))) {
      blockers.push(`${label}: needs Unreal ${info.engineVersion.replace('UE_', '')} or newer, the project uses ${engine}`);
    }
    const downloadBytes = estimates?.get(pack, info.engineVersion)?.estimatedBytes || null;
    return { pack, ...info, downloadBytes, indexedPackBytes: stagedSizes.get(pack).bytes, picked: picked.map(pick => pick.path), missing,
      packages: [...found].map(([name, bytes]) => ({ package: name, ...(folder && { to: placed(name, folder) }), bytes })),
      bytes: found.values().reduce((sum, bytes) => sum + bytes, 0) };
  });
  const skeletons = unlinkedSkeletons(db, chosen, project, content);
  if (present === chosen.length) blockers.push('Everything here is already in the project');
  if (conflicts.length) blockers.push(`${conflicts.length} packages already exist in the project or come from two packs`);
  return { project, engine, content, ...(review && { review }), ...(update && { update }), ...(folder && { packsFolder: folder }), ...(keepExisting && { keepExisting, present }), ...(skeletons && { skeletons }), packs, conflicts: [...conflicts, ...generated.conflicts],
    blockers: [...blockers, ...generated.blockers], ...(generated.items.length && { generated: generated.items }) };
}

export function planPackDownload(db, { pack, keep = true }, settings) {
  if (!settings) throw new Error('Configure a stage worker, scratch directory and Fab cache to download packs');
  if (typeof pack !== 'string' || !fabId.test(pack) || typeof keep !== 'boolean') throw new Error('Expected a Fab pack ID and a boolean pin preference');
  const source = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fab_queue'").get()
    && db.prepare('SELECT title, url AS fabUrl, engine AS engineVersion, estimatedBytes FROM fab_queue WHERE id = ?').get(pack);
  const picked = db.prepare("SELECT path FROM assets WHERE pack = ? AND path LIKE '/Game/%' ORDER BY path").all(pack).map(row => row.path);
  if (!source?.engineVersion || !source.fabUrl || !picked.length) throw new Error('Download needs a cataloged Fab pack with a supported format');
  const { estimatedBytes, ...info } = source;
  let drive = settings.scratch;
  while (!existsSync(drive) && drive !== dirname(drive)) drive = dirname(drive);
  const { bavail, bsize } = statfsSync(drive);
  return { download: { pack, keep, downloadBytes: estimatedBytes || null, destination: join(settings.scratch, 'fetch-cache', pack), freeBytes: bavail * bsize },
    packs: [{ ...info, pack, picked, downloadBytes: estimatedBytes || null }], blockers: [] };
}

const windowsPath = path => (process.platform === 'win32' ? path : execFileSync('wslpath', ['-w', path], { encoding: 'utf8', timeout: 5_000 }).trim()).replaceAll('/', '\\');

// The Python of the editor that has the project open, through its MCP server: { python }, { warning } when it can't
// be reached, or nothing when no editor has the project open.
// shortcut: only discovers Windows editors for projects on a Windows drive.
export async function projectEditor(project) {
  const windows = process.platform === 'win32';
  if (!windows && !/^\/mnt\/[a-z]\//i.test(project)) return;
  try {
    const file = windowsPath(project);
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process -Filter "Name='UnrealEditor.exe'" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`],
    { timeout: 10_000 });
    const processes = stdout.trim() ? [JSON.parse(stdout)].flat() : [];
    const editor = processes.find(({ CommandLine }) => CommandLine?.replaceAll('/', '\\').toLowerCase().includes(file.toLowerCase()));
    if (!editor) return;
    const settings = ['Saved/Config/WindowsEditor/EditorPerProjectUserSettings.ini', 'Config/DefaultEditorPerProjectUserSettings.ini', 'Config/DefaultEngine.ini']
      .filter(path => existsSync(join(dirname(project), path))).map(path => readFileSync(join(dirname(project), path), 'utf8')).join('\n');
    const port = Number(/-ModelContextProtocolPort=(\d+)\b/i.exec(editor.CommandLine)?.[1] ?? /^\s*ServerPortNumber\s*=\s*(\d+)\s*$/im.exec(settings)?.[1] ?? 8000);
    const path = /^\s*ServerUrlPath\s*=\s*(\/[\w/-]*)\s*$/im.exec(settings)?.[1] ?? '/mcp';
    try {
      return { python: await connectPython(`http://127.0.0.1:${port}${path}`, { file, name: basename(project, '.uproject'), pid: editor.ProcessId }, 'project'),
        pid: editor.ProcessId };
    } catch (error) {
      return { pid: editor.ProcessId, warning: `Unreal Editor (PID ${editor.ProcessId}) did not answer over MCP: ${error.message}` };
    }
  } catch (error) {
    return { warning: `Editor discovery failed: ${error.message}` };
  }
}

// Shows an open editor the copied files, and links the skeletons of new clips to the project's own.
async function updateEditor({ project, skeletons }, roots) {
  const byHand = skeletons && `Your characters can't play these clips yet. Open ${skeletons.character} in Unreal and add ${skeletons.others.join(' and ')} under Compatible Skeletons in the Retarget Manager, unless its bones differ. With the project open in Unreal, adding clips does this for you.`;
  const failed = text => ({ warning: [text, byHand].filter(Boolean).join('\n') });
  const editor = await projectEditor(project);
  if (editor?.warning) return failed(`If the project is open in Unreal Editor, restart it to see the new assets. ${editor.warning}`);
  if (!editor) return byHand ? { warning: byHand } : {};
  try {
    await editor.python(`import unreal\nunreal.AssetRegistryHelpers.get_asset_registry().scan_paths_synchronous(${JSON.stringify([...roots])}, True)\n{'scanned': True}`, 90_000);
  } catch (error) {
    return failed(`Restart Unreal Editor (PID ${editor.pid}) to see the new assets; MCP rescan failed: ${error.message}`);
  }
  if (!skeletons) return {};
  try {
    const { linked, warnings } = await editor.python(`${readFileSync(linkScript, 'utf8')}\nlink_skeletons(${JSON.stringify(skeletons.character)}, ${JSON.stringify(skeletons.others)})\n`, 90_000);
    return { ...(linked.length && { linked }), ...(warnings.length && { warning: warnings.join('\n') }) };
  } catch (error) {
    return failed(`Could not link the clips' skeletons: ${error.message}`);
  }
}

// Makes the FBX of one or more motions in a single Blender launch, and beside each the poses Unreal's import is checked against.
async function motionFbxBatch(jobs, { meshModels, signal }) {
  if (!meshModels) throw new Error('Set meshModels in the Supplydrop config first. Its Blender turns a motion into an FBX.');
  const host = modelHost(meshModels);
  const pairs = jobs.flatMap(({ clip, fbx }) => [host.path(clip), host.path(fbx)]);
  const [cmd, args] = host.blender(['-b', '--factory-startup', '--python-exit-code', '1', '--python', host.path(motionScript), '--', ...pairs]);
  try { await exec(cmd, args, { signal, windowsHide: true, timeout: 5 * 60_000 * jobs.length, maxBuffer: 32 << 20 }); }
  catch (error) {
    signal?.throwIfAborted();
    const label = jobs.length === 1 ? basename(jobs[0].clip) : `${jobs.length} motions`;
    throw new Error(`Blender could not make an FBX of ${label}: ${error.stderr?.trim().split('\n').at(-1) || error.message}`, { cause: error });
  }
  await Promise.all(jobs.map(async ({ item, fbx }) => {
    const sha256 = createHash('sha256').update(await readFile(fbx)).digest('hex');
    Object.assign(item, { fbx, poses: fbx.replace(/\.fbx$/, '.json'), sha256 });
  }));
}

// Generated assets are imported by the project's own editor, which has to be open: Unreal turns FBX into assets.
async function importGenerated(plan, { onPhase, ...options }) {
  onPhase?.('importing', { files: plan.generated.length });
  const editor = await projectEditor(plan.project);
  if (!editor?.python) throw new Error(`Open ${basename(plan.project)} in Unreal Editor to import generated assets${editor?.warning ? `: ${editor.warning}` : ''}`);
  mkdirSync(options.scratch, { recursive: true });
  const work = mkdtempSync(join(options.scratch, 'generated-'));
  try {
    const motions = [];
    for (const [index, item] of plan.generated.entries()) {
      if (item.kind === 'animation') {
        const folder = join(work, String(index));
        mkdirSync(folder);
        motions.push({ item, clip: nativePath(item.clip), fbx: join(folder, `${basename(item.to)}.fbx`) });
      }
    }
    if (motions.length) await motionFbxBatch(motions, options);
    return await runImport(editor, plan.generated);
  } finally { await rm(work, { recursive: true, force: true }); }
}

async function runImport(editor, generated) {
  const items = generated.map(({ fbx, sound, material, to, kind, skeleton, postProcess, nanite, sha256, masterId, glow, glass, assembly, handsFbx, textures, metahuman, poses, clips }) => ({
    ...(fbx && { fbx: windowsPath(nativePath(fbx)) }), ...(sound && { sound: windowsPath(nativePath(sound)) }), to, kind, skeleton, postProcess, nanite, sha256, masterId, glow, glass, material,
    ...(assembly && { assembly }),
    ...(handsFbx && { handsFbx: windowsPath(nativePath(handsFbx)) }),
    ...(textures && { textures: Object.fromEntries(Object.entries(textures).map(([k, v]) => [k, windowsPath(nativePath(v))])) }),
    ...(metahuman && { metahuman }),
    ...(poses && { poses: windowsPath(poses) }),
    ...(clips && { clips }),
  }));
  const script = readFileSync(importScript, 'utf8') + `\nrun(${JSON.stringify(items)})\n`;
  return (await editor.python(script, 30 * 60_000)).imported;
}

// Stages each pack with the queue's worker, then copies the closure from its fresh manifest: the live asset registry
// is authoritative over the catalog. Files are never overwritten. A failed pack keeps its workspace for inspection.
export async function applyFetch(plan, options) {
  options.signal?.throwIfAborted();
  if (plan.blockers.length) throw new Error(`Fetch blocked: ${plan.blockers.join('; ')}`);
  if (plan.update) return updateGenerated(plan, options, windowsPath);
  const copied = plan.packs?.length || plan.download ? await applyPacks(plan, options) : { project: plan.project, copied: [] };
  if (!plan.generated) return copied;
  options.signal?.throwIfAborted();
  const imported = await importGenerated(plan, options);
  const warning = [copied.warning, ...imported.flatMap(item => item.warnings.map(text => `${item.to}: ${text}`))].filter(Boolean).join('\n');
  return { ...copied, imported, ...(warning && { warning }) };
}

async function applyPacks(plan, { db, worker, scratch, cache, catalog, signal, onProgress, onPhase, minFreeGib = 10, limits = phaseLimits }) {
  let lock = editorLock(catalog, { skipBusy: !!plan.download });
  while (!lock) {
    await sleep(500, undefined, { signal });
    lock = editorLock(catalog, { skipBusy: true });
  }
  try {
    signal?.throwIfAborted();
    if (plan.download) plan = planPackDownload(db, plan.download, { scratch });
    mkdirSync(scratch, { recursive: true });
    try { await pruneRetainedPacks(db, scratch); }
    catch (error) { onProgress?.(`could not clean the fetch cache: ${error.message}`); }
    const bundled = realpathSync(worker) === realpathSync(fabWorker);
    if (bundled) await exec(...workerCommand(worker, ['close-fetch-editors', scratch]));
    return await copyPacks(plan, { db, worker, scratch, cache, signal, onProgress, onPhase, bundled, limits, minFreeGib });
  } finally { lock.close(); }
}

async function stageFetch(worker, request, { signal, onLine, bundled, limits }) {
  const deadline = new AbortController();
  const stop = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  stop.throwIfAborted();
  const staged = exec(...workerCommand(worker, [JSON.stringify(request)]), { cwd: request.workspace,
    ...(bundled && { env: { ...process.env, SUPPLYDROP_FETCH_PARENT: '1' } }) });
  let phase;
  let timer;
  const enter = next => {
    if (phase === next || stop.aborted) return;
    phase = next;
    clearTimeout(timer);
    // Older custom workers may report no phases. Keep their previous staging budget until a phase is reported.
    const limit = phase === 'starting' && !bundled ? 2 * 3600_000 : limits[phase];
    timer = setTimeout(() => deadline.abort(stalled(phase, limit)), limit).unref();
  };
  enter(request.move ? 'moving' : 'starting');
  const lines = createInterface({ input: staged.child.stderr });
  lines.on('line', line => {
    const next = onLine(line);
    if (next && !request.move) enter(next);
  });
  let kill;
  const interrupt = () => {
    if (bundled) {
      // EOF works even if the parent is killed and on Windows, where Node cannot deliver a graceful POSIX signal.
      staged.child.stdin.on('error', () => {}); // The worker may already have exited.
      staged.child.stdin.end();
    } else staged.child.kill('SIGTERM');
    kill = setTimeout(() => staged.child.kill('SIGKILL'), 60_000).unref();
  };
  stop.addEventListener('abort', interrupt, { once: true });
  try { await staged; }
  catch (error) { stop.throwIfAborted(); throw error; }
  finally {
    lines.close();
    clearTimeout(timer);
    stop.removeEventListener('abort', interrupt);
    clearTimeout(kill);
  }
  stop.throwIfAborted();
}

function packageFiles(content, name) {
  if (!/^\/Game\/(?:[^/\\.]+\/)*[^/\\.]+$/.test(name)) throw new Error(`Invalid /Game package: ${name}`);
  const dir = dirname(relative(name));
  const base = basename(name);
  const folder = join(content, dir);
  if (!existsSync(folder)) return [];
  const parts = readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isFile() && entry.name.startsWith(`${base}.`)).map(entry => entry.name);
  return parts.some(file => file === `${base}.uasset` || file === `${base}.umap`) ? parts.map(file => join(dir, file)) : [];
}

function retainedClosure(db, pack, directory, picked) {
  const { packages } = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
  const content = join(directory, 'Content');
  const catalog = catalogPackages(db, pack);
  const { found, missing } = closure(picked.map(packageOf), name => {
    const parts = packageFiles(content, name);
    if (!parts.length) return;
    // For picks not in the staged graph, trust the current catalog graph only if the files match its sizes.
    const entry = packages[name] ?? catalog(name);
    const bytes = parts.filter(file => /\.(?:uasset|umap|ubulk|uexp|uptnl)$/.test(file))
      .reduce((sum, file) => sum + lstatSync(join(content, file)).size, 0);
    if (entry?.bytes === bytes) return entry;
  });
  return missing.length ? null : found;
}

async function copyFiles(files, from, to, signal) {
  const dirs = new Set(files.map(file => dirname(join(to, file))));
  await Promise.all([...dirs].map(dir => mkdir(dir, { recursive: true })));
  const queue = files.values();
  await Promise.all(Array.from({ length: Math.min(16, files.length) }, async () => {
    for (const file of queue) {
      signal?.throwIfAborted();
      await copyFile(join(from, file), join(to, file), constants.COPYFILE_EXCL);
    }
  }));
  signal?.throwIfAborted();
}

async function pruneStaleFetchWorkspaces(scratch, { maxAgeMs = 24 * 3600_000 } = {}) {
  if (!existsSync(scratch)) return;
  const cutoff = Date.now() - maxAgeMs;
  for (const entry of readdirSync(scratch, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('fetch-') || entry.name === 'fetch-cache') continue;
    const dir = join(scratch, entry.name);
    try {
      if (statSync(dir).mtimeMs < cutoff) await rm(dir, { recursive: true, force: true });
    } catch { /* best-effort cleanup of stale failed fetch workspaces */ }
  }
}

async function copyPacks(plan, { db, worker, scratch, cache, signal, onProgress, onPhase, bundled, limits, minFreeGib }) {
  await pruneStaleFetchWorkspaces(scratch);
  const copied = [];
  const roots = new Set();
  for (const { pack, title, fabUrl, engineVersion, picked, downloadBytes } of plan.packs) {
    signal?.throwIfAborted();
    const workspace = mkdtempSync(join(scratch, `fetch-${fabId.test(pack) ? pack : 'pack'}-`));
    const manifest = join(workspace, 'manifest.json');
    const label = title ?? pack;
    const phase = (name, details) => onPhase?.(name, { pack, title: label, ...details });
    const log = line => onProgress?.(`${label}: ${line}`);
    const onLine = line => {
      let next;
      if (line.startsWith('status: downloading')) {
        next = 'downloading';
        phase(next, { totalBytes: downloadBytes });
      }
      if (line === 'status: reading dependencies' || line === 'status: scanning Unreal asset registry') {
        next = line === 'status: reading dependencies' ? 'dependencies' : 'exporting';
        phase(next);
      }
      if (line.startsWith('transfer: ')) {
        const [, bytes, bytesPerSecond] = /^transfer: (\d+) (\d+)$/.exec(line) ?? [];
        if (bytes !== undefined) {
          next = 'downloading';
          phase(next, { bytes: Number(bytes), bytesPerSecond: Number(bytesPerSecond), totalBytes: downloadBytes });
        }
      }
      if (/^(progress|status): /.test(line)) log(line.replace(/^\w+: /, ''));
      return next;
    };
    const workerOptions = { signal, onLine, bundled, limits };
    let moveWorkspace = workspace;
    try {
      const revision = fabId.test(pack) ? packRevision(db, pack) : null;
      const queuedEngine = revision?.split(':').at(-1);
      const canRetain = revision && (!queuedEngine || queuedEngine === engineVersion);
      discardRetainedPack(db, scratch, pack, { staleOnly: true });
      const kept = revision && retainedPack(db, scratch, pack);
      let found = kept && retainedClosure(db, pack, kept, picked);
      let content = join(found ? kept : workspace, 'Content');
      let packages;
      const reused = Boolean(found);
      if (reused) log('using cached staging files');
      else {
        if (plan.download) {
          mkdirSync(cache, { recursive: true });
          checkSpace({ scratch, cache, minFree: minFreeGib * 1024 ** 3 }, downloadBytes ?? 0);
        }
        phase('starting');
        log('staging');
        const request = { listingId: pack, title, fabUrl, engineVersion, workspace, cacheRoot: cache, manifest, purpose: 'fetch' };
        if (plan.download && bundled) {
          // Large packs exceed Windows command-line limits; hand the bundled worker the picks on disk.
          writeFileSync(join(workspace, 'fetch-picks.json'), JSON.stringify(picked));
          request.picksOnDisk = true;
        } else request.picked = picked;
        await stageFetch(worker, request, workerOptions);
        ({ packages = {} } = JSON.parse(readFileSync(manifest, 'utf8')));
        const fresh = closure(picked.map(packageOf), name => packages[name]);
        if (fresh.missing.length) throw new Error(`${pack}: the staged pack lacks ${fresh.missing.join(', ')}`);
        found = fresh.found;
      }
      const filesFor = names => names.flatMap(name => {
        const parts = packageFiles(content, name);
        if (!parts.length) throw new Error(`${pack}: no files for ${name}`);
        return parts;
      });
      if (plan.download) {
        filesFor([...found.keys()]);
        signal?.throwIfAborted();
        if (!canRetain || packRevision(db, pack) !== revision) throw new Error('The pack changed while staging; try again');
        phase('retaining');
        const path = reused ? kept : retainPack(db, scratch, pack, workspace, packages);
        if (reused) touchRetainedPack(path);
        setPackPreference(db, { pack, key: 'keep', value: plan.download.keep });
        await rm(workspace, { recursive: true });
        return { pack, path, pinned: plan.download.keep, reused };
      }
      const names = [...found.keys()].map(name => placed(name, plan.packsFolder));
      if (plan.packsFolder) {
        // Only the editor can move packages: each one stores the paths of those it uses, which a plain copy would break.
        phase('moving', { folder: plan.packsFolder });
        log(`moving ${found.size} packages into ${plan.packsFolder}`);
        if (reused || canRetain) {
          // Relocation rewrites package references. Keep the cached originals untouched.
          if (packages) moveWorkspace = mkdtempSync(join(workspace, 'move-'));
          const from = content;
          const originals = filesFor([...found.keys()]);
          content = join(moveWorkspace, 'Content');
          await copyFiles(originals, from, content, signal);
        }
        await stageFetch(worker, { workspace: moveWorkspace, cacheRoot: cache, move: Object.fromEntries([...found.keys()].map((name, i) => [name, names[i]])) },
          workerOptions);
      }
      // An earlier pack of this fetch may have brought the same package.
      const wanted = plan.keepExisting ? names.filter(name => !inContent(plan.content, name)) : names;
      const files = filesFor(wanted);
      phase('copying', { files: files.length });
      log(`copying ${files.length} files`);
      for (const name of names) {
        const folders = relative(name).split('/');
        roots.add(folders.length === 1 ? '/Game' : `/Game/${folders[0]}`);
      }
      const copyDeadline = new AbortController();
      const timer = setTimeout(() => copyDeadline.abort(new Error(`${stalled('copying', limits.copying).message}; some files may already be in the project`)), limits.copying).unref();
      try { await copyFiles(files, content, plan.content, copyDeadline.signal); }
      finally { clearTimeout(timer); }
      let keptAt = null;
      try {
        if (reused) touchRetainedPack(keptAt = kept);
        else if (canRetain && packRevision(db, pack) === revision) keptAt = retainPack(db, scratch, pack, workspace, packages);
      } catch (error) { log(`files were copied but the fetch cache could not be updated: ${error.message}`); }
      await rm(workspace, { recursive: true });
      copied.push({ pack, assets: picked, packages: wanted.length, files: files.length, kept: keptAt });
    } catch (error) {
      if (plan.download) {
        await rm(workspace, { recursive: true });
        throw error;
      }
      throw Object.assign(new Error(`${error.message}; workspace kept at ${moveWorkspace}`, { cause: error }), { workspace: moveWorkspace });
    }
  }
  signal?.throwIfAborted();
  onPhase?.('rescanning');
  const updated = await updateEditor(plan, roots);
  if (updated.warning) onProgress?.(updated.warning);
  return { project: plan.project, copied, ...updated };
}
