import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { usageWindows } from '../src/usage.js';

const minute = 60_000;
const codexQuota = () => Response.json({ rate_limit: { primary_window: { used_percent: 30, reset_at: 2_000_000_000 } } });
const claudeQuota = () => Response.json({ five_hour: { utilization: 40, resets_at: '2030-01-01T00:00:00Z' } });
const limited = retryAfter => new Response(null, { status: 429, headers: retryAfter ? { 'Retry-After': retryAfter } : {} });

function setup(t, fetch) {
  const home = mkdtempSync(join(tmpdir(), 'asset-browser-usage-'));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (oldHome === undefined) delete process.env.HOME;
    else process.env.HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(home, '.codex'));
  writeFileSync(join(home, '.codex', 'auth.json'), JSON.stringify({ tokens: { access_token: 'fake', account_id: 'fake' } }));
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake' } }));
  let now = Date.UTC(2026, 0, 1);
  t.mock.method(Date, 'now', () => now);
  t.mock.method(Math, 'random', () => 0.5);
  t.mock.method(globalThis, 'fetch', fetch);
  t.mock.method(console, 'error', () => {});
  return { usage: usageWindows(), advance: ms => { now += ms; } };
}

test('usage shares an in-flight request and jitters the minute after it finishes', async t => {
  const waiting = Promise.withResolvers();
  let calls = 0;
  const { usage, advance } = setup(t, () => ++calls === 1 ? waiting.promise : codexQuota());
  const first = usage('codex');
  advance(minute + 5000);
  const second = usage('codex');
  assert.equal(calls, 1);
  waiting.resolve(codexQuota());
  const windows = await first;
  assert.equal(windows[0].used, 30);
  assert.deepEqual(await second, windows);
  advance(minute + 5000 - 1);
  assert.deepEqual(await usage('codex'), windows);
  assert.equal(calls, 1);
  advance(1);
  await usage('codex');
  assert.equal(calls, 2);
});

test('claude is read every 5 minutes, and an old reading keeps the time it was read', async t => {
  let calls = 0;
  const { usage, advance } = setup(t, () => ++calls === 1 ? claudeQuota() : limited());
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
  let codexCalls = 0;
  const { usage, advance } = setup(t, (_url, { headers }) => {
    if (headers['anthropic-beta']) return claudeQuota();
    switch (++codexCalls) {
      case 2: return limited('90');
      case 3: return limited(new Date(Date.now() + 90 * minute).toUTCString());
      default: return codexQuota();
    }
  });
  const windows = await usage('codex');
  advance(minute + 5000);
  assert.deepEqual(await usage('codex'), windows);
  assert.equal((await usage('claude'))[0].used, 40);
  advance(90_000 + 10_000 - 1);
  assert.deepEqual(await usage('codex'), windows);
  assert.equal(codexCalls, 2);
  advance(1);
  assert.deepEqual(await usage('codex'), windows);
  advance(90 * minute + 10_000 - 1);
  assert.deepEqual(await usage('codex'), windows);
  assert.equal(codexCalls, 3);
  advance(1);
  assert.equal((await usage('codex'))[0].at, Date.now());
  assert.equal(codexCalls, 4);
});

test('429 without a usable Retry-After backs off up to an hour and resets on success', async t => {
  let calls = 0;
  const { usage, advance } = setup(t, () => ++calls === 5 ? codexQuota() : limited(calls % 2 ? '0' : 'invalid'));
  for (const [i, delay] of [10, 20, 40, 60].entries()) {
    assert.equal(await usage('codex'), null);
    advance(delay * minute + 10_000 - 1);
    assert.equal(await usage('codex'), null);
    assert.equal(calls, i + 1);
    advance(1);
  }
  const windows = await usage('codex');
  assert.equal(windows[0].used, 30);
  advance(minute + 5000);
  assert.deepEqual(await usage('codex'), windows);
  advance(10 * minute + 10_000);
  assert.deepEqual(await usage('codex'), windows);
  assert.equal(calls, 7);
});
