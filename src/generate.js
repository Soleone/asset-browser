import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { assetAt } from './catalog.js';
import { startAudioWorker } from './audio-worker.js';
import { indexFolderSound } from './folders.js';

const model = 'stabilityai/stable-audio-3-medium';
const maxSeed = 2 ** 32 - 1;

function request({ pack, prompt, duration = 3, takes = 1, seed }) {
  if (typeof pack !== 'string' || !pack) throw new Error('Choose a custom pack');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) throw new Error('Enter a prompt of 1 to 2000 characters');
  if (!Number.isFinite(duration) || duration < 0.5 || duration > 30) throw new Error('Duration must be from 0.5 to 30 seconds');
  if (!Number.isInteger(takes) || takes < 1 || takes > 4) throw new Error('Choose 1 to 4 takes');
  if (seed !== undefined && (!Number.isInteger(seed) || seed < 0 || seed + takes - 1 > maxSeed)) {
    throw new Error(`Seed and all subsequent takes must be integers from 0 to ${maxSeed}`);
  }
  return { pack, prompt: prompt.trim(), duration, takes, seed };
}

// Publish the WAV last so a scanner never sees it without its metadata. A hard link reserves the final name
// without overwriting an existing file, even when two processes generate the same take.
function publishTake(directory, temporary, metadata) {
  const slug = metadata.prompt.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 5).join('-').slice(0, 60) || 'sound';
  for (let copy = 1; ; copy++) {
    const file = join(directory, `${slug}_${metadata.seed}${copy === 1 ? '' : `-${copy}`}.wav`);
    if (existsSync(file)) continue;
    const sidecar = `${file}.json`;
    try { writeFileSync(sidecar, JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx' }); }
    catch (error) { if (error.code === 'EEXIST') continue; throw error; }
    try { linkSync(temporary, file); }
    catch (error) {
      rmSync(sidecar, { force: true });
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    return file;
  }
}

export function generationJobs(db, previews, packs, configuredPython) {
  const modelRoot = process.env.ASSET_BROWSER_AUDIO_MODELS;
  const fake = process.env.ASSET_BROWSER_GENERATE_WORKER;
  const windows = process.platform === 'win32';
  const installed = modelRoot && join(modelRoot, 'generate', ...(windows ? ['windows', '.venv', 'Scripts', 'python.exe'] : ['.venv', 'bin', 'python']));
  const python = configuredPython ?? installed;
  const windowsCache = windows && modelRoot && join(modelRoot, 'generate', 'windows', 'hub');
  const env = { HF_HUB_OFFLINE: '1', ...(modelRoot && { HF_HOME: process.env.HF_HOME ?? join(modelRoot, 'hf') }),
    ...(windowsCache && existsSync(windowsCache) && !process.env.HF_HUB_CACHE && { HF_HUB_CACHE: windowsCache }) };
  const setup = () => fake || (python && existsSync(python)) ? null : 'Set up Stable Audio 3 Medium in the generation Python environment (see audio/README.md).';
  const recent = new Map();
  const pages = new Set();
  const closing = new AbortController();
  let tail = Promise.resolve();
  let worker;
  let idle;
  let draining;
  let loading;
  const hasJobs = () => [...recent.values()].some(job => !job.endedAt);
  const modelState = () => loading ? 'loading' : draining ? 'unloading' : worker ? 'ready' : 'off';
  const list = () => ({ jobs: [...recent.values()].reverse(), setup: setup(), model: modelState() });
  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const broadcast = (event, data) => {
    for (const page of pages) if (!page.write(frame(event, data))) page.destroy();
  };
  const publish = job => broadcast('job', job);
  const publishModel = () => broadcast('model', modelState());
  const unload = () => {
    clearTimeout(idle);
    if (!worker) return draining;
    const old = worker;
    worker = undefined;
    draining = old.close().finally(() => {
      draining = undefined;
      publishModel();
    });
    publishModel();
    return draining;
  };
  const resetIdle = () => {
    clearTimeout(idle);
    if (worker && !hasJobs()) idle = setTimeout(unload, 5 * 60_000).unref();
  };
  const warm = () => {
    closing.signal.throwIfAborted();
    const missing = setup();
    if (missing) throw new Error(missing);
    if (loading) return loading;
    if (worker) return resetIdle();
    loading = (async () => {
      await draining;
      closing.signal.throwIfAborted();
      worker = startAudioWorker({ task: 'generation', module: 'generate', python, fake, env, signal: closing.signal });
      const answer = await worker.next();
      if (!answer.ready) throw new Error(answer.error || 'The generator did not report that it was ready');
    })().catch(async error => {
      await unload();
      throw error;
    }).finally(() => {
      loading = undefined;
      resetIdle();
      publishModel();
    });
    publishModel();
    return loading;
  };

  async function run(job) {
    const stopped = () => job.state === 'stopping' || closing.signal.aborted;
    try {
      if (stopped()) return;
      job.state = 'running';
      clearTimeout(idle);
      if (modelState() !== 'ready') {
        job.progress = 'Loading Stable Audio 3 Medium';
        publish(job);
      }
      await warm();
      for (let i = 0; i < job.takes && !stopped(); i++) {
        job.progress = `Generating take ${i + 1} of ${job.takes}`;
        publish(job);
        const { directory } = packs.target(job.pack);
        const temporary = join(directory, `.${randomUUID()}.part`);
        try {
          const seed = job.seed === undefined ? undefined : job.seed + i;
          const answer = await worker.ask(JSON.stringify({ prompt: job.prompt, duration: job.duration, seed, out: temporary }));
          if (answer.error) throw new Error(answer.error);
          if (answer.file !== temporary || !Number.isInteger(answer.seed) || answer.seed < 0 || answer.seed > maxSeed
            || (seed !== undefined && seed !== answer.seed)) throw new Error('Invalid response from the generation worker');
          if (closing.signal.aborted) break;
          if (packs.target(job.pack).directory !== directory) throw new Error('The custom pack moved during generation');
          const file = publishTake(directory, temporary, { prompt: job.prompt, seed: answer.seed, duration: job.duration, model, createdAt: new Date().toISOString() });
          try { await indexFolderSound(db, previews, job.pack, file); }
          catch (error) {
            rmSync(file, { force: true });
            rmSync(`${file}.json`, { force: true });
            throw error;
          }
          const path = basename(file);
          const asset = assetAt(db, job.pack, path, previews);
          job.results.push({ pack: job.pack, path, file, seed: answer.seed, preview: `/previews/${basename(asset.media.find(entry => entry.role === 'audio').file)}` });
          publish(job);
        } finally { rmSync(temporary, { force: true }); }
      }
    } catch (error) {
      job.error = String(error.stderr || error.message).trim();
      await unload();
    } finally {
      job.state = stopped() ? 'stopped' : job.error ? 'failed' : 'done';
      job.progress = job.state === 'done' ? 'Saved to pack' : job.state === 'stopped' ? 'Stopped' : 'Generation failed';
      job.endedAt = Date.now();
      resetIdle();
      publish(job);
    }
  }

  return {
    busy: () => Boolean(loading) || hasJobs(),
    list, unload, warm,
    async stopModel() {
      if (loading || hasJobs()) throw new Error('Wait until model loading or generation finishes before unloading');
      await unload();
    },
    enqueue(input) {
      closing.signal.throwIfAborted();
      const missing = setup();
      if (missing) throw new Error(missing);
      const active = [...recent.values()].filter(job => !job.endedAt).length;
      if (active >= 8) throw new Error('The generation queue is full');
      const spec = request(input);
      const job = { ...spec, pack: packs.target(spec.pack).pack, id: randomUUID(), state: 'queued', progress: 'Queued', results: [] };
      recent.set(job.id, job);
      if (recent.size > 24) recent.delete([...recent.values()].find(job => job.endedAt).id);
      publish(job);
      tail = tail.then(() => run(job));
      return job;
    },
    wait: () => tail,
    forget({ pack, path }) {
      for (const job of recent.values()) {
        const results = job.results.filter(take => take.pack !== pack || take.path !== path);
        if (results.length === job.results.length) continue;
        job.results = results;
        publish(job);
      }
    },
    stop(id) {
      const job = recent.get(id);
      if (!job || job.endedAt || job.state === 'stopping') throw new Error('That generation job is no longer running');
      job.state = 'stopping';
      job.progress = 'Stopping after the current take';
      publish(job);
    },
    follow(res) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      pages.add(res);
      const heartbeat = setInterval(() => { if (!res.write(': heartbeat\n\n')) res.destroy(); }, 20_000).unref();
      res.on('close', () => { pages.delete(res); clearInterval(heartbeat); });
      res.write(frame('snapshot', list()));
    },
    async shutdown() {
      const closed = unload();
      closing.abort(new Error('Generation interrupted'));
      for (const page of pages) page.end();
      pages.clear();
      await loading?.catch(() => {});
      await tail;
      await closed;
    },
  };
}
