import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativePath } from './windows.js';

export const metahumanPresets = [
  'Ada', 'Aera', 'Aoi', 'Asha', 'Bo', 'Bruce', 'Cameron', 'Celeste', 'Dominic',
  'Etta', 'Grace', 'Isaiah', 'Jelena', 'Jorge', 'Kelvin', 'Lani', 'Lorenzo',
  'Mateo', 'Mikel', 'Omari', 'Orlando', 'Sook-ja', 'Sunita', 'Trey', 'Tuya',
  'Victor', 'Vivian', 'Walter', 'Zuri',
];

const rawHairIds = [
  'WI_Hair_L_AfroCurly', 'WI_Hair_L_MessyClumps', 'WI_Hair_L_Straight', 'WI_Hair_L_StraightBangs',
  'WI_Hair_M_BobBangs', 'WI_Hair_M_BobCurly', 'WI_Hair_M_BobMessy', 'WI_Hair_M_BobSlick',
  'WI_Hair_M_BobStraight', 'WI_Hair_M_FauxMohawk', 'WI_Hair_M_Layered', 'WI_Hair_M_Mohawk',
  'WI_Hair_M_SideSweptFringe', 'WI_Hair_M_TwistedBraids',
  'WI_Hair_S_360Waves', 'WI_Hair_S_AfroFade', 'WI_Hair_S_BaldingStubble', 'WI_Hair_S_BobLayered',
  'WI_Hair_S_BrushCut', 'WI_Hair_S_BuzzCut', 'WI_Hair_S_Casual', 'WI_Hair_S_Clean',
  'WI_Hair_S_Coil', 'WI_Hair_S_CoilBuzzCut', 'WI_Hair_S_Cornrows', 'WI_Hair_S_CurlyFade',
  'WI_Hair_S_HairLoss', 'WI_Hair_S_LowPonytail', 'WI_Hair_S_Messy', 'WI_Hair_S_Pixie',
  'WI_Hair_S_PulledBack', 'WI_Hair_S_RecedeMessy', 'WI_Hair_S_SideSweptFringe',
  'WI_Hair_S_SlickBack', 'WI_Hair_S_SweptUp', 'WI_Hair_S_Updo', 'WI_Hair_S_UpdoBraids',
  'WI_Hair_S_UpdoBuns',
];

const lengthLabels = { L: 'Long', M: 'Medium', S: 'Short' };
const hairLabel = id => {
  const [, , len, style] = id.split('_');
  const words = style.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return `${lengthLabels[len] ?? len} ${words}`;
};

export const metahumanHairs = rawHairIds.map(id => ({ id, label: hairLabel(id) }));
export const metahumanHairColors = ['platinum', 'blonde', 'strawberry', 'red', 'brunette', 'black'];
export const metahumanStaticViews = ['full_front', 'full_34', 'head_front', 'head_34'];
export const metahumanMotionViews = ['motion_0', 'motion_1', 'motion_2', 'motion_3'];
export const metahumanPreviewViews = [...metahumanStaticViews, ...metahumanMotionViews];

export function findMotionClip() {
  const clip = nativePath(process.env.SUPPLYDROP_METAHUMAN_MOTION_FBX ?? '');
  return /\.fbx$/i.test(clip) && existsSync(clip) ? clip : null;
}

export const metahumanOptions = () => ({
  presets: metahumanPresets,
  hairs: metahumanHairs,
  hairColors: metahumanHairColors,
  hasMotionClip: Boolean(findMotionClip()),
});

const hairSet = new Set(rawHairIds);
const script = name => fileURLToPath(new URL(`../mesh/${name}`, import.meta.url));
const windows = process.platform === 'win32';

const minimalPlugins = [
  'MetaHumanCharacter', 'MetaHuman', 'MetaHumanSDK', 'PythonScriptPlugin',
  'EditorScriptingUtilities', 'RigLogic', 'HairStrands', 'IKRig', 'ControlRig',
  'ChaosClothAsset', 'ChaosOutfitAsset', 'GeometryScripting', 'MeshModelingToolset',
];

