import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { claudeExecutable, codexExecutable, piExecutable } from './labelers.js';
import { agentCommand } from './windows.js';

// Starts an agent, sends it some lines and resolves with the first record that found picks.
async function ask(executable, args, requests, found) {
  const [file, ...before] = agentCommand(executable);
  const child = spawn(file, [...before, ...args], { cwd: homedir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 20_000 });
  const failed = new Promise((_, reject) => {
    child.on('error', error => reject(error.code === 'ENOENT' ? new Error(`${executable} isn't installed`) : error));
    child.on('close', () => reject(new Error(`${executable} didn't say which models it has`)));
  });
  child.stdin.on('error', () => {});
  child.stdin.write(requests.map(request => `${JSON.stringify(request)}\n`).join(''));
  const answer = new Promise(resolve => createInterface({ input: child.stdout }).on('line', line => {
    const record = line.startsWith('{') && JSON.parse(line);
    if (record && found(record)) resolve(record);
  }));
  try { return await Promise.race([answer, failed]); } finally { child.kill(); }
}

// The levels that make sense for a single answer. Codex has more, which hand work to other agents or go on for hours.
const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const known = (efforts = []) => levels.filter(level => efforts.includes(level));
// Pi names the levels it treats differently: null for one the model lacks. The top two are only there when named.
const piEfforts = ({ reasoning, thinkingLevelMap: named = {} }) => reasoning
  ? levels.filter(level => ['xhigh', 'max'].includes(level) ? named[level] : named[level] !== null) : [];

const lists = {
  async codex() {
    const { result, error } = await ask(codexExecutable(), ['app-server'], [
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'supplydrop', version: '1' } } },
      { method: 'initialized' }, { id: 2, method: 'model/list', params: {} },
    ], ({ id }) => id === 2);
    if (error) throw new Error(error.message);
    return result.data.filter(({ hidden, inputModalities = ['image'] }) => !hidden && inputModalities.includes('image'))
      .map(({ model, displayName, supportedReasoningEfforts }) => ({ id: model, label: displayName, efforts: known(supportedReasoningEfforts?.map(({ reasoningEffort }) => reasoningEffort)) }));
  },
  // The full id behind a name like opus, so what described an asset stays known when that name moves on to a newer model.
  async claude() {
    const { response } = await ask(claudeExecutable(), ['-p', '--safe-mode', '--strict-mcp-config', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
      [{ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }], ({ type }) => type === 'control_response');
    if (response.subtype !== 'success') throw new Error(response.error);
    return response.response.models.filter(({ value }) => value !== 'default')
      .map(({ value, resolvedModel = value, displayName, supportedEffortLevels }) => ({ id: resolvedModel, label: displayName, efforts: known(supportedEffortLevels) }));
  },
  async pi() {
    const { data } = await ask(piExecutable(), ['--mode', 'rpc', '--no-session', '--offline', '--no-extensions'],
      [{ type: 'get_available_models' }], ({ type, command }) => type === 'response' && command === 'get_available_models');
    return data.models.filter(({ input }) => input.includes('image'))
      .map(model => ({ id: `${model.provider}/${model.id}`, label: `${model.name} (${model.provider})`, efforts: piEfforts(model) }));
  },
};

/** The models an agent can look at pictures with, as it lists them itself, and how hard each can be told to think. */
export async function agentModels(agent) {
  if (!Object.hasOwn(lists, agent ?? '')) throw new Error(`Unknown agent: ${agent}`);
  return lists[agent]();
}
