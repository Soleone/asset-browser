import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { askFirst, parseVision } from '../src/labelers.js';

const schema = { type: 'object', properties: { legs: { type: 'integer' } }, required: ['legs'], additionalProperties: false };

// Stand-ins for the agents. Each body runs once the agent is signed in, and what it was asked is in asked(name).
function agents(t, bodies) {
  const directory = mkdtempSync(join(tmpdir(), 'asset-browser-llms-'));
  const before = { ...process.env };
  t.after(() => { process.env = before; rmSync(directory, { recursive: true, force: true }); });
  const signIn = { codex: `console.log('Logged in using ChatGPT')`, claude: `console.log(JSON.stringify({ authMethod: 'claude.ai' }))`, pi: '' };
  for (const name of Object.keys(signIn)) {
    const file = process.env[`ASSET_BROWSER_${name.toUpperCase()}`] = join(directory, name);
    if (bodies[name]) writeFileSync(file, `#!/usr/bin/env node
if (['login', 'auth'].includes(process.argv[2])) { ${signIn[name]}; process.exit(0); }
require('node:fs').appendFileSync(${JSON.stringify(`${file}.asked`)}, JSON.stringify(process.argv.slice(2)) + '\\n');
${bodies[name]}`, { mode: 0o755 });
  }
  return { asked: name => readFileSync(join(directory, `${name}.asked`), 'utf8').trim().split('\n').map(line => JSON.parse(line)) };
}
const limited = `console.error("You've hit your usage limit. Try again in 2 hours."); process.exit(1);`;
const specs = ['codex:a:low', 'claude:b:low', 'pi:openrouter/c:free:low'];

test('generate.check: the next model is asked while one is not installed or at its limit, which is not asked again', async t => {
  const { asked } = agents(t, { claude: limited, pi: `console.log('Sure:\\n{"legs": 4}')` });
  const remembered = new Map();
  for (let i = 0; i < 2; i++) assert.deepEqual(await askFirst(specs, undefined, remembered)('How many legs?', schema, [Buffer.from('png')]), { legs: 4 });
  assert.equal(asked('claude').length, 1);
  const [args] = asked('pi');
  assert.equal(args[args.indexOf('--model') + 1], 'openrouter/c:free');
  assert.equal(args.at(-2), '@image-1.png');
});

test('generate.check: with nobody left to ask, the usage limit is named, and other failures do not go on to the next', async t => {
  agents(t, { claude: limited, pi: `console.log('{"legs": "four"}')` });
  await assert.rejects(askFirst(specs.slice(0, 2))('How many legs?', schema), /Claude is at its usage limit until/);
  await assert.rejects(askFirst([...specs].reverse())('How many legs?', schema), /didn't answer in the form/);
});

test('a model is named as provider:model:effort', () => {
  assert.equal(parseVision('pi:openrouter/c:free:low').model, 'openrouter/c:free');
  for (const spec of ['codex:a', 'codex:a:b:low', 'other:a:low', 'constructor:a:low']) assert.throws(() => parseVision(spec), /Invalid model/);
});
