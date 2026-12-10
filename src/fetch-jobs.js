import { randomUUID } from 'node:crypto';
import { applyFetch } from './fetch.js';

export function fetchJobs(db, fetching) {
  const recent = new Map();
  const pages = new Set();
  let current = null;
  let active = null;
  let controller;
  let shuttingDown = false;
  const list = () => ({ jobs: [...recent.values()].reverse() });
  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  function publish(job) {
    if (!pages.size) return;
    const message = frame('job', job);
    for (const page of pages) if (!page.write(message)) page.destroy();
  }
  return {
    list,
    get: id => id ? recent.get(id) : current,
    enqueue(target, makePlan) {
      if (shuttingDown) throw new Error('The server is shutting down');
      if (!fetching) throw new Error('Start serve with --stage-worker, --scratch and --cache to apply fetches');
      if ([...recent.values()].filter(job => !job.endedAt).length >= 16) return null;
      const plan = makePlan();
      const picked = plan.download ? [] : [...plan.packs.flatMap(pack => pack.picked.map(path => path.split('.').at(-1))),
        ...(plan.generated ?? []).map(item => item.path)];
      const job = { id: randomUUID(), project: target.project, ...(plan.download && { download: plan.download.pack }), source: target.source === 'cli' ? 'cli' : 'page',
        assets: picked.length, picked, packs: plan.packs.map(p => p.title ?? p.pack), state: 'queued', progress: [],
        phases: [{ name: 'queued', startedAt: Date.now() }] };
      recent.set(job.id, job);
      if (recent.size > 32) recent.delete(recent.keys().next().value);
      publish(job);
      const previous = active;
      const task = (async () => {
        if (previous) await previous;
        current = job;
        const stop = controller = new AbortController();
        const phase = (name, details = {}) => {
          const last = job.phases.at(-1);
          if (last.name === name && last.pack === details.pack) Object.assign(last, details);
          else job.phases.push({ name, startedAt: Date.now(), ...details });
          publish(job);
        };
        try {
          if (shuttingDown) {
            stop.abort(new Error('Fetch interrupted by server shutdown'));
            stop.signal.throwIfAborted();
          }
          Object.assign(job, { state: 'running', startedAt: Date.now() });
          publish(job);
          // An earlier job may have copied some of the same packages while this one waited.
          const result = await applyFetch(previous ? makePlan() : plan, { ...fetching, db, signal: stop.signal,
            onPhase: phase, onProgress: line => { job.progress.push(line); publish(job); } });
          job.phases.push({ name: 'done', startedAt: Date.now() });
          Object.assign(job, { state: 'done', result });
        } catch (error) {
          Object.assign(job, { state: stop.signal.aborted ? 'stopped' : 'failed', error: error.message,
            ...(error.workspace && { workspace: error.workspace }) });
        } finally {
          job.endedAt = Date.now();
          publish(job);
        }
      })();
      active = task;
      void task.then(() => { if (active === task) active = null; });
      return job;
    },
    follow(res) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      pages.add(res);
      const heartbeat = setInterval(() => { if (!res.write(': heartbeat\n\n')) res.destroy(); }, 20_000).unref();
      res.on('close', () => { pages.delete(res); clearInterval(heartbeat); });
      res.write(frame('snapshot', list()));
    },
    stop(id) {
      if (!current || current.id !== id || current.state !== 'running') throw new Error('That fetch is no longer running');
      const phase = current.phases.at(-1).name;
      if (phase === 'retaining') throw new Error('Let the kept copy finish saving');
      if (['copying', 'rescanning'].includes(phase)) throw new Error('Let the current copy and rescan finish');
      current.state = 'stopping';
      controller.abort(new Error('Fetch stopped from the page'));
      publish(current);
    },
    shutdown() {
      shuttingDown = true;
      controller?.abort(new Error('Fetch interrupted by server shutdown'));
      return active;
    },
  };
}
