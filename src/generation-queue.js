import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const minute = 60_000;
const keepChoices = [0, 10, 60, null];

// The one line everything that needs the GPU waits in, so sounds, meshes and motions run one at a time, and the one model
// that stays loaded between them. Grouped, jobs for the loaded model go first, since switching takes minutes.
export function generationQueue(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS model_loads (id TEXT PRIMARY KEY, seconds REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS generation_settings (id INTEGER PRIMARY KEY CHECK (id = 1), keepMinutes INTEGER, grouped INTEGER NOT NULL);
    INSERT OR IGNORE INTO generation_settings VALUES (1, 10, 1)`);
  const settings = () => db.prepare('SELECT keepMinutes, grouped FROM generation_settings').get();
  const waiting = [];
  let running;
  let model;
  let timer;

  // needs is the model a job runs. Jobs without any fit in anywhere.
  function nextOf(jobs, loaded, grouped) {
    const found = grouped ? jobs.findIndex(({ needs }) => !needs || needs === loaded) : 0;
    return jobs.splice(Math.max(found, 0), 1)[0];
  }

  function plan(grouped) {
    const jobs = [...waiting];
    const order = [];
    let loaded = running?.needs ?? model?.id;
    while (jobs.length) {
      const { id, needs } = nextOf(jobs, loaded, grouped);
      order.push({ id, model: needs, loads: Boolean(needs) && needs !== loaded });
      loaded = needs ?? loaded;
    }
    return order;
  }

  const loadSeconds = () => Object.fromEntries(db.prepare('SELECT id, seconds FROM model_loads').all().map(({ id, seconds }) => [id, seconds]));

  function stopTimer() {
    clearTimeout(timer);
    if (model) model.unloadsAt = undefined;
  }

  // Starts the countdown to unload once nothing runs or waits.
  function rest() {
    stopTimer();
    if (running || waiting.length || model?.state !== 'ready') return;
    const { keepMinutes } = settings();
    if (keepMinutes === null) return;
    // One loaded by hand waits for its first job, also when none is kept after a job.
    const wait = (keepMinutes || (model.used ? 0 : 10)) * minute;
    model.unloadsAt = Date.now() + wait;
    timer = setTimeout(() => model?.unload(), wait).unref();
  }

  async function run() {
    if (running) return;
    while (waiting.length) {
      const { grouped } = settings();
      running = nextOf(waiting, model?.id, grouped);
      stopTimer();
      const { id, work, resolve, reject } = running;
      const result = await Promise.resolve().then(work).then(value => () => resolve(value), error => () => reject(error));
      if (model && id) model.used = true;
      result();
      running = undefined;
    }
    rest();
  }

  return {
    // Resolves with what work returns. Without an id it holds the line and isn't a job. A job that takes several turns
    // is only in line for its next one. Who is stopped while waiting leaves at once.
    add(id, work, { needs, signal } = {}) {
      const job = { id, work, needs, ...Promise.withResolvers() };
      waiting.push(job);
      signal?.addEventListener('abort', () => {
        if (waiting.includes(job)) waiting.splice(waiting.indexOf(job), 1);
        if (job !== running) job.reject(signal.reason);
      }, { once: true });
      queueMicrotask(run);
      return job.promise;
    },
    done: () => Promise.allSettled([running, ...waiting].map(job => job?.promise)),
    rest,
    loaded: () => model,
    // Whoever runs a model says how it is: loading, ready, unloading or off. Only its own, once another took over.
    tell(id, state, unload) {
      if (['off', 'unloading'].includes(state) && model?.unload !== unload) return;
      stopTimer();
      if (state === 'ready' && model?.state === 'loading') {
        db.prepare('INSERT OR REPLACE INTO model_loads VALUES (?, ?)').run(id, (Date.now() - model.since) / 1000);
      }
      if (state === 'off') model = undefined;
      else if (state === 'loading') model = { id, state, unload, since: Date.now(), used: false };
      else model.state = state;
    },
    holds(gigabytes) { if (model) model.gigabytes = gigabytes; },
    async makeRoom(id) { if (model && model.id !== id) await model.unload(); },
    change({ keepMinutes, grouped }) {
      if (keepMinutes !== undefined) {
        if (!keepChoices.includes(keepMinutes)) throw new Error('Choose how long a model stays loaded: 0, 10 or 60 minutes, or null for always');
        db.prepare('UPDATE generation_settings SET keepMinutes = ?').run(keepMinutes);
        if (model) model.used = true;
        rest();
      }
      if (grouped !== undefined) db.prepare('UPDATE generation_settings SET grouped = ?').run(Number(Boolean(grouped)));
    },
    list() {
      const { keepMinutes, grouped } = settings();
      const seconds = loadSeconds();
      const loading = order => order.reduce((sum, job) => sum + (job.loads ? seconds[job.model] ?? 0 : 0), 0);
      const order = plan(Boolean(grouped));
      return {
        model: model && { id: model.id, state: model.state, unloadsAt: model.unloadsAt },
        working: Boolean(running),
        keepMinutes, grouped: Boolean(grouped), order, loadSeconds: seconds,
        // What grouping saves, also while it is off.
        savesSeconds: loading(plan(false)) - loading(plan(true)),
      };
    },
    // The model's share is what it held after its last request, so it says nothing while a job runs.
    async memory() {
      try {
        const { stdout } = await promisify(execFile)('nvidia-smi', ['--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'], { windowsHide: true });
        const [used, total] = stdout.split('\n')[0].split(',').map(mebibytes => Number(mebibytes) / 1024);
        const held = running || model?.state !== 'ready' ? undefined : model.gigabytes;
        return { used, total, model: held === undefined ? undefined : Math.min(held, used) };
      } catch { return undefined; }
    },
  };
}

// A line of its own for work that needs no GPU, one at a time, first come first served.
export function onlineQueue() {
  let last = Promise.resolve();
  return (work, signal) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    last = last.then(() => signal.aborted ? undefined : work().then(resolve, reject));
    return promise;
  };
}