export function validateMetahumanOptions({ preset = 'Celeste', hair = '', hairColor = '', motion = false } = {}) {
  if (!metahumanPresets.includes(preset)) throw new Error(`Choose a MetaHuman preset: ${metahumanPresets.join(', ')}`);
  const cleanHair = hair || null;
  if (cleanHair && !hairSet.has(cleanHair)) throw new Error(`Unknown MetaHuman hairstyle: ${cleanHair}`);
  const cleanColor = hairColor || null;
  if (cleanColor && !metahumanHairColors.includes(cleanColor)) throw new Error(`Choose a hair color: ${metahumanHairColors.join(', ')}`);
  return { preset, hair: cleanHair, hairColor: cleanColor, motion: Boolean(motion) };
}

export function windowsPath(filePath) {
  if (windows) return resolve(filePath);
  const abs = resolve(filePath);
  const mnt = /^\/mnt\/([a-z])(\/.*)?$/i.exec(abs);
  if (mnt) return `${mnt[1].toUpperCase()}:${(mnt[2] ?? '/').replaceAll('/', '\\')}`;
  return execFileSync('wslpath', ['-w', abs], { encoding: 'utf8' }).trim();
}

export function findUnrealEditor() {
  const candidates = [
    process.env.SUPPLYDROP_UNREAL_EXE,
    'C:/Program Files/Epic Games/UE_5.9/Engine/Binaries/Win64/UnrealEditor.exe',
  ].filter(Boolean).map(nativePath);
  return candidates.find(path => /UnrealEditor\.exe$/i.test(path) && existsSync(path)) ?? null;
}

function chosenProject() {
  const configured = process.env.SUPPLYDROP_METAHUMAN_PROJECT;
  if (!configured) return null;
  const target = nativePath(configured);
  if (!existsSync(target)) throw new Error(`No Unreal project at ${configured}`);
  return target;
}

function ownProject(scratchRoot) {
  const projectDir = join(scratchRoot, 'MetaHumanPreview');
  const uproject = join(projectDir, 'MetaHumanPreview.uproject');
  if (!existsSync(uproject)) {
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(uproject, JSON.stringify({
      FileVersion: 3,
      EngineAssociation: '5.9',
      Category: '',
      Description: 'Supplydrop UE 5.9 MetaHuman preview project',
      Plugins: minimalPlugins.map(Name => ({ Name, Enabled: true })),
    }, null, 2));
  }
  return uproject;
}

const unrealFolder = scratch => nativePath(process.env.SUPPLYDROP_UE_SCRATCH ?? scratch);

/** Where the head and body outfits are fitted to are kept. */
export const metahumanBase = scratch => join(unrealFolder(scratch), 'base');

/** Has Unreal make the head and body once. They are Epic's, so they come from the person's own engine and aren't shipped. */
export async function ensureMetahumanBase({ scratch, signal, onStart }) {
  const base = metahumanBase(scratch);
  if (existsSync(base)) return;
  onStart();
  const scratchRoot = unrealFolder(scratch);
  const project = ownProject(scratchRoot);
  const outDir = mkdtempSync(join(scratchRoot, 'base-'));
  try {
    await runUnreal('ue_metahuman_base.py', { project, scratchRoot, outDir, signal, flags: ['-nullrhi'] });
    // Only whole exports get the final name.
    renameSync(outDir, base);
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(`Could not get the MetaHuman body from Unreal: ${error.message}`, { cause: error });
  }
}

