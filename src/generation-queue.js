import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stepTimes } from './step-times.js';

const minute = 60_000;
const keepChoices = [0, 10, 60, null];

// The one line everything that needs the GPU waits in, so sounds, meshes and motions run one at a time, and the one model
// that stays loaded between them. Grouped, jobs for the loaded model go first, since switching takes minutes.
export function generationQueue(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS generation_settings (id INTEGER PRIMARY KEY CHECK (id = 1), keepMinutes INTEGER, grouped INTEGER NOT NULL);
    INSERT OR IGNORE INTO generation_settings VALUES (1, 10, 1)`);
  const settings = () => db.prepare('SELECT keepMinutes, grouped FROM generation_settings').get();
  const times = stepTimes(db);
  const waiting = [];
  let running;
  let model;
  let timer;
  let gpuRead;
  let gpuCache;

  // needs is the model a job runs. Jobs without any fit in anywhere.
  function nextOf(jobs, loaded, grouped) {
    const found = grouped ? jobs.findIndex(({ needs }) => !needs || needs === loaded) : 0;
    return jobs.splice(Math.max(found, 0), 1)[0];
  }

  function planOrder(grouped) {
    const jobs = [...waiting];
    const order = [];
    let loaded = running?.needs ?? model?.id;
    while (jobs.length) {
      const { job, needs } = nextOf(jobs, loaded, grouped);
      const ahead = job ? stepsAhead(job) : [];
      const end = ahead.findIndex(({ turn }) => turn !== ahead[0].turn);
      const steps = timed(end < 0 ? ahead : ahead.slice(0, end), loaded);
      order.push({ id: job?.id, model: needs, loads: Boolean(needs) && needs !== loaded, steps, later: end < 0 ? [] : timed(ahead.slice(end), needs ?? loaded) });
      loaded = needs ?? loaded;
    }
    return order;
  }

  // Steps with the models that have to load for them, and how long each usually takes, unknown before the first time.
  function timed(steps, loaded) {
    return steps.flatMap(step => {
      const load = step.model && step.model !== loaded && { id: `load ${step.model}`, loads: step.model, turn: step.turn, time: `load ${step.model}` };
      loaded = step.model ?? loaded;
      return load ? [load, step] : [step];
    }).map(step => {
      const usual = times.usual(step.time);
      return { ...step, usual: usual && usual * (step.count ?? 1) };
    });
  }

  const stepsAhead = job => (job.steps ?? []).filter(({ startedAt, loads }) => !startedAt && !loads);
  const currentStep = job => job?.steps?.findLast(({ startedAt, endedAt }) => startedAt && !endedAt);

  // What a job does from now on, in order: id is for next and reach, name for people and time for comparing it with
  // earlier ones. model is loaded for it, count is how many things it makes, when they take their time each, and steps
  // with the same turn run without letting other jobs go between.
  function plan(job, steps) {
    job.steps = [...(job.steps ?? []).filter(({ startedAt }) => startedAt), ...timed(steps, model?.state === 'ready' ? model.id : undefined)];
  }

  // Only what went well says something about the usual time.
  function endStep(job, well = true) {
    const step = currentStep(job);
    if (!step) return;
    step.endedAt = Date.now();
    // tell logs loading, also when it was done by hand.
    if (well && !step.loads) times.log(step.time, ((step.endedAt - step.startedAt) / 1000 - (step.loading ?? 0)) / (step.count ?? 1));
  }

  // Steps in between turned out not to be needed.
  function beginStep(job, at) {
    endStep(job);
    const from = job.steps.findLastIndex(({ startedAt }) => startedAt) + 1;
    job.steps.splice(from, at - from);
    job.steps[from].startedAt = Date.now();
  }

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
      const { job, work, resolve, reject } = running;
      // Other jobs may have changed the model since it was planned.
      if (job) plan(job, stepsAhead(job));
      const result = await Promise.resolve().then(work).then(
        value => { endStep(job); return () => resolve(value); },
        error => { endStep(job, false); return () => reject(error); });
      if (model && job) model.used = true;
      result();
      running = undefined;
    }
    rest();
  }

  return {
    // Resolves with what work returns. Without a job it holds the line and isn't a job. A job that takes several turns
    // is only in line for its next one. Who is stopped while waiting leaves at once.
    add(job, work, { needs, signal } = {}) {
      const turn = { job, work, needs, ...Promise.withResolvers() };
      waiting.push(turn);
      signal?.addEventListener('abort', () => {
        if (waiting.includes(turn)) waiting.splice(waiting.indexOf(turn), 1);
        if (turn !== running) turn.reject(signal.reason);
      }, { once: true });
      queueMicrotask(run);
      return turn.promise;
    },
    plan, endStep,
    // These come next in a job, whether they were planned or turned out to be needed.
    next(job, steps) {
      const ahead = stepsAhead(job);
      const at = ahead.findIndex(({ id }) => id === steps[0].id);
      plan(job, at < 0 ? [...steps, ...ahead] : ahead.slice(at));
    },
    // The job is about to do a step, or has just begun it. Without its model, loading that comes first.
    reach(job, id) {
      const at = (job.steps ?? []).findIndex(step => step.id === id && !step.startedAt);
      if (at < 0) return;
      const before = job.steps[at - 1];
      const loads = before?.loads && !before.startedAt && (model?.id !== before.loads || model.state !== 'ready');
      beginStep(job, loads ? at - 1 : at);
    },
    done: () => Promise.allSettled([running, ...waiting].map(turn => turn?.promise)),
    rest,
    loaded: () => model,
    // Whoever runs a model says how it is: loading, ready, unloading or off. Only its own, once another took over.
    tell(id, state, unload) {
      if (['off', 'unloading'].includes(state) && model?.unload !== unload) return;
      stopTimer();
      if (state === 'ready' && model?.state === 'loading') {
        times.log(`load ${id}`, (Date.now() - model.since) / 1000);
        const job = running?.job;
        const step = currentStep(job);
        if (step?.loads) beginStep(job, job.steps.indexOf(step) + 1);
        // Loading in the middle of a step isn't part of its usual time.
        else if (step) step.loading = (Date.now() - Math.max(model.since, step.startedAt)) / 1000;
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
      const seconds = times.loads();
      const loading = order => order.reduce((sum, job) => sum + (job.loads ? seconds[job.model] ?? 0 : 0), 0);
      const order = planOrder(Boolean(grouped));
      return {
        model: model && { id: model.id, state: model.state, unloadsAt: model.unloadsAt },
        working: Boolean(running), running: running?.job?.id,
        keepMinutes, grouped: Boolean(grouped), order, loadSeconds: seconds,
        // What grouping saves, also while it is off.
        savesSeconds: loading(planOrder(false)) - loading(planOrder(true)),
      };
    },
    // The model's share is what it held after its last request, so it says nothing while a job runs.
    async memory() {
      const now = Date.now();
      if (!gpuCache || now - gpuCache.at > 2000) {
        gpuRead ??= promisify(execFile)('nvidia-smi', ['--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'], { windowsHide: true })
          .then(({ stdout }) => {
            const [used, total] = stdout.split('\n')[0].split(',').map(mebibytes => Number(mebibytes) / 1024);
            gpuCache = { at: Date.now(), used, total };
            return gpuCache;
          }, () => { gpuCache = { at: Date.now(), failed: true }; return gpuCache; })
          .finally(() => { gpuRead = undefined; });
        await gpuRead;
      }
      if (!gpuCache || gpuCache.failed) return undefined;
      const held = running || model?.state !== 'ready' ? undefined : model.gigabytes;
      return { used: gpuCache.used, total: gpuCache.total, model: held === undefined ? undefined : Math.min(held, gpuCache.used) };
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
