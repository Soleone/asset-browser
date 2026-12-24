import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { usageWindows } from '../src/usage.js';

const minute = 60_000;

// A Codex whose answers come from a file, one JSON line per start; it fails when they run out.
function setup(t, answers) {
  const directory = mkdtempSync(join(tmpdir(), 'asset-browser-usage-'));
  const codex = join(directory, 'codex');
  const starts = join(directory, 'starts');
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
  const old = process.env.ASSET_BROWSER_CODEX;
  process.env.ASSET_BROWSER_CODEX = codex;
  t.after(() => {
    if (old === undefined) delete process.env.ASSET_BROWSER_CODEX;
    else process.env.ASSET_BROWSER_CODEX = old;
    rmSync(directory, { recursive: true, force: true });
  });
  let now = Date.UTC(2026, 0, 1);
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'error', () => {});
  return { usage: usageWindows(), advance: ms => { now += ms; }, starts: () => readFileSync(starts, 'utf8').length };
}

const used = (fiveHour, weekly) => ({ result: { rateLimits: {
  primary: { usedPercent: fiveHour, resetsAt: 2_000_000_000 }, secondary: weekly && { usedPercent: weekly, resetsAt: 2_000_500_000 } } } });

test('usage comes from Codex itself, shared by everyone asking within a minute', async t => {
  const { usage, advance, starts } = setup(t, [used(30, 60), used(35)]);
  const [first, second] = await Promise.all([usage('codex'), usage('codex')]);
  const at = Date.now();
  assert.deepEqual(first, [{ name: '5-hour', used: 30, resetAt: 2_000_000_000_000, at }, { name: 'weekly', used: 60, resetAt: 2_000_500_000_000, at }]);
  assert.equal(second, first);
  advance(minute - 1);
  await usage('codex');
  assert.equal(starts(), 1);
  advance(1);
  assert.deepEqual((await usage('codex')).map(window => window.used), [35]);
});

test('a failed read keeps the last one with the time it was read, and is not repeated at once', async t => {
  const { usage, advance, starts } = setup(t, [used(30), { error: { message: 'not signed in' } }]);
  const first = await usage('codex');
  advance(minute);
  assert.equal(await usage('codex'), first);
  assert.equal(await usage('codex'), first);
  assert.equal(starts(), 2);
});

test('usage is null when Codex cannot say, and for Claude, which has no way to', async t => {
  const { usage, starts } = setup(t, []);
  assert.equal(await usage('codex'), null);
  assert.equal(await usage('claude'), null);
  assert.equal(starts(), 1);
});
