import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { agentCommand } from './windows.js';

// The command-line agents that answer every question the app asks a language model: Codex (ChatGPT), Claude Code (Claude)
// and Pi, which reaches many providers.
const execute = promisify(execFile);
const exec = (command, args, options) => {
  const [file, ...before] = agentCommand(command);
  return execute(file, [...before, ...args], { windowsHide: true, ...options });
};
const label = {
  type: 'object', additionalProperties: false, required: ['image', 'caption', 'tags'],
  properties: { image: { type: 'integer' }, caption: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } },
};
const schema = {
  type: 'object', additionalProperties: false, required: ['labels'],
  properties: { labels: { type: 'array', items: label } },
};
const looks = {
  'static-mesh': '3D model', 'skeletal-mesh': 'rigged 3D model', animation: 'animation shown as one pose of its character',
  material: 'material shown on a preview shape; describe the surface, not the shape', decal: 'decal material; describe the surface marking',
  texture: 'texture image; describe what it depicts', vfx: 'visual effect',
};
const prompt = subjects => `Each attached image shows a different Unreal Engine asset: ${
  subjects.map((subject, i) => `image ${i + 1} is a ${subject}`).join('; ')}. Use only the images and what this says about them, in order. Ignore editor backgrounds and labels. Return one entry per image with its 1-based number, a one-sentence visible description and 3 to 10 short search tags with justified object names and synonyms. Do not invent functions or parts. For unusable images, including normal, roughness or mask maps that show no recognizable subject, return an empty caption and tags.`;

// A clip whose poses drift less than this moves in place; measured in-place cycles drift up to 0.3 m.
const IN_PLACE_METERS = 0.5;

// What a labeler is sent for a catalog row: the picture it shows, and what that picture is. An animation rendered as a
// sheet of poses is sent the sheet with its name, length and travel, so its label says what the motion is instead of
// describing the character it plays on.
export function labelInput(asset) {
  const poses = asset.kind === 'animation' && JSON.parse(asset.media).find(entry => entry.role === 'poses');
  if (!poses) return { image: JSON.parse(asset.previews)[0], subject: looks[asset.kind] };
  const seconds = Number(JSON.parse(asset.source).SequenceLength);
  return { image: poses.file, subject: `animation named "${asset.name}"${seconds ? `, ${seconds.toFixed(1)} s long` : ''}, ${
    poses.travel >= IN_PLACE_METERS ? `moving ${poses.travel} m` : 'in place'}, shown as six poses in time order, left to right then top to bottom; describe the motion and name the kind of character in a word, not its look` };
}

// The agent can't answer anything now, whatever the question: it isn't installed, signed in or within its usage limit.
export class Unavailable extends Error {}

export class UsageLimit extends Unavailable {
  constructor(provider, resetAt) {
    super(`${provider} is at its usage limit${resetAt ? ` until ${new Date(resetAt).toLocaleString()}` : ''}`);
    this.resetAt = resetAt;
  }
}

// Epoch milliseconds of the next wall-clock time like "3am" or "3:30pm" in an IANA time zone.
function nextWallClock(hour, minute, meridiem, zone, now) {
  const h = (hour % 12) + (meridiem.toLowerCase() === 'pm' ? 12 : 0);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(now).map(part => [part.type, Number(part.value)]));
  const offset = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - Math.floor(now / 60_000) * 60_000;
  let reset = Date.UTC(parts.year, parts.month - 1, parts.day, h, minute) - offset;
  if (reset <= now) reset += 86400_000;
  return reset;
}

