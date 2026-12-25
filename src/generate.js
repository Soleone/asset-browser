import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, existsSync, linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { assetAt } from './catalog.js';
import { startAudioWorker } from './audio-worker.js';
import { indexFolderSound } from './folders.js';
import { approvedDirection } from './direction.js';
import { generationQueue } from './generation-queue.js';
import { modelHost } from './model-host.js';
import { startWorker } from './sounds.js';

const model = 'stabilityai/stable-audio-3-medium';
/** What the queue calls the sound model. */
export const soundModel = 'audio';
const maxSeed = 2 ** 32 - 1;

export function soundRequest({ pack, prompt, duration = 3, takes = 1, seed, stereo = false }) {
  if (typeof pack !== 'string' || !pack) throw new Error('Choose a custom pack');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) throw new Error('Enter a prompt of 1 to 2000 characters');
  if (!Number.isFinite(duration) || duration < 0.5 || duration > 30) throw new Error('Duration must be from 0.5 to 30 seconds');
  if (!Number.isInteger(takes) || takes < 1 || takes > 4) throw new Error('Choose 1 to 4 takes');
  if (seed !== undefined && (!Number.isInteger(seed) || seed < 0 || seed + takes - 1 > maxSeed)) {
    throw new Error(`Seed and all subsequent takes must be integers from 0 to ${maxSeed}`);
  }
  if (typeof stereo !== 'boolean') throw new Error('Choose mono or stereo');
  return { pack, prompt: prompt.trim(), duration, takes, seed, stereo };
}

