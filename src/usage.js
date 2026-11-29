import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// How much of each provider's 5-hour and weekly window is used, read like factory does: the undocumented endpoints behind Codex's
// status bar and Claude Code's /usage, with the tokens those CLIs keep fresh while the vision lanes run them.
const readJson = (...path) => JSON.parse(readFileSync(join(process.env.HOME || homedir(), ...path), 'utf8'));
const readers = {
  codex: async () => {
    const { access_token, account_id } = readJson('.codex', 'auth.json').tokens;
    const data = await get(process.env.ASSET_BROWSER_CODEX_USAGE_URL || 'https://chatgpt.com/backend-api/wham/usage',
      { Authorization: `Bearer ${access_token}`, 'ChatGPT-Account-Id': account_id });
    return [['5-hour', data.rate_limit.primary_window], ['weekly', data.rate_limit.secondary_window]]
      .filter(([, window]) => window).map(([name, window]) => ({ name, used: window.used_percent, resetAt: window.reset_at * 1000 }));
  },
  claude: async () => {
    const data = await get(process.env.ASSET_BROWSER_CLAUDE_USAGE_URL || 'https://api.anthropic.com/api/oauth/usage',
      { Authorization: `Bearer ${readJson('.claude', '.credentials.json').claudeAiOauth.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20' });
    return [['5-hour', data.five_hour], ['weekly', data.seven_day]]
      .filter(([, window]) => window?.resets_at).map(([name, window]) => ({ name, used: window.utilization, resetAt: Date.parse(window.resets_at) }));
  },
};

async function get(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

// Reads a provider's windows at most once a minute, however many batches ask at once; a failed read keeps the last good
// ones, and only warns when there are none.
export function usageWindows() {
  const known = new Map();
  return provider => {
    const last = known.get(provider);
    if (last && Date.now() - last.at < 60_000) return last.windows;
    const windows = readers[provider]().catch(async error => {
      const previous = await last?.windows;
      if (!previous) console.error(`asset-browser: can't read ${provider}'s usage, so no reserve is kept: ${error.message}`);
      return previous ?? null;
    });
    known.set(provider, { at: Date.now(), windows });
    return windows;
  };
}