function usageLimit(provider, error) {
  const output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`.replaceAll('\\"', '"');
  if (!/usage limit|usage_limit_reached|rate_limit_exceeded|usage_not_included|hit your limit|insufficient[ _](balance|quota)|code"?:\s*"?429/i.test(output)) return null;
  const now = Date.now();
  const epoch = /"resets_at"\s*:\s*"?(\d{10,13})\b/.exec(output)?.[1] ?? /limit reached\|(\d{10,13})\b/i.exec(output)?.[1];
  const seconds = /"resets_in_seconds"\s*:\s*(\d+)\b/.exec(output)?.[1];
  const relative = /try again in\s*~?\s*(\d+)\s*(days?|d\b|hours?|hrs?|h\b|minutes?|mins?|m\b|seconds?|secs?|s\b)(?:\s*(\d+)\s*(minutes?|mins?|m\b))?/i.exec(output);
  const wall = /resets (?:at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([\w/+-]+)\)/i.exec(output);
  const units = { d: 86400, h: 3600, m: 60, s: 1 };
  const resetAt = epoch ? Number(epoch) * (epoch.length === 10 ? 1000 : 1)
    : seconds ? now + Number(seconds) * 1000
    : relative ? now + (Number(relative[1]) * units[relative[2][0].toLowerCase()] + Number(relative[3] ?? 0) * 60) * 1000
    : wall ? nextWallClock(Number(wall[1]), Number(wall[2] ?? 0), wall[3], wall[4], now) : null;
  return new UsageLimit(provider, resetAt > now && resetAt - now <= 8 * 86400_000 ? resetAt : null);
}

function parseLabels(provider, labels, count) {
  if (!Array.isArray(labels) || labels.length !== count) throw new Error(`${provider} did not return one label per thumbnail`);
  return Array.from({ length: count }, (_, i) => {
    const { caption, tags } = labels.find(item => item?.image === i + 1) ?? {};
    if (typeof caption !== 'string' || !Array.isArray(tags) || !tags.every(tag => typeof tag === 'string')) {
      throw new Error(`Invalid ${provider} label for thumbnail ${i + 1}`);
    }
    return { caption: caption.trim(), tags: caption.trim() ? [...new Set(tags.map(tag => tag.trim().toLowerCase()).filter(Boolean))] : [] };
  });
}

// Copies the images into a fresh directory as image-1.png, image-2.png, ... so no user path reaches the model or its flags.
// An image is a file path or the bytes of a PNG.
async function inBatchDirectory(images, run) {
  const cwd = await mkdtemp(join(tmpdir(), 'supplydrop-vision-'));
  try {
    const filenames = await Promise.all(images.map(async (image, i) => {
      const filename = `image-${i + 1}${typeof image === 'string' ? /\.(png|jpe?g|webp)$/i.exec(image)?.[0] ?? '.png' : '.png'}`;
      await writeFile(join(cwd, filename), typeof image === 'string' ? await readFile(image) : image);
      return filename;
    }));
    return await run(cwd, filenames);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

async function run(executable, args, { cwd, signal, provider, effort }) {
  try {
    const minutes = ['high', 'xhigh', 'max'].includes(effort) ? 20 : 4;
    const attempt = exec(executable, args, { cwd, timeout: minutes * 60_000, maxBuffer: 4 * 1024 * 1024, signal });
    attempt.child.stdin.end();
    return await attempt;
  } catch (error) {
    throw usageLimit(provider, error) ?? new Error(`${provider} failed (${error.stderr?.trim().slice(-300) || error.code || error.signal || error.message})`);
  }
}

export const codexExecutable = () => process.env.SUPPLYDROP_CODEX || 'codex';
const codexExec = ['exec', '--ignore-user-config', '--disable', 'shell_tool', '--disable', 'hooks',
  '-c', 'web_search="disabled"', '-c', 'approval_policy="never"', '-s', 'read-only', '--skip-git-repo-check', '--json'];
// -i accepts comma-separated filenames, which is why only the batch's own names go there.
const codexImages = filenames => filenames.length ? ['-i', filenames.join(',')] : [];

// Runs an agent's own sign-in check. signedIn reads what it printed.
async function checkSignIn(executable, args, signal, signedIn, message) {
  const { stdout, stderr } = await exec(executable, args, { timeout: 15_000, signal }).catch(error => {
    signal?.throwIfAborted();
    throw new Unavailable(error.code === 'ENOENT' ? `${executable} isn't installed` : message);
  });
  if (!signedIn(stdout, stderr)) throw new Unavailable(message);
}

const codexSignedIn = (executable, signal) => checkSignIn(executable, ['login', 'status'], signal,
  (stdout, stderr) => /logged in using ChatGPT/i.test(`${stdout}\n${stderr}`), 'Codex must be signed in with ChatGPT, not an API key');

function codexAsker({ model, effort, signal }) {
  const executable = codexExecutable();
  let signedIn = false;
  return async (question, answerSchema, images = [], onUsage) => {
    if (!signedIn) { await codexSignedIn(executable, signal); signedIn = true; }
    return inBatchDirectory(images, async (cwd, filenames) => {
      await writeFile(join(cwd, 'schema.json'), JSON.stringify(answerSchema));
      const { stdout } = await run(executable, [...codexExec, '--ephemeral', '-m', model, '-c', `model_reasoning_effort=${JSON.stringify(effort)}`,
        '--output-schema', 'schema.json', '-o', 'answer.json', ...codexImages(filenames), '--', question],
      { cwd, signal, effort, provider: 'Codex' });
      for (const line of stdout.split('\n')) {
        const event = line.startsWith('{') && JSON.parse(line);
        if (event?.type === 'turn.completed' && event.usage) onUsage?.(event.usage);
      }
      return JSON.parse(await readFile(join(cwd, 'answer.json'), 'utf8'));
    });
  };
}