// Publish the take last so a scanner never sees it without its metadata. A hard link reserves the final name
// without overwriting an existing file, even when two processes generate the same take.
export function publishTake(directory, temporary, metadata, extension = '.wav') {
  const slug = metadata.prompt.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 5).join('-').slice(0, 60) || metadata.kind || 'sound';
  for (let copy = 1; ; copy++) {
    const file = join(directory, `${slug}_${metadata.seed}${copy === 1 ? '' : `-${copy}`}${extension}`);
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

function soundDirection(input, direction) {
  const approved = approvedDirection('Sound', input.prompt, direction);
  // Validate worker limits without replacing the reviewed text with a trimmed display name.
  soundRequest({ ...input, prompt: approved.effective });
  return approved;
}

export function generationJobs(db, previews, packs, { generatePython, meshModels } = {}) {
  const modelRoot = process.env.SUPPLYDROP_AUDIO_MODELS;
  const fake = process.env.SUPPLYDROP_GENERATE_WORKER;
  const windows = process.platform === 'win32';
  const installed = modelRoot && join(modelRoot, 'generate', ...(windows ? ['windows', '.venv', 'Scripts', 'python.exe'] : ['.venv', 'bin', 'python']));
  const windowsCache = windows && modelRoot && join(modelRoot, 'generate', 'windows', 'hub');
  const env = { HF_HUB_OFFLINE: '1', ...(modelRoot && { HF_HOME: process.env.HF_HOME ?? join(modelRoot, 'hf') }),
    ...(windowsCache && existsSync(windowsCache) && !process.env.HF_HUB_CACHE && { HF_HUB_CACHE: windowsCache }) };
  // Installed from Models, next to the others. It can appear while the app runs.
  const place = () => {
    const own = meshModels && modelHost(meshModels).native && join(meshModels, 'stable-audio');
    const python = generatePython ?? installed;
    if (python && existsSync(python)) return { python, env };
    if (own && existsSync(own) && !existsSync(join(own, '.installing'))) return { python: join(own, 'env', 'Scripts', 'python.exe'), env: { HF_HUB_OFFLINE: '1', HF_HOME: join(own, 'hf') } };
  };
  const setup = () => fake || place() ? null : 'Set up Stable Audio 3 Medium in the generation Python environment (see audio/README.md).';
  const recent = new Map();
  const drafts = new Map();
  const picks = new Set();
  const pages = new Set();
  const closing = new AbortController();
  const queue = generationQueue(db);
  let worker;
  let draining;
  let loading;
  const hasJobs = () => [...recent.values()].some(job => !job.endedAt);
  const list = () => ({ jobs: [...recent.values()].reverse().filter(job => !drafts.get(job.id)?.discarded), setup: setup() });
  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const broadcast = (event, data) => {
    for (const page of pages) if (!page.write(frame(event, data))) page.destroy();
  };
  const publish = job => broadcast('job', job);
  const unload = () => {
    if (!worker) return draining;
    const old = worker;
    worker = undefined;
    queue.tell(soundModel, 'unloading', unload);
    draining = old.close().finally(() => {
      draining = undefined;
      queue.tell(soundModel, 'off', unload);
    });
    return draining;
  };
  const warm = () => {
    closing.signal.throwIfAborted();
    const missing = setup();
    if (missing) throw new Error(missing);
    if (loading) return loading;
    if (worker) return;
    loading = (async () => {
      await draining;
      await queue.makeRoom(soundModel);
      closing.signal.throwIfAborted();
      queue.tell(soundModel, 'loading', unload);
      worker = startAudioWorker({ task: 'generation', module: 'generate', fake, ...place(), signal: closing.signal });
      const answer = await worker.next();
      if (!answer.ready) throw new Error(answer.error || 'The generator did not report that it was ready');
      queue.tell(soundModel, 'ready', unload);
      queue.holds(answer.gb);
    })().catch(async error => {
      await unload();
      throw error;
    }).finally(() => {
      loading = undefined;
      queue.rest();
    });
    return loading;
  };

  function removeDraft(id) {
    const draft = drafts.get(id);
    if (draft) rmSync(draft.directory, { recursive: true, force: true });
    drafts.delete(id);
    recent.delete(id);
  }

  function discard(id) {
    const draft = drafts.get(id);
    if (!draft) return;
    const job = recent.get(id);
    if (job.endedAt) return removeDraft(id);
    draft.discarded = true;
  }

  async function saveTake(pack, directory, temporary, metadata) {
    const file = publishTake(directory, temporary, metadata);
    try { await indexFolderSound(db, previews, pack, file); }
    catch (error) {
      rmSync(file, { force: true });
      rmSync(`${file}.json`, { force: true });
      throw error;
    }
    const path = basename(file);
    const asset = assetAt(db, pack, path, previews);
    return { pack, path, file, seed: metadata.seed, preview: `/previews/${basename(asset.media.find(entry => entry.role === 'audio').file)}` };
  }

  // Scores each take against the description. The takes are fine without it, so a missing model only costs the scores.
  async function compare(job, draft) {
    queue.reach(job, 'compare');
    job.progress = 'Comparing the takes with your description';
    publish(job);
    try {
      const judge = startWorker('match', closing.signal);
      try {
        await judge.next();
        const files = job.results.map(({ id, file }) => file ?? draft.takes.get(id).temporary);
        const { matches, error } = await judge.ask(JSON.stringify({ text: job.prompt, files }));
        if (error) throw new Error(error);
        job.results.forEach((result, i) => { result.match = matches[i]; });
      } finally { await judge.close(); }
    } catch (error) {
      queue.endStep(job, false);
      console.error(`Takes were not compared: ${error.message}`);
    }
  }

  async function run(job, direction) {
    const draft = drafts.get(job.id);
    const stopped = () => job.state === 'stopping' || closing.signal.aborted || draft?.discarded;
    try {
      if (stopped()) return;
      job.state = 'running';
      job.startedAt = Date.now();
      queue.reach(job, 'take 1');
      if (loading || !worker) {
        job.progress = 'Loading Stable Audio 3 Medium';
        publish(job);
      }
      await warm();
      for (let i = 0; i < job.takes && !stopped(); i++) {
        queue.reach(job, `take ${i + 1}`);
        job.progress = `Generating take ${i + 1} of ${job.takes}`;
        publish(job);
        const { directory } = packs.target(job.pack);
        const id = randomUUID();
        const temporary = join(draft?.directory ?? directory, `.${id}.part`);
        try {
          const seed = job.seed === undefined ? undefined : job.seed + i;
          const answer = await worker.ask(JSON.stringify({ prompt: direction?.effective ?? job.prompt, duration: job.duration, seed, stereo: job.stereo, out: temporary }));
          if (answer.error) throw new Error(answer.error);
          queue.holds(answer.gb);
          if (answer.file !== temporary || !Number.isInteger(answer.seed) || answer.seed < 0 || answer.seed > maxSeed
            || (seed !== undefined && seed !== answer.seed)) throw new Error('Invalid response from the generation worker');
          if (closing.signal.aborted || draft?.discarded) break;
          const metadata = { prompt: job.prompt, seed: answer.seed, duration: job.duration, ...(job.stereo && { stereo: true }), model, createdAt: new Date().toISOString() };
          if (direction) metadata.direction = direction;
          if (draft) {
            const { convertMedia } = await import('./media.js');
            const { bytes } = await convertMedia('audio', temporary);
            if (closing.signal.aborted || draft.discarded) break;
            draft.takes.set(id, { temporary, metadata, bytes });
            job.results.push({ id, seed: answer.seed, preview: `/api/generate/preview/${job.id}/${id}` });
          } else {
            if (packs.target(job.pack).directory !== directory) throw new Error('The custom pack moved during generation');
            job.results.push(await saveTake(job.pack, directory, temporary, metadata));
          }
          publish(job);
        } finally { if (!draft?.takes.has(id)) rmSync(temporary, { force: true }); }
      }
      if (job.results.length > 1 && !stopped()) await compare(job, draft);
    } catch (error) {
      job.error = String(error.stderr || error.message).trim();
      await unload();
    } finally {
      job.state = stopped() ? 'stopped' : job.error ? 'failed' : 'done';
      job.progress = job.state === 'done' ? (draft ? 'Ready to preview' : 'Saved to pack') : job.state === 'stopped' ? 'Stopped' : 'Generation failed';
      job.endedAt = Date.now();
      queue.endStep(job, job.state === 'done');
      if (draft?.discarded) removeDraft(job.id);
      else publish(job);
    }
  }

  return {
    busy: () => Boolean(loading) || hasJobs() || picks.size > 0,
    list, unload, warm, queue,
    useFolder(folder) { meshModels = folder; },
    // Leaves the GPU to another job, also while the model is still loading for a sound tab just opened.
    async release() {
      await loading?.catch(() => {});
      await unload();
    },
    enqueue(input, { draft = false, replace, direction } = {}) {
      closing.signal.throwIfAborted();
      const missing = setup();
      if (missing) throw new Error(missing);
      const active = [...recent.values()].filter(job => !job.endedAt).length;
      if (active >= 8) throw new Error('The generation queue is full');
      const spec = soundRequest(input);
      // Trusted local adapter only. Keep the original prompt for naming and never broadcast notes.
      const snapshot = direction && soundDirection(input, direction);
      const job = { ...spec, pack: packs.target(spec.pack).pack, id: randomUUID(), state: 'queued', progress: 'Queued', queuedAt: Date.now(), results: [] };
      if (draft) {
        drafts.set(job.id, { directory: mkdtempSync(join(tmpdir(), 'supplydrop-takes-')), takes: new Map() });
        discard(replace);
      }
      recent.set(job.id, job);
      if (recent.size > 24) removeDraft([...recent.values()].find(job => job.endedAt).id);
      publish(job);
      queue.plan(job, [...Array.from({ length: job.takes }, (_, i) => ({ id: `take ${i + 1}`, name: `Generate take ${i + 1}`, time: 'sound', model: soundModel })),
        ...(job.takes > 1 ? [{ id: 'compare', name: 'Compare the takes', time: 'compare' }] : [])]);
      queue.add(job, () => run(job, snapshot), { needs: soundModel });
      return job;
    },
    wait: queue.done,
    discard,
    preview(id, take) {
      const draft = drafts.get(id);
      return !draft?.discarded && draft?.takes.get(take)?.bytes;
    },
    async pick({ id, take }) {
      closing.signal.throwIfAborted();
      const job = recent.get(id);
      const draft = drafts.get(id);
      const audio = draft?.takes.get(take);
      if (!audio || draft.discarded) throw new Error('That take is no longer available');
      const current = job.results.find(result => result.id === take);
      if (current.path) return current;
      if (audio.saving) throw new Error('That take is already being saved');
      const { directory } = packs.target(job.pack);
      const staged = join(directory, `.${randomUUID()}.part`);
      const saving = (async () => {
        try {
          copyFileSync(audio.temporary, staged, constants.COPYFILE_EXCL);
          const saved = { ...current, ...await saveTake(job.pack, directory, staged, audio.metadata), preview: current.preview };
          rmSync(audio.temporary, { force: true });
          job.results = job.results.map(result => result.id === take ? saved : result);
          if (drafts.has(id) && !draft.discarded) publish(job);
          return saved;
        } finally { rmSync(staged, { force: true }); }
      })();
      audio.saving = true;
      picks.add(saving);
      try { return await saving; }
      finally {
        audio.saving = false;
        picks.delete(saving);
      }
    },
    forget({ pack, path }) {
      for (const job of recent.values()) {
        const results = job.results.filter(take => take.pack !== pack || take.path !== path);
        if (results.length === job.results.length) continue;
        for (const take of job.results) if (!results.includes(take)) drafts.get(job.id)?.takes.delete(take.id);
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
      await queue.done();
      await Promise.allSettled(picks);
      for (const id of drafts.keys()) removeDraft(id);
      await closed;
    },
  };
}
