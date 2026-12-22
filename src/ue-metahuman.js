import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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
  const candidates = [
    process.env.ASSET_BROWSER_METAHUMAN_MOTION_FBX,
    'D:/Supplydrop/Motion/runs/M07/cm/Take17.fbx',
  ].filter(Boolean).map(nativePath);
  return candidates.find(path => /\.fbx$/i.test(path) && existsSync(path)) ?? null;
}

export const metahumanOptions = () => ({
  presets: metahumanPresets,
  hairs: metahumanHairs,
  hairColors: metahumanHairColors,
  hasMotionClip: Boolean(findMotionClip()),
});

const hairSet = new Set(rawHairIds);
const ueScript = fileURLToPath(new URL('../mesh/ue_metahuman.py', import.meta.url));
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
    process.env.ASSET_BROWSER_UNREAL_EXE,
    'D:/games/Epic Games/UE_5.9/Engine/Binaries/Win64/UnrealEditor.exe',
    'C:/Program Files/Epic Games/UE_5.9/Engine/Binaries/Win64/UnrealEditor.exe',
  ].filter(Boolean).map(nativePath);
  return candidates.find(path => /UnrealEditor\.exe$/i.test(path) && existsSync(path)) ?? null;
}

function ensurePreviewProject(scratchRoot) {
  const configured = process.env.ASSET_BROWSER_METAHUMAN_PROJECT;
  if (configured) {
    const target = nativePath(configured);
    if (!existsSync(target)) throw new Error(`No Unreal project at ${configured}`);
    return target;
  }
  const projectDir = join(scratchRoot, 'MetaHumanPreview');
  const uproject = join(projectDir, 'MetaHumanPreview.uproject');
  if (!existsSync(uproject)) {
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(uproject, JSON.stringify({
      FileVersion: 3,
      EngineAssociation: '5.9',
      Category: '',
      Description: 'Asset Browser UE 5.9 MetaHuman preview project',
      Plugins: minimalPlugins.map(Name => ({ Name, Enabled: true })),
    }, null, 2));
  }
  return uproject;
}

export async function renderMetahumanPreview({ fbx, handsFbx, textures = {}, preset, hair, hairColor, motion = false, outDir, characterName, signal }) {
  const editor = findUnrealEditor();
  if (!editor) throw new Error('Set ASSET_BROWSER_UNREAL_EXE to UE 5.9 UnrealEditor.exe');
  const motionClip = motion ? findMotionClip() : null;
  if (motion && !motionClip) throw new Error('Set ASSET_BROWSER_METAHUMAN_MOTION_FBX to a UE5 Manny FBX animation clip');
  mkdirSync(outDir, { recursive: true });

  const scratchRoot = process.env.ASSET_BROWSER_UE_SCRATCH
    ? nativePath(process.env.ASSET_BROWSER_UE_SCRATCH)
    : existsSync(nativePath('D:/')) ? nativePath('D:/Supplydrop/Motion/runs/humans/ue-preview-cache') : dirname(outDir);
  const tmpDir = join(scratchRoot, 'tmp');
  const ddcDir = join(scratchRoot, 'ddc');
  mkdirSync(tmpDir, { recursive: true });
  mkdirSync(ddcDir, { recursive: true });

  const uproject = ensurePreviewProject(scratchRoot);
  const winTextures = Object.fromEntries(
    Object.entries(textures).filter(([, p]) => p && existsSync(p)).map(([k, p]) => [k, windowsPath(p)])
  );
  const configPath = join(outDir, 'ue_metahuman_config.json');
  const logPath = join(outDir, 'ue_metahuman.log');
  writeFileSync(configPath, JSON.stringify({
    character_name: characterName || `MH_${preset}`,
    preset,
    hair,
    hair_color: hairColor,
    garment_fbx: windowsPath(fbx),
    hands_fbx: handsFbx && existsSync(handsFbx) ? windowsPath(handsFbx) : null,
    garment_textures: winTextures,
    motion_fbx: motionClip ? windowsPath(motionClip) : null,
    hide_default_clothing: true,
    out_dir: windowsPath(outDir),
  }, null, 2));

  const winEditor = windowsPath(editor);
  const winProject = windowsPath(uproject);
  const winScript = windowsPath(ueScript).replaceAll('\\', '/');
  const winConfig = windowsPath(configPath);
  const winLog = windowsPath(logPath);
  const winTmp = windowsPath(tmpDir);
  const winDdc = windowsPath(ddcDir);

  await new Promise((resolveRun, rejectRun) => {
    let child;
    if (windows) {
      child = spawn(winEditor, [
        winProject, '-unattended', '-nop4', '-nosplash',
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
        `"${winEditor}" "${winProject}" -unattended -nop4 -nosplash -ExecCmds="py ${winScript}" -abslog="${winLog}"`,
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
      if (code !== 0 && !existsSync(join(outDir, 'summary.json'))) {
        return rejectRun(new Error(`Unreal MetaHuman preview failed (exit ${code}): ${stderr.trim() || `see ${logPath}`}`));
      }
      resolveRun();
    });
  });

  const summaryPath = join(outDir, 'summary.json');
  if (!existsSync(summaryPath)) throw new Error(`Unreal finished without writing summary.json (see ${logPath})`);
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
  if (summary.status !== 'ok') throw new Error(summary.error || 'Unreal MetaHuman preview failed');

  const views = {};
  for (const view of metahumanPreviewViews) {
    const file = join(outDir, `${view}.png`);
    if (existsSync(file)) views[view] = file;
  }
  if (!Object.keys(views).length) throw new Error('Unreal produced no MetaHuman render images');
  return { preset, hair, hairColor, motion: Boolean(motion), seconds: summary.total_seconds, views };
}