export const claudeExecutable = () => process.env.SUPPLYDROP_CLAUDE || 'claude';
const claudeSignedIn = (executable, signal) => checkSignIn(executable, ['auth', 'status'], signal, stdout => JSON.parse(stdout).authMethod === 'claude.ai',
  'Claude Code must be signed in with a Claude subscription, not an API key');

function claudeAsker({ model, effort, signal }) {
  const executable = claudeExecutable();
  let signedIn = false;
  return async (question, answerSchema, images = [], onUsage) => {
    if (!signedIn) { await claudeSignedIn(executable, signal); signedIn = true; }
    return inBatchDirectory(images, async (cwd, filenames) => {
      // Safe and restricted mode: no user settings, hooks, MCP servers or tools beyond reading this directory.
      const { stdout } = await run(executable, ['-p', '--safe-mode', '--restricted', '--strict-mcp-config', '--tools', 'Read',
        '--allowedTools', 'Read', '--permission-mode', 'dontAsk', '--no-session-persistence', '--model', model, '--effort', effort,
        '--output-format', 'json', '--json-schema', JSON.stringify(answerSchema),
        `${filenames.length ? `Read ${filenames.join(', ')} in the current directory. ` : ''}${question}`], { cwd, signal, effort, provider: 'Claude' });
      const result = JSON.parse(stdout);
      if (result.is_error) throw usageLimit('Claude', { stdout }) ?? new Error(`Claude failed: ${String(result.result).slice(0, 300)}`);
      if (result.usage) onUsage?.(result.usage);
      return result.structured_output;
    });
  };
}

// Whether an answer has the shape a schema asks for, of the few kinds of schema used here.
function fits(schema, value) {
  if (schema.enum) return schema.enum.includes(value);
  if (schema.type === 'object') return value !== null && typeof value === 'object' && Object.entries(schema.properties).every(([key, inner]) => fits(inner, value[key]));
  if (schema.type === 'array') return Array.isArray(value) && value.every(item => fits(schema.items, item));
  return schema.type === 'integer' ? Number.isInteger(value) : typeof value === schema.type;
}

// Pi can't hold a model to a schema, so it is asked for in words and checked here.
export const piExecutable = () => process.env.SUPPLYDROP_PI || 'pi';

function piAsker({ model, effort, signal }) {
  const executable = piExecutable();
  let signedIn = false;
  return async (question, answerSchema, images = []) => {
    if (!signedIn) {
      await checkSignIn(executable, ['auth', 'check', '--model', model], signal, () => true, `Pi isn't signed in for ${model}`);
      signedIn = true;
    }
    return inBatchDirectory(images, async (cwd, filenames) => {
      const { stdout } = await run(executable, ['-p', '--mode', 'text', '--offline', '--no-session', '--no-tools', '--no-mcp', '--no-extensions', '--no-skills',
        '--no-prompt-templates', '--no-context-files', '--no-themes', '--no-approve', '--model', model, '--thinking', effort,
        '--system-prompt', 'Reply only with the requested JSON.', '--', ...filenames.map(name => `@${name}`),
        `${question}\n\nReply only with JSON that fits this schema: ${JSON.stringify(answerSchema)}`], { cwd, signal, effort, provider: 'Pi' });
      let answer;
      try { answer = JSON.parse(stdout.slice(stdout.indexOf('{'), stdout.lastIndexOf('}') + 1)); } catch { /* fails the check below */ }
      if (!fits(answerSchema, answer)) throw new Error(`${model} didn't answer in the form asked for`);
      return answer;
    });
  };
}

// Draws with Codex's built-in image_gen, the ChatGPT plan's image model. Codex keeps what it draws under
// $CODEX_HOME/generated_images/<thread id>/, so it needs neither a shell nor write access.
export function codexPainter(signal) {
  const executable = codexExecutable();
  let signedIn = false;
  return async (brief, images = []) => {
    if (!signedIn) { await codexSignedIn(executable, signal); signedIn = true; }
    return inBatchDirectory(images, async (cwd, filenames) => {
      const { stdout } = await run(executable, [...codexExec, ...codexImages(filenames), '--', brief], { cwd, signal, provider: 'Codex' });
      const thread = stdout.split('\n').map(line => line.startsWith('{') && JSON.parse(line)).find(event => event?.type === 'thread.started')?.thread_id;
      const dir = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'generated_images', String(thread));
      const files = (await readdir(dir).catch(() => [])).filter(name => name.endsWith('.png')).sort();
      if (!files.length) throw new Error('Codex drew no image');
      return Promise.all(files.map(name => readFile(join(dir, name))));
    });
  };
}

