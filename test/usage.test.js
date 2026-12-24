import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { usageWindows } from '../src/usage.js';

const minute = 60_000;
const claudeQuota = () => Response.json({ five_hour: { utilization: 40, resets_at: '2030-01-01T00:00:00Z' } });
const limited = retryAfter => new Response(null, { status: 429, headers: retryAfter ? { 'Retry-After': retryAfter } : {} });

// A signed-in Claude Code whose endpoint is fetch, and a Codex that gives one of its answers per start and fails when they run out.
function setup(t, { answers = [], fetch } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'supplydrop-usage-'));
  const codex = join(home, 'codex');
  const starts = join(home, 'starts');
  writeFileSync(starts, '');
  writeFileSync(codex, `#!${process.execPath}
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
if (process.argv[2] !== 'app-server') process.exit(2);
const answer = ${JSON.stringify(answers)}[readFileSync(${JSON.stringify(starts)}, 'utf8').length];
appendFileSync(${JSON.stringify(starts)}, '.');
if (!answer) process.exit(1);
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') console.log(JSON.stringify({ id, result: {} }));
  if (method === 'account/rateLimits/read') console.log(JSON.stringify({ id, ...answer }));
}
`, { mode: 0o700 });
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake' } }));
  const old = { HOME: process.env.HOME, SUPPLYDROP_CODEX: process.env.SUPPLYDROP_CODEX };
  Object.assign(process.env, { HOME: home, SUPPLYDROP_CODEX: codex });
  t.after(() => {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  let now = Date.UTC(2026, 0, 1);
  t.mock.method(Date, 'now', () => now);
  t.mock.method(Math, 'random', () => 0.5);
  t.mock.method(globalThis, 'fetch', fetch);
  t.mock.method(console, 'error', () => {});
  return { usage: usageWindows(), advance: ms => { now += ms; }, starts: () => readFileSync(starts, 'utf8').length };
}

const used = (fiveHour, weekly) => ({ result: { rateLimits: {
  primary: { usedPercent: fiveHour, resetsAt: 2_000_000_000 }, secondary: weekly && { usedPercent: weekly, resetsAt: 2_000_500_000 } } } });

test('usage comes from Codex itself, shared by everyone asking within a minute', async t => {
  const { usage, advance, starts } = setup(t, { answers: [used(30, 60), used(35)] });
  const [first, second] = await Promise.all([usage('codex'), usage('codex')]);
  const at = Date.now();
  assert.deepEqual(first, [{ name: '5-hour', used: 30, resetAt: 2_000_000_000_000, at }, { name: 'weekly', used: 60, resetAt: 2_000_500_000_000, at }]);
  assert.equal(second, first);
  advance(minute + 5000 - 1);
  await usage('codex');
  assert.equal(starts(), 1);
  advance(1);
  assert.deepEqual((await usage('codex')).map(window => window.used), [35]);
});

test('a failed read keeps the last one with the time it was read, and is not repeated at once', async t => {
  const { usage, advance, starts } = setup(t, { answers: [used(30), { error: { message: 'not signed in' } }] });
  const first = await usage('codex');
  advance(minute + 5000);
  assert.equal(await usage('codex'), first);
  assert.equal(await usage('codex'), first);
  assert.equal(starts(), 2);
});

test('usage is null when an agent cannot say, and for Pi', async t => {
  const { usage } = setup(t, { fetch: () => new Response(null, { status: 401 }) });
  for (const provider of ['codex', 'claude', 'pi']) assert.equal(await usage(provider), null);
});

test('claude is read every 5 minutes, and an old reading keeps the time it was read', async t => {
  let calls = 0;
  const { usage, advance } = setup(t, { fetch: () => ++calls === 1 ? claudeQuota() : limited() });
  const readAt = Date.now();
  await usage('claude');
  advance(5 * minute + 5000 - 1);
  await usage('claude');
  assert.equal(calls, 1);
  advance(1);
  assert.equal((await usage('claude'))[0].at, readAt);
  assert.equal(calls, 2);
});

test('429 keeps the last reading, adds jitter to Retry-After, and does not throttle the other provider', async t => {
  let calls = 0;
  const { usage, advance } = setup(t, { answers: [used(30)], fetch: () => ++calls === 2 ? limited('90') : claudeQuota() });
  const windows = await usage('claude');
  advance(5 * minute + 5000);
  assert.deepEqual(await usage('claude'), windows);
  assert.equal((await usage('codex'))[0].used, 30);
  advance(90_000 + 10_000 - 1);
  assert.deepEqual(await usage('claude'), windows);
  assert.equal(calls, 2);
  advance(1);
  assert.equal((await usage('claude'))[0].at, Date.now());
  assert.equal(calls, 3);
});

test('429 without a usable Retry-After backs off up to an hour and resets on success', async t => {
  let calls = 0;
  const { usage, advance } = setup(t, { fetch: () => ++calls === 5 ? claudeQuota() : limited(calls % 2 ? '0' : 'invalid') });
  for (const [i, delay] of [10, 20, 40, 60].entries()) {
    assert.equal(await usage('claude'), null);
    advance(delay * minute + 10_000 - 1);
    assert.equal(await usage('claude'), null);
    assert.equal(calls, i + 1);
    advance(1);
  }
  const windows = await usage('claude');
  assert.equal(windows[0].used, 40);
  advance(5 * minute + 5000);
  assert.deepEqual(await usage('claude'), windows);
  advance(10 * minute + 10_000);
  assert.deepEqual(await usage('claude'), windows);
  assert.equal(calls, 7);
});
