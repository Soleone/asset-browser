import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { defaultLlms, parseVision } from './labelers.js';

// The settings file, which the page and people write. Settings that would otherwise be typed on every run, by the flag
// each one fills in.
export const configFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'supplydrop', 'config.json');
export const settingFlags = { db: 'db', port: 'port', stageWorker: 'stage-worker', scratch: 'scratch', cache: 'cache', unrealExe: null, metahumanProject: null, audioModels: null, generatedSounds: null, generatePython: null, meshModels: null,
  vision: 'vision', llms: null, limits: null, editors: 'editors' };

function check(config, file) {
  for (const [key, value] of Object.entries(config)) {
    if (!(key in settingFlags)) throw new Error(`Unknown setting ${key} in ${file}`);
    if (key === 'vision') {
      if (!Array.isArray(value) || !value.length) throw new Error(`vision in ${file} must list lanes like "codex:gpt-6-luna:medium"`);
      value.forEach(parseVision);
    } else if (key === 'llms') {
      for (const [role, specs] of Object.entries(value)) {
        if (!Object.hasOwn(defaultLlms, role) || !Array.isArray(specs) || !specs.length) {
          throw new Error(`llms in ${file} takes ${Object.keys(defaultLlms).join(' and ')}, each a list of models like "claude:claude-haiku-5-5:medium", the first choice first`);
        }
        specs.forEach(parseVision);
      }
    } else if (key === 'limits') {
      for (const [provider, { windows, reserve, parallel, ...rest }] of Object.entries(value)) {
        if (!['codex', 'claude'].includes(provider) || Object.keys(rest).length
          || (windows !== undefined && !(Number.isInteger(windows) && windows >= 1))
          || (reserve !== undefined && !(Number.isInteger(reserve) && reserve >= 0 && reserve < 100))
          || (parallel !== undefined && !(Number.isInteger(parallel) && parallel >= 1 && parallel <= 8))) {
          throw new Error(`limits in ${file} take codex and claude, each with windows (1 or more), reserve (a percent from 0 to 99) and parallel (1 to 8)`);
        }
      }
    } else if (key === 'editors') {
      if (!(Number.isInteger(value) && value >= 1 && value <= 6)) throw new Error(`editors in ${file} must be an integer from 1 to 6`);
    } else if (key === 'port') {
      if (!(Number.isInteger(value) && value >= 0 && value <= 65535)) throw new Error(`port in ${file} must be an integer from 0 to 65535`);
    } else if (typeof value !== 'string' || !isAbsolute(value)) throw new Error(`${key} in ${file} must be an absolute path`);
  }
}

export function readConfig(file) {
  if (!existsSync(file)) return {};
  let config;
  try { config = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { throw new Error(`Could not read ${file}: ${error.message}`); }
  check(config, file);
  return config;
}

/** Changes some settings and keeps the others. null takes one out. */
export function changeConfig(file, changes) {
  const config = Object.fromEntries(Object.entries({ ...readConfig(file), ...changes }).filter(([, value]) => value !== null));
  check(config, file);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, `${JSON.stringify(config, null, 2)}\n`);
  renameSync(`${file}.part`, file);
  return config;
}

// What other modules and the workers read from the environment. One set there by hand wins over the file.
const variables = { unrealExe: 'SUPPLYDROP_UNREAL_EXE', audioModels: 'SUPPLYDROP_AUDIO_MODELS', metahumanProject: 'SUPPLYDROP_METAHUMAN_PROJECT' };
const byHand = new Set(Object.values(variables).filter(name => process.env[name]));

export function applyToEnvironment(config) {
  for (const [key, name] of Object.entries(variables)) {
    if (byHand.has(name)) continue;
    if (config[key]) process.env[name] = config[key];
    else delete process.env[name];
  }
}