// Pi signs in for each model, so without one it only says whether it is there.
const signIns = {
  codex: () => codexSignedIn(codexExecutable()),
  claude: () => claudeSignedIn(claudeExecutable()),
  pi: () => checkSignIn(piExecutable(), ['--version'], undefined, () => true, "Pi doesn't start"),
};
const providers = { codex: codexAsker, claude: claudeAsker, pi: piAsker };
const providerNames = { codex: 'ChatGPT', claude: 'Claude', pi: 'Pi' };

// What is asked by role instead of by model. smart plans and writes, small looks at pictures and answers in a few words.
// Each is a list in order of preference, which "llms" in the config file replaces.
export const defaultLlms = {
  smart: ['claude:claude-sonnet-5-5:medium', 'codex:gpt-6.2-sol:medium'],
  small: ['claude:claude-haiku-5-5:medium', 'codex:gpt-6-luna:medium'],
};

// A spec is provider:model:effort, e.g. codex:gpt-6-luna:medium, claude:claude-haiku-5-5:medium or
// pi:openrouter/some/model:free:low. Only Pi's models can have a colon in them.
export function parseVision(spec) {
  const [, provider, model, effort] = /^(\w+):(.+):(\w+)$/.exec(spec) ?? [];
  if (!Object.hasOwn(providers, provider ?? '') || (provider !== 'pi' && model.includes(':'))) {
    throw new Error(`Invalid model ${spec}; expected provider:model:effort with provider ${Object.keys(providers).join(', ')}`);
  }
  return { provider, model, effort, analyzer: `${spec}:thumbnail-v1` };
}

/** Who describes assets, of the specs in the settings. */
export const visionsOf = (specs = []) => [...new Set(specs)].map(parseVision);

// Asks one agent a question about images and returns its answer in the given JSON schema.
export const asker = ({ provider, model, effort }, signal) => providers[provider]({ model, effort, signal });

// Tries each lane in order and goes on to the next while one is unavailable. One at its usage limit isn't tried again
// before the reset. limited remembers that, by position, for later calls with the same lanes.
export function firstAvailable(lanes, limited = new Map()) {
  return async (...args) => {
    let unavailable;
    for (const [i, lane] of lanes.entries()) {
      if (limited.get(i)?.until > Date.now()) continue;
      try { return await lane(...args); } catch (error) {
        if (!(error instanceof Unavailable)) throw error;
        unavailable ??= error;
        if (error instanceof UsageLimit) limited.set(i, { error, until: error.resetAt ?? Date.now() + 30 * 60_000 });
      }
    }
    const [next] = [...limited.values()].filter(({ until }) => until > Date.now()).sort((a, b) => a.until - b.until);
    throw next?.error ?? unavailable ?? new Unavailable('Choose an agent in Settings first');
  };
}

/** Whether an agent is installed and signed in, and if not, why. */
export async function agentReady(name) {
  try {
    await signIns[name]();
    return { installed: true, ready: true };
  } catch (error) {
    return { installed: !/isn't installed$/.test(error.message), ready: false, problem: error.message };
  }
}

export const askFirst = (specs, signal, limited) => firstAvailable(specs.map(spec => asker(parseVision(spec), signal)), limited);

/** The models for each role: the ones set, or else the usual ones of the agents someone chose to describe their assets. */
export function chosenLlms({ vision = [], llms }) {
  const chosen = new Set(vision.map(spec => parseVision(spec).provider));
  return { ...Object.fromEntries(Object.entries(defaultLlms).map(([role, specs]) => [role, specs.filter(spec => chosen.has(parseVision(spec).provider))])), ...llms };
}

/** The names of who a list of specs sends its questions to. */
export const askedNames = specs => [...new Set(specs.map(spec => providerNames[parseVision(spec).provider]))];

export function labeler(vision, signal) {
  const ask = asker(vision, signal);
  const name = { codex: 'Codex', claude: 'Claude', pi: 'Pi' }[vision.provider];
  return async (images, subjects) => parseLabels(name, (await ask(prompt(subjects), schema, images))?.labels, images.length);
}
