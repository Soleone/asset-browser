import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export function startAudioWorker({ task, module, python, fake, signal, env }) {
  const [command, script] = fake ? [process.execPath, fake] : [python, fileURLToPath(new URL(`../audio/${module}.py`, import.meta.url))];
  const child = spawn(command, [script, task], { signal, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    env: { ...process.env, ...env, PYTHONIOENCODING: 'utf-8' } });
  let stderr = '';
  let spawnError;
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  child.on('error', error => { spawnError = error; });
  child.stdin.on('error', () => {});
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const closed = new Promise(done => child.on('close', done));
  const next = async () => {
    const { value, done } = await lines.next();
    if (done) {
      await closed;
      signal?.throwIfAborted();
      throw new Error(`The ${task} worker stopped: ${spawnError?.message || stderr.trim().split('\n').at(-1) || 'no output'}`);
    }
    return JSON.parse(value);
  };
  return {
    next,
    ask: line => { child.stdin.write(`${line}\n`); return next(); },
    close: () => { child.stdin.end(); return closed; },
  };
}
