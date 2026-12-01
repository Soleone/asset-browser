import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { redoStep, runQueue } from './queue.js';
import { packFailures } from './steps.js';
import { usageWindows } from './usage.js';

const today = () => new Date().toISOString().slice(0, 10);

// The end of the import log, which runs from the page and the command both append to.
function logTail(file, lines = 200) {
  if (!existsSync(file)) return [];
  const fd = openSync(file, 'r');
  try {
    const { size } = fstatSync(fd);
    const bytes = Math.min(size, 64 * 1024);
    const buffer = Buffer.alloc(bytes);
    readSync(fd, buffer, 0, bytes, size - bytes);
    const text = buffer.toString('utf8').split('\n').filter(Boolean);
    return text.slice(bytes < size ? 1 : 0).slice(-lines);
  } finally { closeSync(fd); }
}

// Live events use the importer's counters, not the full catalog report, which is loaded on demand.
export function importJob(db, embedder, settings) {
  const usage = usageWindows();
  const analyzers = settings.visions.map(vision => vision.analyzer);
  const providers = [...new Set(settings.visions.map(vision => vision.provider))];
  const pages = new Set();
  let run = null;
  let report;
  const view = () => run && { state: run.state, stage: run.stage, startedAt: run.startedAt, endedAt: run.endedAt,
    error: run.error, status: run.status, updatedAt: run.updatedAt, fab: run.fab };
  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const send = (event, data) => {
    if (!pages.size) return;
    const message = frame(event, data);
    for (const page of pages) {
      if (!page.write(message)) page.destroy();
    }
  };
  return {
    overview() {
      // Only one scan at a time even if several tabs request the report.
      return report ??= Promise.all([
        new Promise((resolve, reject) => {
          const worker = new Worker(new URL('./import-report.js', import.meta.url), {
            workerData: { file: settings.file, analyzers, embedder: embedder.id },
          });
          worker.once('message', resolve);
          worker.once('error', reject);
          worker.once('exit', code => reject(new Error(`Import report worker exited without a report (${code})`)));
        }),
        Promise.all(providers.map(async provider => [provider, await usage(provider)])),
      ]).then(([status, quotas]) => ({ ...status, quota: Object.fromEntries(quotas) })).finally(() => { report = null; });
    },
    failures: pack => packFailures(db, pack, embedder.id),
    start(stage) {
      if (run?.state === 'running' || run?.state === 'stopping') throw new Error('The import is already running');
      if (stage && !settings.stage) throw new Error('Start serve with --stage-worker, --scratch and --cache to download packs from the page');
      const stop = new AbortController();
      run = { state: 'running', stage, startedAt: Date.now(), status: [], stop };
      const current = run;
      current.done = runQueue(db, settings.file, { ...settings, ...(stage && settings.stage), sync: stage, usage, signal: stop.signal,
        onLog: line => send('log', `${today()} ${line}`), onStatus: ({ lines, fab }) => {
          Object.assign(current, { status: lines, updatedAt: Date.now(), fab });
          send('job', view());
        } })
        .then(() => { current.state = 'done'; },
          error => Object.assign(current, stop.signal.aborted ? { state: 'stopped' } : { state: 'failed', error: error.message }))
        .finally(() => { current.endedAt = Date.now(); send('job', view()); });
      send('job', view());
      return view();
    },
    // A pack that was downloading starts over on the next run, as with Ctrl-C.
    async stop() {
      if (run?.state !== 'running') return;
      run.state = 'stopping';
      send('job', view());
      run.stop.abort(new Error('Stopped from the page'));
      await run.done;
    },
    redo(step, pack) {
      if (run?.state === 'running' || run?.state === 'stopping') throw new Error('Stop the import before redoing a step');
      return redoStep(db, step, pack);
    },
    follow(res) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      pages.add(res);
      res.on('close', () => pages.delete(res));
      res.write(frame('snapshot', { job: view(), canStage: Boolean(settings.stage), log: logTail(`${settings.file}.queue.log`) }));
    },
  };
}
