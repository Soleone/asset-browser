import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { codexExecutable } from './labelers.js';
import { agentCommand } from './windows.js';

// How much of each provider's 5-hour and weekly window is used. Codex says so itself.
async function readCodex() {
  const [file, ...before] = agentCommand(codexExecutable());
  const child = spawn(file, [...before, 'app-server'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 20_000 });
  const failed = new Promise((_, reject) => {
    child.on('error', reject);
    child.on('close', () => reject(new Error('codex app-server stopped without an answer')));
  });
  failed.catch(() => {});
  child.stdin.on('error', () => {});
  const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
  const answer = async () => {
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'supplydrop', version: '1' } } });
    for await (const line of createInterface({ input: child.stdout })) {
      const { id, result, error } = JSON.parse(line);
      if (error) throw new Error(error.message);
      if (id === 1) {
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/rateLimits/read' });
      }
      if (id === 2) return result.rateLimits;
    }
    return failed;
  };
  try {
    const { primary, secondary } = await Promise.race([answer(), failed]);
    return [['5-hour', primary], ['weekly', secondary]].filter(([, window]) => window)
      .map(([name, window]) => ({ name, used: window.usedPercent, resetAt: window.resetsAt * 1000 }));
  } finally { child.kill(); }
}

// Claude Code has no command for it, so this asks the undocumented endpoint behind its /usage, with the sign-in it keeps
// on this computer. Only Claude Code renews that sign-in, so on a computer where it hasn't run for a while the read fails.
async function readClaude() {
  const { claudeAiOauth } = JSON.parse(readFileSync(join(process.env.HOME || homedir(), '.claude', '.credentials.json'), 'utf8'));
  const data = await get(process.env.SUPPLYDROP_CLAUDE_USAGE_URL || 'https://api.anthropic.com/api/oauth/usage',
    { Authorization: `Bearer ${claudeAiOauth.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20' });
  return [['5-hour', data.five_hour], ['weekly', data.seven_day]]
    .filter(([, window]) => window?.resets_at).map(([name, window]) => ({ name, used: window.utilization, resetAt: Date.parse(window.resets_at) }));
}

const readers = { codex: readCodex, claude: readClaude };

const minute = 60_000;
// Anthropic's endpoint rate limits sustained polling.
const refreshInterval = { codex: minute, claude: 5 * minute };
const jitter = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

class UsageRateLimit extends Error {
  constructor(retryAfter) {
    super('usage endpoint answered 429');
    this.retryAt = /^\d+$/.test(retryAfter) ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter);
    // Anthropic sends Retry-After: 0 while still limited. Treat it as no hint, so the backoff applies.
    if (!(this.retryAt > Date.now())) this.retryAt = null;
  }
}

async function get(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (response.ok) return response.json();
  if (response.status === 429) throw new UsageRateLimit(response.headers.get('Retry-After'));
  throw new Error(`${url} answered ${response.status}`);
}

// The dashboard and import lanes share one outstanding read per provider. Only retry when someone asks again.
export function usageWindows() {
  const known = new Map();
  return async provider => {
    // Pi's many providers have no such windows.
    if (!readers[provider]) return null;
    if (!known.has(provider)) known.set(provider, { windows: null, refreshAt: 0, inFlight: null, rateLimits: 0 });
    const entry = known.get(provider);
    if (entry.inFlight) return entry.inFlight;
    if (Date.now() < entry.refreshAt) return entry.windows;
    entry.inFlight = readers[provider]().then(windows => {
      const at = Date.now();
      // Each window carries when it was read, so the page can tell an old number from a current one.
      entry.windows = windows.map(window => ({ ...window, at }));
      entry.rateLimits = 0;
      entry.refreshAt = at + refreshInterval[provider] + jitter(0, 10_000);
    }).catch(error => {
      const now = Date.now();
      if (error instanceof UsageRateLimit) {
        const backoff = Math.min(60 * minute, 10 * minute * 2 ** entry.rateLimits);
        entry.refreshAt = Math.max(now + minute, error.retryAt ?? now + backoff) + jitter(5_000, 15_000);
        if (entry.rateLimits++ === 0) {
          const wait = Math.ceil((entry.refreshAt - now) / 1000);
          const fallback = entry.windows ? 'using last known usage' : 'no reserve is kept';
          console.error(`supplydrop: ${provider} usage rate limited (429), retrying in at least ${wait}s; ${fallback}`);
        }
      } else {
        entry.refreshAt = now + minute + jitter(0, 10_000);
        if (!entry.windows) console.error(`supplydrop: can't read ${provider}'s usage, so no reserve is kept: ${error.message}`);
      }
    }).then(() => entry.windows).finally(() => { entry.inFlight = null; });
    return entry.inFlight;
  };
}
