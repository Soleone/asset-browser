import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// How much of each provider's 5-hour window is used, read like factory does: the undocumented endpoints behind Codex's
// status bar and Claude Code's /usage, with the tokens those CLIs keep fresh while the vision lanes run them.
const readJson = (...path) => JSON.parse(readFileSync(join(process.env.HOME || homedir(), ...path), 'utf8'));
const readers = {
  codex: async () => {
    const { access_token, account_id } = readJson('.codex', 'auth.json').tokens;
    const data = await get(process.env.ASSET_BROWSER_CODEX_USAGE_URL || 'https://chatgpt.com/backend-api/wham/usage',
      { Authorization: `Bearer ${access_token}`, 'ChatGPT-Account-Id': account_id });
    const window = data.rate_limit.primary_window;
    return window ? { used: window.used_percent, resetAt: window.reset_at * 1000 } : { used: 0 };
  },
  claude: async () => {
    const data = await get(process.env.ASSET_BROWSER_CLAUDE_USAGE_URL || 'https://api.anthropic.com/api/oauth/usage',
      { Authorization: `Bearer ${readJson('.claude', '.credentials.json').claudeAiOauth.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20' });
    const window = data.five_hour;
    return window?.resets_at ? { used: window.utilization, resetAt: Date.parse(window.resets_at) } : { used: 0 };
  },
};

async function get(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

// Reads a provider's window at most once a minute; a failed read keeps the last good one, or none.
export function fiveHourWindow() {
  const known = new Map();
  return async provider => {
    const last = known.get(provider);
    if (last && Date.now() - last.at < 60_000) return last.window;
    try { known.set(provider, { at: Date.now(), window: await readers[provider]() }); }
    catch (error) {
      console.error(`asset-browser: can't read ${provider}'s usage, so no reserve is kept: ${error.message}`);
      known.set(provider, { at: Date.now(), window: last?.window ?? null });
    }
    return known.get(provider).window;
  };
}
