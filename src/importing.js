import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { packQueue, queueDiscard, queueFirst, queueMove, queueSkip, redoStep, runQueue } from './queue.js';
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
  const providers = () => [...new Set(settings.visions.map(vision => vision.provider))];
  // Ends when another agent is chosen, and with it what is still being sent to the one before.
  let describing = new AbortController();
  const pages = new Set();
  let run = null;
  let report;
  // The packs an editor or the catalog is working on in this run; the page can't change them meanwhile.
  const busy = new Set();
  const packActions = {
    first: id => {
      queueFirst(db, id);
      run?.only?.add(id);
    },
    move: (id, index) => {
      if (!Number.isInteger(index) || index < 0) throw new Error('A move needs the place to move the pack to');
      queueMove(db, id, index, busy);
    },
    skip: id => queueSkip(db, id),
    discard: id => {
      if (!settings.stage) throw new Error('Start serve with --scratch to delete what packs kept there');
      queueDiscard(db, id, settings.stage.scratchRoot);
    },
  };
  const view = () => run && { state: run.state, stage: run.stage, listing: run.listing, startedAt: run.startedAt, endedAt: run.endedAt,
    error: run.error, status: run.status, live: run.live, updatedAt: run.updatedAt, fab: run.fab };
  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const send = (event, data) => {
    if (!pages.size) return;
    const message = frame(event, data);
    for (const page of pages) {
      if (!page.write(message)) page.destroy();
    }
  };
  const snapshot = () => frame('snapshot', { job: view(), canStage: Boolean(settings.stage), describes: settings.visions.length > 0, log: logTail(`${settings.file}.queue.log`) });
  return {
    useAgents(visions) {
      // Another smart model or effort is no reason to stop describing.
      if (String(visions.map(vision => vision.analyzer)) === String(settings.visions.map(vision => vision.analyzer))) return;
      settings.visions = visions;
      describing.abort();
      describing = new AbortController();
      for (const page of pages) page.write(snapshot());
    },
    busy: () => Boolean(run && !run.endedAt),
    overview() {
      // Only one scan at a time even if several tabs request the report.
      return report ??= Promise.all([
        new Promise((resolve, reject) => {
          const worker = new Worker(new URL('./import-report.js', import.meta.url), {
            workerData: { file: settings.file, analyzers: settings.visions.map(vision => vision.analyzer), embedder: embedder.id },
          });
          worker.once('message', resolve);
          worker.once('error', reject);
          worker.once('exit', code => reject(new Error(`Import report worker exited without a report (${code})`)));
        }),
        Promise.all(providers().map(async provider => [provider, await usage(provider)])),
      ]).then(([status, quotas]) => ({ ...status, quota: Object.fromEntries(quotas) })).finally(() => { report = null; });
    },
    failures: pack => packFailures(db, pack, embedder.id),
    // The Fab packs in import order, with each provider's quota for the usage rings.
    queue: async () => ({ packs: packQueue(db),
      quota: Object.fromEntries(await Promise.all(providers().map(async provider => [provider, await usage(provider)]))) }),
    pack(action, id, index) {
      if (!Object.hasOwn(packActions, action)) throw new Error(`Unknown pack action: ${action}`);
      if (busy.has(id)) throw new Error('An editor is working on that pack right now');
      packActions[action](id, index);
    },
    // list only looks which packs the Fab library has; packs downloads those of them, instead of all that wait.
    start({ stage: all, list: listing, packs }) {
      const stage = Boolean(all || listing || packs);
      if (run?.state === 'running' || run?.state === 'stopping') throw new Error('The import is already running');
      if (stage && !settings.stage) throw new Error('Fab is not connected yet. Choose Unreal and a storage folder in Settings');
      const stop = new AbortController();
      run = { state: 'running', stage, listing: Boolean(listing), only: packs && new Set(packs), startedAt: Date.now(), status: [], stop };
      const current = run;
      const agents = describing.signal;
      current.done = runQueue(db, settings.file, { ...settings, ...(stage && settings.stage), sync: stage && !packs, listOnly: listing, only: run.only, usage, signal: stop.signal, agents, busy,
        onLog: line => send('log', `${today()} ${line}`), onStatus: ({ lines, live, fab }) => {
          Object.assign(current, { status: lines, live, updatedAt: Date.now(), fab });
          send('job', view());
        } })
        .then(() => { current.state = 'done'; },
          error => Object.assign(current, stop.signal.aborted ? { state: 'stopped' } : { state: 'failed', error: error.message }))
        .finally(() => {
          current.endedAt = Date.now();
          send('job', view());
          // An agent chosen meanwhile describes what this run brought in.
          if (agents.aborted && settings.visions.length && !listing && current.state === 'done' && !stop.signal.aborted) this.start({});
        });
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
      res.write(snapshot());
    },
  };
}
