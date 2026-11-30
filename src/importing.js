import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { queueStatus, redoStep, runQueue } from './queue.js';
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

// The step results done so far, in all and per pack, the packs imported and the packs with nothing left, to tell what a run added.
function progress(status) {
  const done = steps => Object.values(steps).reduce((n, states) => n + (states.done ?? 0), 0);
  const left = steps => Object.values(steps).reduce((n, states) => n + (states.missing ?? 0) + (states.stale ?? 0), 0);
  const packs = [...status.packs.map(pack => [pack.listingId, pack]), ...status.folders.flatMap(folder => folder.packs.map(pack => [pack.pack, pack]))];
  return { imported: status.summary.imported, steps: Object.fromEntries(Object.entries(status.steps).map(([step, states]) => [step, states.done ?? 0])),
    packs: Object.fromEntries(packs.map(([id, pack]) => [id, done(pack.steps)])),
    finished: new Set(packs.filter(([, pack]) => (pack.state ?? 'imported') === 'imported' && !left(pack.steps)).map(([id]) => id)) };
}

// What changed since the baseline; a pack exported again during the run can lose done steps, which count as none gained.
function gained(now, before) {
  const diff = (a, b) => Object.fromEntries(Object.entries(a).map(([key, n]) => [key, Math.max(0, n - (b[key] ?? 0))]).filter(([, n]) => n));
  return { imported: Math.max(0, now.imported - before.imported), steps: diff(now.steps, before.steps), packs: diff(now.packs, before.packs),
    finished: [...now.finished].filter(id => !before.finished.has(id)).length };
}

// The import as the page runs it: one run at a time in the server's process, with settings like the command's. Pages
// follow the run as server-sent events: its state and status lines each second, and each log line.
export function importJob(db, embedder, settings) {
  const usage = usageWindows();
  const analyzers = settings.visions.map(vision => vision.analyzer);
  const providers = [...new Set(settings.visions.map(vision => vision.provider))];
  const pages = new Set();
  let run = null;
  const view = () => run && { state: run.state, stage: run.stage, startedAt: run.startedAt, endedAt: run.endedAt, error: run.error, status: run.status };
  const send = (event, data) => { for (const page of pages) page.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  return {
    async overview() {
      const quota = Object.fromEntries(await Promise.all(providers.map(async provider => [provider, await usage(provider)])));
      const status = queueStatus(db, analyzers, embedder.id);
      return { job: view(), canStage: Boolean(settings.stage), quota, log: logTail(`${settings.file}.queue.log`), ...status,
        thisRun: run && gained(progress(status), run.baseline) };
    },
    failures: pack => packFailures(db, pack, embedder.id),
    start(stage) {
      if (run?.state === 'running' || run?.state === 'stopping') throw new Error('The import is already running');
      if (stage && !settings.stage) throw new Error('Start serve with --stage-worker, --scratch and --cache to download packs from the page');
      const stop = new AbortController();
      run = { state: 'running', stage, startedAt: Date.now(), status: [], stop, baseline: progress(queueStatus(db, analyzers, embedder.id)) };
      const current = run;
      current.done = runQueue(db, settings.file, { ...settings, ...(stage && settings.stage), sync: stage, usage, signal: stop.signal,
        onLog: line => send('log', `${today()} ${line}`), onStatus: lines => { current.status = lines; send('job', view()); } })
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
    follow(req, res) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      pages.add(res);
      req.on('close', () => pages.delete(res));
      res.write(`event: job\ndata: ${JSON.stringify(view())}\n\n`);
    },
  };
}
