import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { access, readFile, readdir, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { agentReady } from './labelers.js';
import { nativePath } from './windows.js';

const exec = promisify(execFile);
const windows = process.platform === 'win32';
// The Windows side of a WSL run too.
const wsl = !windows && existsSync('/mnt/c/Windows');

// The agents that can describe assets and check what was made, with what each asks for small jobs and for the rest. Pi
// reaches many providers, so there the person names the models.
export const agents = [
  { id: 'codex', label: 'Codex', small: 'gpt-6-luna', smart: 'gpt-6.2-sol', url: 'https://developers.openai.com/codex/cli' },
  { id: 'claude', label: 'Claude Code', small: 'claude-haiku-5-5', smart: 'claude-sonnet-5-5', url: 'https://claude.com/claude-code' },
  { id: 'pi', label: 'Pi', small: '', smart: '', url: 'https://pi.dev' },
];

export const appVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

async function graphicsCard() {
  try {
    const { stdout } = await exec('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { timeout: 10_000, windowsHide: true });
    const [name, megabytes] = stdout.split('\n')[0].split(', ');
    return { name: name.replace(/^NVIDIA (GeForce )?/, ''), gigabytes: Math.round(Number(megabytes) / 1024) };
  } catch { return null; }
}

async function drives() {
  const roots = windows ? [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => `${letter}:\\`)
    : wsl ? (await readdir('/mnt').catch(() => [])).filter(name => /^[a-z]$/.test(name)).map(name => `/mnt/${name}`) : [homedir()];
  const found = await Promise.all(roots.map(async path => {
    try {
      // A network drive is a poor place for models and Unreal projects.
      if (windows && realpathSync.native(path).startsWith('\\\\')) return null;
      const { bavail, bsize } = await statfs(path);
      return { path, free: bavail * bsize };
    } catch { return null; }
  }));
  return found.filter(Boolean).sort((a, b) => b.free - a.free);
}

const editorOf = folder => join(folder, 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe');
const versionOf = async editor => {
  try {
    const { MajorVersion, MinorVersion } = JSON.parse(await readFile(join(editor, '..', '..', '..', 'Build', 'Build.version'), 'utf8'));
    return `${MajorVersion}.${MinorVersion}`;
  } catch { return null; }
};
const foldersIn = path => { try { return readdirSync(path); } catch { return []; } };
const foldersInAsync = path => readdir(path).catch(() => []);
const pathExists = path => access(path).then(() => true, () => false);

// The launcher's own list, and folders called Epic Games on any drive, at its root or one level down: the list can be gone.
async function unrealEditors(roots) {
  const listed = [];
  try {
    const file = nativePath('C:\\ProgramData\\Epic\\UnrealEngineLauncher\\LauncherInstalled.dat');
    for (const { AppName, InstallLocation } of JSON.parse(await readFile(file, 'utf8')).InstallationList) if (/^UE_/.test(AppName)) listed.push(nativePath(InstallLocation));
  } catch { /* nothing was installed with the launcher */ }
  const rootSubfolders = await Promise.all(roots.map(async root => [root, ...(await foldersInAsync(root)).map(name => join(root, name))]));
  const places = rootSubfolders.flat().map(folder => join(folder, 'Epic Games'));
  const placeEntries = await Promise.all(places.map(async place => (await foldersInAsync(place)).filter(name => /^UE_/.test(name)).map(name => join(place, name))));
  const candidates = [...new Set([...listed, ...placeEntries.flat()].map(editorOf))];
  const found = (await Promise.all(candidates.map(async path => await pathExists(path) ? { path, version: await versionOf(path) } : null))).filter(Boolean);
  return found.sort((a, b) => (b.version ?? '').localeCompare(a.version ?? '', undefined, { numeric: true }));
}

const starts = (command, args) => exec(command, args, { timeout: 10_000, windowsHide: true }).then(() => true, () => false);

// Everything big goes in one folder the person chooses, a folder for each kind.
const inStorage = { cache: 'Fab packs', scratch: 'Unreal work' };
const modelsFolder = 'Models';

/** The one folder both of Unreal's are in, or null when the settings file has them anywhere else. */
export function storageOf(config) {
  const folder = config.cache && dirname(config.cache);
  return folder && Object.entries(inStorage).every(([key, name]) => config[key] === join(folder, name)) ? folder : null;
}

// Where things go unless the person says otherwise: next to what is there already, on Unreal's drive, or else on the
// emptiest one.
function suggestedStorage(config, disks, unreal) {
  const chosen = storageOf(config) ?? (!wsl && config.meshModels && basename(config.meshModels) === modelsFolder ? dirname(config.meshModels) : null);
  const drive = disks.find(({ path, free }) => free > 50e9 && unreal[0]?.path.startsWith(path)) ?? disks[0];
  return chosen ?? join(drive?.path ?? homedir(), 'Supplydrop');
}

/** What of this computer the app can use. */
export async function computer(config) {
  const [card, disks, media, ...ready] = await Promise.all([graphicsCard(), drives(), starts('ffmpeg', ['-version']), ...agents.map(({ id }) => agentReady(id))]);
  const unreal = await unrealEditors(disks.map(({ path }) => path));
  const storage = suggestedStorage(config, disks, unreal);
  return { card, drives: disks, ffmpeg: media, huggingFace: Boolean(process.env.HF_TOKEN) || existsSync(huggingFaceToken()),
    // WSL reads models from a Windows drive several times slower.
    suggested: { storage, meshModels: join(wsl ? join(homedir(), 'Supplydrop') : storage, modelsFolder) }, unreal, agents: agents.map((agent, i) => ({ ...agent, ...ready[i] })) };
}

// Where Hugging Face's own tools keep the sign-in, which mesh/install.py reads too.
const huggingFaceToken = () => join(process.env.HF_HOME || join(homedir(), '.cache', 'huggingface'), 'token');

export async function signInToHuggingFace(token) {
  if (typeof token !== 'string' || !/^hf_\w+$/.test(token.trim())) throw new Error('A token starts with hf_');
  const answer = await fetch('https://huggingface.co/api/whoami-v2', { headers: { Authorization: `Bearer ${token.trim()}` } })
    .catch(() => { throw new Error('Could not reach Hugging Face'); });
  if (!answer.ok) throw new Error(answer.status === 401 ? 'Hugging Face does not know this token' : `Hugging Face answered ${answer.status}`);
  mkdirSync(dirname(huggingFaceToken()), { recursive: true });
  writeFileSync(huggingFaceToken(), token.trim(), { mode: 0o600 });
}

/** Asks for a folder in the system's own window. */
export async function pickFolder() {
  try {
    if (!windows && !wsl) {
      const { stdout } = await exec('zenity', ['--file-selection', '--directory']).catch(error => {
        if (error.code === 1) return { stdout: '' };
        throw error;
      });
      return stdout.replace(/\n$/, '') || null;
    }
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-STA', '-Command', `
      $ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      Add-Type -AssemblyName System.Windows.Forms
      $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
      if ($dialog.ShowDialog((New-Object System.Windows.Forms.Form -Property @{ TopMost = $true })) -eq 'OK') { $dialog.SelectedPath }`], { windowsHide: true });
    const folder = stdout.replace(/[\r\n]+$/, '');
    return folder ? nativePath(folder) : null;
  } catch { throw new Error('Could not open the folder picker. Enter a path instead'); }
}

/** Shows a folder in Explorer, which exits with an error even when it worked. */
export function showFolder(path) {
  if (!windows) throw new Error('Opening folders only works in the Windows app');
  spawn('explorer.exe', [path], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

const single = value => typeof value === 'string' && value.trim() ? nativePath(value.trim()) : null;

function unrealEditor(value) {
  const path = single(value);
  const editor = path && (/\.exe$/i.test(path) ? path : editorOf(path));
  if (editor && !existsSync(editor)) throw new Error(`No Unreal Engine in ${path}. Choose the folder with its version, like UE_5.9`);
  return editor;
}

function unrealProject(value) {
  const path = single(value);
  if (!path || /\.uproject$/i.test(path)) return path;
  const name = foldersIn(path).find(name => /\.uproject$/i.test(name));
  if (!name) throw new Error(`No Unreal project in ${path}`);
  return join(path, name);
}

function ownFolder(value) {
  const path = single(value);
  // Found out now rather than in the middle of a download.
  if (path) mkdirSync(path, { recursive: true });
  return path;
}

// The settings the page can change, and what makes a valid one from what it sent. An empty one is taken out.
const editable = { unrealExe: unrealEditor, metahumanProject: unrealProject, scratch: ownFolder, cache: ownFolder, meshModels: ownFolder,
  vision: value => value, llms: value => value, limits: value => value, editors: value => value };

export const shownSettings = config => Object.fromEntries(Object.keys(editable).filter(key => key in config).map(key => [key, config[key]]));

export function editedSettings({ storage, ...changes }) {
  if (storage !== undefined) {
    for (const [key, name] of Object.entries(inStorage)) changes[key] = storage && join(single(storage), name);
  }
  return Object.fromEntries(Object.entries(changes).map(([key, value]) => {
    if (!Object.hasOwn(editable, key)) throw new Error(`Unknown setting ${key}`);
    return [key, editable[key](value)];
  }));
}
