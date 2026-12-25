import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { nativePath } from './windows.js';

const exec = promisify(execFile);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = file => digest(readFileSync(file));
const json = file => JSON.parse(readFileSync(file, 'utf8'));

function directory(root, path) {
  for (const part of path.split('/')) {
    root = join(root, part);
    const stat = lstatSync(root, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error(`Not a regular directory: ${root}`);
  }
  return root;
}

function packages(folder) {
  if (!lstatSync(folder).isDirectory()) throw new Error('Invalid generated folder');
  const files = readdirSync(folder, { withFileTypes: true });
  // A mesh, its material and three to six textures. Until December 2026 each had a parent material of its own too.
  if (files.length < 5 || files.length > 9 || files.some(f => !f.isFile() || !/^[\w-]+\.uasset$/.test(f.name))) throw new Error('Unexpected generated package set');
  return Object.fromEntries(files.map(f => [f.name, hash(join(folder, f.name))]));
}

function verify(folder, receipt) {
  const found = packages(folder);
  if (Object.keys(receipt.packages).length !== Object.keys(found).length || Object.keys(found).some(name => found[name] !== receipt.packages[name])) {
    throw new Error('Imported packages changed. Keeping the project untouched.');
  }
}

function paths(project, item) {
  const root = dirname(project);
  const store = directory(root, 'Saved/Supplydrop/Imports');
  const id = digest(item.to);
  return { store, receipt: join(store, id + '.json'), pending: join(store, id + '.pending'),
    folder: directory(root, 'Content/' + item.to.slice(6)) };
}

// The approval pins both the installed baseline and the exact export, even across a queue wait.
export function reviewUpdate(project, item) {
  const { receipt, pending, folder } = paths(project, item);
  if (existsSync(pending)) {
    if (!lstatSync(pending).isDirectory()) throw new Error('Unexpected update journal');
    return { token: digest('recover:' + project + item.to + hash(join(pending, 'delivery.json'))), recover: true };
  }
  if (!existsSync(receipt)) throw new Error('No import baseline. Existing folders cannot be adopted.');
  const bytes = readFileSync(receipt);
  const old = JSON.parse(bytes);
  if (![1, 2].includes(old.version) || old.to !== item.to || old.kind !== item.kind || !item.masterId || old.masterId !== item.masterId
      || !/^[\w-]+$/.test(old.mesh) || !/^M_[\w-]+$/.test(old.slot) || typeof old.nanite !== 'boolean'
      || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error('No matching generated import baseline');
  if (old.skeleton !== item.skeleton || (old.postProcess ?? undefined) !== item.postProcess) throw new Error('Character rig settings changed. Cannot update safely.');
  verify(folder, old);
  if (old.sha256 === item.sha256) throw new Error('This delivery is already installed.');
  return { token: digest(JSON.stringify([project, digest(bytes), item.sha256, item.skeleton, item.postProcess])), nanite: old.nanite };
}

// The receipt rename is the commit point. Before that, restore only files we installed ourselves.
export function recoverUpdate({ pending, folder, receipt }) {
  const next = json(join(pending, 'delivery.json'));
  const current = json(receipt);
  const previous = join(pending, 'previous');
  if (current.to !== next.to || current.masterId !== next.masterId || current.kind !== next.kind) throw new Error('Update journal does not match this import');
  if (current.sha256 === next.sha256 || !existsSync(previous)) verify(folder, current);
  else {
    if (existsSync(folder)) {
      verify(previous, current);
      verify(folder, next);
      renameSync(folder, join(pending, 'rejected'));
    }
    // If the original changed during the rename, put it back intact, not in limbo.
    if (!lstatSync(previous).isDirectory()) throw new Error('Invalid rollback directory');
    renameSync(previous, folder);
  }
  const done = mkdtempSync(pending + '-done-');
  renameSync(pending, join(done, 'journal'));
  rmSync(done, { recursive: true, force: true });
}

export function publishUpdate(locations, staged, next) {
  const { pending, folder, receipt } = locations;
  verify(staged, next);
  const ready = join(dirname(staged), 'ready');
  mkdirSync(ready);
  writeFileSync(join(ready, 'delivery.json'), JSON.stringify(next));
  copyFileSync(join(ready, 'delivery.json'), join(ready, 'commit'));
  renameSync(ready, pending);
  try {
    renameSync(folder, join(pending, 'previous'));
    verify(join(pending, 'previous'), json(receipt));
    renameSync(staged, folder);
    verify(folder, next);
    renameSync(join(pending, 'commit'), receipt);
  } finally {
    recoverUpdate(locations);
  }
}

async function requireClosed(project) {
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference='Stop'; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter "Name LIKE 'UnrealEditor%.exe'" | Select-Object -ExpandProperty CommandLine)`], { timeout: 15000 });
  const name = basename(project).toLowerCase();
  if (JSON.parse(stdout).some(line => !line || !/\.uproject/i.test(line) || line.toLowerCase().includes(name))) {
    throw new Error(`Close ${basename(project)} and any unidentified Unreal editors before updating`);
  }
}

// Copy the configured mannequin subtree only, never mount the real project in the worker.
function copyRig(project, scratch, item) {
  const parts = item.skeleton.split('/').slice(2, -1);
  while (parts.length && item.postProcess && !item.postProcess.startsWith('/Game/' + parts.join('/') + '/')) parts.pop();
  if (parts.length < 2) throw new Error('The skeleton and post-process need a dedicated shared rig directory');
  const path = 'Content/' + parts.join('/');
  const source = directory(dirname(project), path);
  let bytes = 0;
  function copy(from, to) {
    mkdirSync(to, { recursive: true });
    for (const file of readdirSync(from, { withFileTypes: true })) {
      const input = join(from, file.name), output = join(to, file.name);
      if (file.isDirectory()) copy(input, output);
      else if (file.isFile() && /\.(uasset|ubulk|uexp)$/i.test(file.name)) {
        bytes += lstatSync(input).size;
        if (bytes > 1024 ** 3) throw new Error('Rig staging exceeds 1 GiB');
        copyFileSync(input, output);
      }
    }
  }
  copy(source, join(scratch, path));
}

async function stage(project, item, old, scratch, windowsPath, signal) {
  const editor = nativePath(process.env.SUPPLYDROP_UNREAL_EXE || '');
  if (!/UnrealEditor\.exe$/i.test(editor)) throw new Error('Set SUPPLYDROP_UNREAL_EXE to UnrealEditor.exe');
  const exe = join(dirname(editor), 'UnrealEditor-Cmd.exe');
  const file = join(scratch, 'Delivery.uproject');
  writeFileSync(file, JSON.stringify({ FileVersion: 3, EngineAssociation: '5.9', Plugins: ['PythonScriptPlugin', 'EditorScriptingUtilities'].map(Name => ({ Name, Enabled: true })) }));
  mkdirSync(join(scratch, 'Content'));
  if (item.kind === 'skeletal-mesh') copyRig(project, scratch, item);
  // The project keeps its own shared material, or gets the one made here.
  const shared = join('Content', `${item.material.slice(6)}.uasset`);
  const installed = join(dirname(project), shared);
  mkdirSync(dirname(join(scratch, shared)), { recursive: true });
  if (existsSync(installed)) copyFileSync(installed, join(scratch, shared));
  const fbx = join(scratch, basename(nativePath(item.fbx)));
  copyFileSync(nativePath(item.fbx), fbx);
  if (hash(fbx) !== item.sha256) throw new Error('FBX changed since approval');
  const request = { fbx: windowsPath(fbx), to: item.to, kind: item.kind, skeleton: item.skeleton, postProcess: item.postProcess, sha256: item.sha256, material: item.material, glow: item.glow, glass: item.glass, sockets: item.sockets };
  writeFileSync(join(scratch, 'request.json'), JSON.stringify([request, old]));
  const source = ['import_generated', 'update_generated'].map(name => readFileSync(new URL(`../unreal/${name}.py`, import.meta.url), 'utf8')).join('\n');
  async function run(action) {
    const script = join(scratch, action + '.py');
    writeFileSync(script, source);
    try {
      await exec(exe, [windowsPath(file), '-run=pythonscript', '-script=' + windowsPath(script), '-AllowCommandletRendering', '-nosound', '-unattended', '-nop4', '-nosplash', '-stdout'], { signal, timeout: 600000, maxBuffer: 32 << 20 });
    } catch (error) {
      signal?.throwIfAborted();
      throw new Error(`Unreal ${action} failed: ${error.stdout?.split('\n').filter(line => line.includes('LogPython: Error')).at(-1) || error.code}`);
    }
    return json(join(scratch, action + '.json'));
  }
  const warnings = await run('stage');
  const staged = directory(scratch, 'Content/' + item.to.slice(6));
  await run('check');
  const files = packages(staged);
  const gone = Object.keys(old.packages).filter(name => !files[name]).map(name => name.replace('.uasset', ''));
  if (gone.length) warnings.push(`It now uses the shared material ${item.material}. These are gone, so check anything else that used them: ${gone.join(', ')}.`);
  return { staged, next: { ...old, version: 2, sha256: item.sha256, packages: files }, warnings, shared: { from: join(scratch, shared), to: installed } };
}

export async function updateGenerated(plan, options, windowsPath) {
  const [item] = plan.generated;
  const locations = paths(plan.project, item);
  const { store, receipt } = locations;
  const lock = new DatabaseSync(join(store, 'update.sqlite'));
  let scratch;
  try {
    lock.exec('BEGIN IMMEDIATE');
    const approved = () => {
      const review = reviewUpdate(plan.project, item);
      if (review.token !== plan.update) throw new Error('Update changed. Review the project and export again.');
      return review;
    };
    options.onPhase?.('importing', { files: 1 });
    await requireClosed(plan.project);
    if (approved().recover) {
      recoverUpdate(locations);
      return { project: plan.project, copied: [], warning: 'Recovered the interrupted update. Review the delivery again.' };
    }
    scratch = mkdtempSync(join(store, 'stage-'));
    const old = json(receipt);
    const result = await stage(plan.project, item, old, scratch, windowsPath, options.signal);
    await requireClosed(plan.project);
    options.signal?.throwIfAborted();
    approved();
    if (!existsSync(result.shared.to)) copyFileSync(result.shared.from, result.shared.to);
    publishUpdate(locations, result.staged, result.next);
    return { project: plan.project, copied: [], imported: [{ to: item.to, nanite: old.nanite, warnings: result.warnings }], warning: result.warnings.join('\n') };
  } finally {
    lock.close();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}