// Runs one of the mesh/ue_*.py scripts in the editor, and resolves the summary.json it leaves in outDir.
async function runUnreal(scriptName, { project, scratchRoot, outDir, config, flags = [], signal }) {
  const editor = findUnrealEditor();
  if (!editor) throw new Error('MetaHumans need Unreal Engine 5.9. Choose it in Settings under Unreal and Fab');
  signal?.throwIfAborted();
  const tmpDir = join(scratchRoot, 'tmp');
  const ddcDir = join(scratchRoot, 'ddc');
  for (const dir of [outDir, tmpDir, ddcDir]) mkdirSync(dir, { recursive: true });
  const configPath = join(outDir, 'ue_metahuman_config.json');
  const logPath = join(outDir, 'ue_metahuman.log');
  const summaryPath = join(outDir, 'summary.json');
  rmSync(summaryPath, { force: true });
  writeFileSync(configPath, JSON.stringify({ ...config, out_dir: windowsPath(outDir) }, null, 2));

  const winEditor = windowsPath(editor);
  const winProject = windowsPath(project);
  const winScript = windowsPath(script(scriptName)).replaceAll('\\', '/');
  const winConfig = windowsPath(configPath);
  const winLog = windowsPath(logPath);
  const winTmp = windowsPath(tmpDir);
  const winDdc = windowsPath(ddcDir);

  await new Promise((resolveRun, rejectRun) => {
    let child;
    if (windows) {
      child = spawn(winEditor, [
        winProject, '-unattended', '-nop4', '-nosplash', ...flags,
        `-ExecCmds=py ${winScript}`, `-abslog=${winLog}`,
      ], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, TEMP: winTmp, TMP: winTmp, 'UE-LocalDataCachePath': winDdc, UE_METAHUMAN_CONFIG: winConfig },
      });
    } else {
      const batPath = join(outDir, 'run_ue_metahuman.bat');
      writeFileSync(batPath, [
        '@echo off',
        `set TEMP=${winTmp}`,
        `set TMP=${winTmp}`,
        `set UE-LocalDataCachePath=${winDdc}`,
        `set UE_METAHUMAN_CONFIG=${winConfig}`,
        `"${winEditor}" "${winProject}" ${['-unattended', '-nop4', '-nosplash', ...flags].join(' ')} -ExecCmds="py ${winScript}" -abslog="${winLog}"`,
      ].join('\r\n') + '\r\n');
      child = spawn('/mnt/c/Windows/System32/cmd.exe', ['/c', windowsPath(batPath)], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }

    let stderr = '';
    child.stderr?.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    const onAbort = () => {
      try { child.kill(); } catch {}
      rejectRun(new Error('Stopped'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', err => { signal?.removeEventListener('abort', onAbort); rejectRun(err); });
    child.on('close', code => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      if (code !== 0 && !existsSync(summaryPath)) {
        return rejectRun(new Error(`Unreal failed (exit ${code}): ${stderr.trim() || `see ${logPath}`}`));
      }
      resolveRun();
    });
  });

  if (!existsSync(summaryPath)) throw new Error(`Unreal finished without writing summary.json (see ${logPath})`);
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
  if (summary.status !== 'ok') throw new Error(summary.error || 'Unreal failed');
  return summary;
}

export async function renderMetahumanPreview({ fbx, handsFbx, textures = {}, preset, hair, hairColor, motion = false, outDir, scratch, characterName, signal }) {
  const motionClip = motion ? findMotionClip() : null;
  if (motion && !motionClip) throw new Error('Set SUPPLYDROP_METAHUMAN_MOTION_FBX to a UE5 Manny FBX animation clip');
  const scratchRoot = unrealFolder(scratch);
  const winTextures = Object.fromEntries(
    Object.entries(textures).filter(([, p]) => p && existsSync(p)).map(([k, p]) => [k, windowsPath(p)])
  );
  const summary = await runUnreal('ue_metahuman.py', { project: chosenProject() ?? ownProject(scratchRoot), scratchRoot, outDir, signal, config: {
    character_name: characterName || `MH_${preset}`,
    preset,
    hair,
    hair_color: hairColor,
    garment_fbx: windowsPath(fbx),
    hands_fbx: handsFbx && existsSync(handsFbx) ? windowsPath(handsFbx) : null,
    garment_textures: winTextures,
    motion_fbx: motionClip ? windowsPath(motionClip) : null,
    hide_default_clothing: true,
  } });

  const views = {};
  for (const view of metahumanPreviewViews) {
    const file = join(outDir, `${view}.png`);
    if (existsSync(file)) views[view] = file;
  }
  if (!Object.keys(views).length) throw new Error('Unreal produced no MetaHuman render images');
  return { preset, hair, hairColor, motion: Boolean(motion), seconds: summary.total_seconds, views };
}
