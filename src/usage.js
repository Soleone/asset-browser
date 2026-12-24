import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { codexExecutable } from './labelers.js';

// Codex reports how much of its 5-hour and weekly window is used, so the app never touches the sign-in its CLI keeps.
// Claude Code has no command for it.
async function readCodex() {
  const child = spawn(codexExecutable(), ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 20_000 });
  const failed = new Promise((_, reject) => {
    child.on('error', reject);
    child.on('close', () => reject(new Error('codex app-server stopped without an answer')));
  });
  failed.catch(() => {});
  child.stdin.on('error', () => {});
  const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
  const answer = async () => {
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'asset-browser', version: '1' } } });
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

const refreshMs = 60_000;

// Resolves to a provider's windows, or null when they aren't known. The dashboard and import lanes share one outstanding
// read. Only retry when someone asks again.
export function usageWindows() {
  let windows = null;
  let refreshAt = 0;
  let inFlight = null;
  return async provider => {
    if (provider !== 'codex') return null;
    if (inFlight) return inFlight;
    if (Date.now() < refreshAt) return windows;
    inFlight = readCodex().then(read => {
      const at = Date.now();
      // Each window carries when it was read, so the page can tell an old number from a current one.
      windows = read.map(window => ({ ...window, at }));
    }).catch(error => {
      if (!windows) console.error(`asset-browser: can't read codex's usage, so no reserve is kept: ${error.message}`);
    }).then(() => {
      refreshAt = Date.now() + refreshMs;
      return windows;
    }).finally(() => { inFlight = null; });
    return inFlight;
  };
}
