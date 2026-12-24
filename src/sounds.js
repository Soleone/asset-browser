import { join } from 'node:path';
import { startAudioWorker } from './audio-worker.js';
import { saveSoundCaption, saveSoundVector } from './catalog.js';
import { inputOf, pending, record, redoneFirst, steps } from './steps.js';

// The audio models run in Python, in the environment audio/README.md sets up in the folder ASSET_BROWSER_AUDIO_MODELS
// names. ASSET_BROWSER_AUDIO_WORKER names a Node script that stands in for the worker (tests use a fake).
export function startWorker(task, signal) {
  const fake = process.env.ASSET_BROWSER_AUDIO_WORKER;
  const models = process.env.ASSET_BROWSER_AUDIO_MODELS;
  const python = models && join(models, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  if (!fake && !models) throw new Error('set audioModels in the settings to the folder audio/README.md sets up');
  return startAudioWorker({ task, module: 'worker', python, fake, signal,
    env: models && { HF_HOME: join(models, 'hf') } });
}

const tasks = {
  similar: { worker: 'vector', save: (db, asset, { vector }) => saveSoundVector(db, asset, Float32Array.from(vector)) },
  listen: { worker: 'caption', save: (db, asset, { caption }) => saveSoundCaption(db, asset, steps.listen.version, caption) },
};

// Runs a sound step on every sound it hasn't heard yet. The worker starts only when there is work, since loading a
// model takes a while and most of the GPU.
export async function hearSounds(db, previewDir, step, { log, signal, onProgress }) {
  // A redone pack goes first, then the pack with the fewest left, so packs finish one by one.
  const targets = db.prepare(`SELECT id, path, media, ${inputOf(step)} FROM assets a WHERE a.kind = 'sound' AND ${pending(step)}
    ORDER BY ${redoneFirst('a.pack')}, count(*) OVER (PARTITION BY pack), pack, path`).all();
  const done = { heard: 0, failed: 0 };
  if (!targets.length) return done;
  onProgress({ loading: true, total: targets.length, finished: 0 });
  const { worker: task, save } = tasks[step];
  const worker = startWorker(task, signal);
  try {
    const { ready } = await worker.next();
    log(`${step} runs on ${targets.length} sounds (${ready})`);
    const progress = { loading: false, total: targets.length, finished: 0 };
    onProgress(progress);
    for (const asset of targets) {
      signal.throwIfAborted();
      const answer = await worker.ask(join(previewDir, asset.input));
      if (answer.error) {
        record(db, step, asset, steps[step].version, answer.error);
        log(`${step} failed on ${asset.path}: ${answer.error}`);
        done.failed++;
      } else if (save(db, asset, answer)) done.heard++;
      progress.finished++;
    }
  } finally { await worker.close(); }
  return done;
}
