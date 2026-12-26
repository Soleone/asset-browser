import { spawn } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { assetAt } from './catalog.js';
import { useUnrealBones } from './mesh-preview.js';
import { addMissingSizes, indexFolderGlb } from './folders.js';
import { uploadedCutout, uploadedPicture } from './mesh-reference.js';
import { modelHost } from './model-host.js';
import { nativePath } from './windows.js';
import { drawWithOpenAI, pictureBrief } from './openai-images.js';
import { planAssets, worldOf } from './asset-plan.js';
import { buildUntilGood, glowStrength } from './build-until-good.js';
import { judgeMesh, judgePictures, judgeSize } from './checks.js';
import { creatureBuilds, draftStore, foxBodies, headCounts, headFrom, medium, oneHeaded, steps, wanted } from './drafts.js';
import { finishedNote } from './finished-note.js';
import { soundModel } from './generate.js';
import { generationQueue, onlineQueue } from './generation-queue.js';
import { imageModels, meshModels as meshModelInfo, modelLibrary } from './generation-models.js';
import { askFirst, askedNames, defaultLlms } from './labelers.js';
import { masterAction, previewSource, saveMaster, skinSource, triangleLimits } from './mesh-master.js';
import { meshSizeCm } from './mesh-size.js';
import { clipOnly, motionStore, publishMotion, writeManny } from './motion.js';
import { briefStore } from './briefs.js';
import { motionSentence } from './direction.js';
import { ensureMetahumanBase, metahumanBase, metahumanMotionViews, metahumanOptions, metahumanStaticViews, renderMetahumanPreview, validateMetahumanOptions } from './ue-metahuman.js';

const script = name => fileURLToPath(new URL(`../mesh/${name}`, import.meta.url));

// What is done to a saved mesh's master.
function masterRequest({ action, pack, path, triangles, route = 'grid' }) {
  if (!['inspect', 'purge', 'export', 'preview'].includes(action) || !['grid', 'direct'].includes(route)
    || typeof pack !== 'string' || typeof path !== 'string') throw new Error('Invalid master request');
  return { action, pack, path, triangles, route, prompt: `${action}: ${path}` };
}

const mostQueued = 32;
const slugOf = (text, words) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, words).join('-').slice(0, 60);

function linkOrCopy(source, dest) {
  try { linkSync(source, dest); }
  catch (error) {
    if (error.code === 'EEXIST') throw error;
    copyFileSync(source, dest, constants.COPYFILE_EXCL);
  }
}

// Publish the GLB last so a scanner never sees it without its metadata and preview.
async function publish(directory, built, metadata, index) {
  const { skinOf } = metadata;
  const slug = skinOf ? `${skinOf.name}-${slugOf(skinOf.look, 3) || 'skin'}` : slugOf(metadata.prompt.split(':')[0], 5) || metadata.kind;
  for (let copy = 1; ; copy++) {
    const base = join(directory, `${slug}_${copy}`);
    const sidecar = `${base}.glb.json`;
    let fd;
    try { fd = openSync(sidecar, 'wx'); }
    catch (error) { if (error.code === 'EEXIST') continue; throw error; }
    const written = [sidecar];
    const dirs = [];
    try {
      try { writeFileSync(fd, JSON.stringify(metadata, null, 2) + '\n'); }
      finally { closeSync(fd); }
      for (const [source, suffix] of [[built.fbx, '.fbx'], [built.hands, '-hands.fbx'], [built.preview, '-preview.png'], [built.image, '-reference.png'], [built.glb, '.glb']]) {
        if (!source) continue;
        linkOrCopy(source, base + suffix);
        written.push(base + suffix);
      }
      if (built.textures && Object.keys(built.textures).length) {
        const texDir = `${base}-textures`;
        mkdirSync(texDir, { recursive: true });
        dirs.push(texDir);
        for (const [channel, source] of Object.entries(built.textures)) {
          if (!source) continue;
          const dest = join(texDir, `${channel}.png`);
          linkOrCopy(source, dest);
          written.push(dest);
        }
      }
      await index(`${base}.glb`);
      return `${base}.glb`;
    } catch (error) {
      for (const file of written.reverse()) rmSync(file, { force: true });
      for (const dir of dirs.reverse()) rmSync(dir, { recursive: true, force: true });
      if (error.code !== 'EEXIST' || written.includes(`${base}.glb`)) throw error;
    }
  }
}

// Jobs a stopped server leaves for the next one. Kept only on the way out: while a server runs, another on the same
// catalog must not take its jobs, and a job that brings the server down must not start over with it.
function unfinishedJobs(db) {
  db.exec('CREATE TABLE IF NOT EXISTS unfinished_jobs (id INTEGER PRIMARY KEY, job TEXT NOT NULL)');
  return {
    save(jobs) {
      for (const { startedAt, steps, ...job } of jobs) db.prepare('INSERT INTO unfinished_jobs (job) VALUES (?)').run(JSON.stringify(job));
    },
    take: () => db.prepare('DELETE FROM unfinished_jobs RETURNING id, job').all().sort((a, b) => a.id - b.id).map(({ job }) => JSON.parse(job)),
  };
}

// By catalog, so that a model being installed goes on when changed settings open the server anew.
const libraries = new WeakMap();

// Prop, character and creature generation: pictures from a prompt, then a mesh from a picked one, cleaned up, rigged
// where it moves and saved into a custom pack. mesh/make.py stays running between jobs with the last model loaded.
// settings.meshModels is the folder mesh/setup.sh filled. tell gets a title and a body once no job is left.
export function meshJobs(db, previews, packs, { meshModels, audioModels, llms = defaultLlms, scratch }, sounds, tell = () => {}) {
  const fake = process.env.SUPPLYDROP_MESH_WORKER;
  const hf = process.env.HF_HOME ?? (audioModels && join(audioModels, 'hf'));
  const setup = () => fake || meshModels ? null : 'Choose what to make in Settings first.';
  const recent = new Map();
  // What the jobs that haven't ended are doing: controls stops one, running is their promises, saving can't be stopped.
  const controls = new Map();
  const running = new Set();
  const saving = new Set();
  // Drafts a vision model is looking at while nothing runs for them.
  const checking = new Set();
  const closing = new AbortController();
  const queue = sounds?.queue ?? generationQueue(db);
  // Pictures are drawn online for one asset while the GPU builds another.
  const online = onlineQueue();
  let onGpu;
  let worker;
  let loading;
  let draining;
  // Ended since the last time no job was left.
  let ended = [];
  // Which of the small models are at their usage limit, for every job.
  let limited = new Map();
  const look = signal => askFirst(llms.small, signal, limited);
  function useAgents(chosen) {
    llms = chosen;
    limited = new Map();
  }
  let host;
  let models;
  function useFolder(folder) {
    meshModels = folder;
    host = modelHost(folder);
    if (!libraries.has(db) || libraries.get(db).folder !== folder) libraries.set(db, { folder, models: modelLibrary(db, folder, python) });
    ({ models } = libraries.get(db));
  }
  useFolder(meshModels);
  const drafts = draftStore(packs.draftRoot);
  // What drew the last picture, or else a model on this machine: nothing goes to OpenAI until someone chose it once.
  function usualPainter(all = drafts.list()) {
    const on = models.list().image.filter(model => model.on).map(model => model.id);
    return all.filter(draft => !draft.skinOf).flatMap(draft => draft.takes.image).find(take => on.includes(take.model))?.model
      ?? on.find(id => id !== 'openai');
  }
  const motions = motionStore(packs.motionRoot);
  const briefs = briefStore(db, packs.briefRoot);
  const unfinished = unfinishedJobs(db);
  const sizeScan = setImmediate(() => {
    if (closing.signal.aborted) return;
    try { addMissingSizes(db); }
    catch { /* Catalog closed before deferred size backfill ran. */ }
  });
  sizeScan.unref?.();
  // Unreal's compiled shaders stay here, so later previews start faster.
  const metahumanScratch = join(scratch ?? tmpdir(), 'metahuman-preview');
  const hasJobs = () => [...recent.values()].some(job => !job.endedAt);

  function python(name, args, env) {
    return host.python(script(name), args, { MESH_MODELS: meshModels, HF_HOME: hf ?? meshModels, ...env });
  }

  function startWorker() {
    // Offline, or loading would download a model that is missing, or that has changed online, without being asked.
    const [cmd, argv, env] = fake ? [process.execPath, [fake]] : python('make.py', ['serve'], { HF_HUB_OFFLINE: '1', METAHUMAN_BASE: metahumanBase(metahumanScratch) });
    const child = spawn(cmd, argv, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const started = { child, stderr: '', closed: new Promise(done => child.on('close', done)) };
    child.stderr.on('data', chunk => { started.stderr = (started.stderr + chunk).slice(-4000); });
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', line => {
      if (line.startsWith('step: ')) started.request?.onStep(line.slice(6));
      else if (line.startsWith('phase: ')) started.request?.onPhase(line.slice(7));
      else if (line.startsWith('model: ')) {
        const [, state, name] = line.split(' ');
        queue.tell(name, state, unload);
      } else if (line.startsWith('memory: ')) queue.holds(Number(line.slice(8)));
      else if (line.startsWith('{')) started.request?.onAnswer(line);
    });
    child.on('error', error => started.request?.reject(error));
    child.on('close', () => {
      if (worker === started) { worker = undefined; queue.tell(undefined, 'off', unload); }
      started.request?.reject(new Error(started.stderr.trim().split('\n').slice(-20).join('\n') || 'The mesh service stopped'));
    });
    return started;
  }

  // Runs one make.py command in the service, showing its steps as the job's progress; resolves the JSON lines it printed.
  // Results that shouldn't wait for the rest go to onResult as they come.
  async function make(job, args, onResult) {
    await draining;
    const service = worker ??= startWorker();
    service.stderr = '';
    const results = [];
    return new Promise((resolve, reject) => {
      service.request = { reject, onStep: text => { job.progress = text; }, onPhase: id => queue.reach(job, id), onAnswer: line => {
        let answer;
        try { answer = JSON.parse(line); } catch { return reject(new Error('Invalid mesh worker response')); }
        if (!('end' in answer)) {
          try { onResult ? onResult(answer) : results.push(answer); } catch (error) { reject(error); }
        }
        else if (answer.end) reject(new Error([answer.end, ...service.stderr.trim().split('\n').slice(-20)].join('\n').trim()));
        else resolve(results);
      } };
      service.child.stdin.write(JSON.stringify(args.map(arg => host.path(String(arg)))) + '\n');
    }).finally(() => { service.request = undefined; });
  }

  async function needBody(job) {
    if (fake) return;
    await ensureMetahumanBase({ scratch: metahumanScratch, signal: signalOf(job),
      onStart: () => { job.progress = 'Getting a MetaHuman body from Unreal, only this once'; } });
  }

  // Closing stdin ends the service with everything it started, also in the middle of a job.
  async function unload() {
    if (!worker) return draining;
    const { child, closed } = worker;
    worker = undefined;
    queue.tell(undefined, 'unloading', unload);
    child.stdin.end();
    draining = closed.then(() => { draining = undefined; queue.tell(undefined, 'off', unload); });
    await draining;
  }

  const signalOf = job => controls.get(job.id).signal;
  const begin = (job, progress) => {
    signalOf(job).throwIfAborted();
    job.startedAt ??= Date.now();
    job.state = 'running';
    if (progress) job.progress = progress;
  };
  // One GPU job at a time: the sound model leaves the card before a mesh job starts. needs is the model it loads.
  function useGpu(job, work, needs) {
    if (onGpu && job.startedAt) job.progress = 'Waiting for the GPU';
    return queue.add(job, async () => {
      onGpu = job;
      try {
        begin(job);
        await sounds?.release();
        signalOf(job).throwIfAborted();
        return await work();
      } finally { onGpu = undefined; }
    }, { needs, signal: signalOf(job) });
  }

  // Work beside the GPU line, as the next step of the job.
  async function timed(job, step, work) {
    queue.next(job, [step]);
    queue.reach(job, step.id);
    try {
      const result = await work();
      queue.endStep(job);
      return result;
    } catch (error) {
      queue.endStep(job, false);
      throw error;
    }
  }

  async function estimateSize(job, asset, picture) {
    begin(job, 'Estimating the size');
    try { return await timed(job, sizeStep, () => judgeSize(look(signalOf(job)), { kind: asset.kind, prompt: wanted(asset) }, picture)); }
    catch (error) { throw new Error(`Couldn't estimate the size: ${error.message}. Enter it instead.`, { cause: error }); }
  }

  // The model a make.py command loads, so the queue can run jobs that share one together.
  function modelOf([step, ...options]) {
    if (step === 'mesh') return options.includes('--model') ? options[options.indexOf('--model') + 1] : 'trellis2';
    if (step === 'finish' && options.some(option => String(option).startsWith('--underside='))) return 'flux2';
  }

  // Gives each picture to onPicture as soon as it is drawn.
  async function drawLocally(job, directory, { model: painter, takes, seed = 0, ...asked }, onPicture) {
    const { kind, over, original, build, examples = [] } = asked;
    let drawn = 0;
    await make(job, ['images', kind, directory, pictureBrief({ ...asked, body: creatureBuilds[build] }), '--model', painter, '--takes', takes, '--seed', seed,
      ...(build ? ['--build', build] : []), ...(over ? ['--over', over] : original ? ['--skin-of', original] : examples.length ? ['--examples', ...examples] : [])],
      ({ image }) => onPicture({ bytes: readFileSync(nativePath(image)), seed: seed + drawn++ }));
  }

  // Runs a draft's steps in the queue, up to its next stop, or to the end and into a pack if one was given.
  async function runDraft(job, work) {
    const run = async args => {
      const [step] = args;
      queue.next(job, madeBy(drafts.get(job.draft), job)[step]().filter(({ id }) => id === step).slice(0, 1));
      const results = await useGpu(job, async () => {
        queue.reach(job, step);
        if (args.includes('metahuman-garment')) await needBody(job);
        return make(job, args);
      }, modelOf(args));
      const mapPaths = value => typeof value === 'string' ? nativePath(value)
        : value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === 'string' ? nativePath(v) : v]))
          : value;
      return results.map(result => Object.fromEntries(Object.entries(result).map(([key, value]) => [key, mapPaths(value)])));
    };
    const draw = async (asked, onPicture) => {
      const { kind, model: painter, build, takes, back } = asked;
      const steps = back ? [backStep(painter)] : pictureSteps(painter, takes);
      if (painter !== 'openai') {
        queue.next(job, steps);
        return useGpu(job, () => { queue.reach(job, steps[0].id); return drawLocally(job, join(work, 'images'), asked, onPicture); }, painter);
      }
      return online(async () => {
        begin(job, 'Drawing with OpenAI');
        try {
          const drawn = await timed(job, steps[0], () => drawWithOpenAI({ ...asked, body: creatureBuilds[build], signal: signalOf(job), pose: asked.over ? undefined : posePicture(kind, build) }));
          for (const bytes of drawn) onPicture({ bytes });
        } catch (error) {
          throw new Error(`OpenAI drew no image: ${error.message}`, { cause: error });
        }
      }, signalOf(job));
    };
    // The front alone also makes a mesh, so a limit reached here doesn't end the job.
    const drawBack = async asked => {
      let back;
      try { await draw({ ...asked, back: true, takes: 1 }, picture => { back = picture; }); }
      catch (error) {
        signalOf(job).throwIfAborted();
        return { warning: `Its back will be made up, because it could not be drawn. ${error.message}` };
      }
      return back;
    };
    if (job.step !== 'save') {
      const tools = { run, draw, drawBack, change: job.change, touch: job.touch, head: job.head, estimateSize: (draft, picture) => estimateSize(job, draft, picture), onStep: step => { job.step = step; } };
      if (job.check && job.auto) await buildChecked(job, tools);
      else {
        await drafts.run(job.draft, job.step, job.auto, tools);
        if (job.check && ['image', 'finish'].includes(job.step)) void hint({ ...job });
      }
      if (!job.pack) return;
      job.step = 'save';
    }
    const draft = drafts.get(job.draft);
    const dir = drafts.folder(draft.id);
    const [image, mesh, finish] = ['image', 'mesh', 'finish'].map(step => drafts.picked(draft, step));
    if (!finish) throw new Error('Finish the asset before saving it');
    const files = Object.fromEntries(Object.entries(finish.files).map(([key, file]) => [key, join(dir, file)]));
    if (finish.textures) files.textures = Object.fromEntries(Object.entries(finish.textures).map(([k, v]) => [k, join(dir, v)]));
    const local = image.model !== 'openai' && image.model !== 'supplied';
    const metahuman = finish.metahuman ? { preset: finish.metahuman.preset, hair: finish.metahuman.hair ?? null, hairColor: finish.metahuman.hairColor ?? null } : undefined;
    job.results = await saveToPack(job, work, { ...finish.built, delivery: { ...finish.built.delivery, quality: mesh.quality, warnings: [...finish.warnings] } },
      files, join(dir, image.picture), { kind: draft.kind, prompt: draft.skinOf ? `${draft.skinOf.prompt} Skin: ${draft.prompt}` : draft.prompt,
        skinOf: draft.skinOf && { ...draft.skinOf, look: draft.prompt }, style: draft.style, size: finish.size, pack: job.pack,
        assembly: finish.assembly, metahuman,
        imageOrigin: local ? 'local' : image.model, imageModel: local ? imageModels[image.model].label : null, imageSeed: image.seed });
    drafts.note(draft.id, { saved: [...draft.saved, { pack: job.results[0].pack, path: job.results[0].path, take: finish.id }] });
  }

  // A build in one go has nobody looking at it, so a vision model picks the picture and the mesh, and has others made
  // when none is what was asked for. Without the check the build still goes on.
  async function buildChecked(job, tools) {
    const { kind, prompt, direction, pick } = drafts.get(job.draft);
    const picture = (draft, take) => readFileSync(drafts.file(draft.id, take.id, 'picture'));
    const ask = look(signalOf(job));
    class Unchecked extends Error {}
    const decide = () => async (...question) => {
      begin(job, 'Checking the result');
      try { return await timed(job, checkStep, () => ask(...question)); }
      catch (error) { signalOf(job).throwIfAborted(); throw new Unchecked(error.message); }
    };
    const run = async (draft, { step, auto }) => {
      queue.plan(job, stepsOf(job, step));
      try { await drafts.run(draft.id, step, auto, tools); }
      catch (error) {
        // A game mesh that can't be finished is the mesh's fault, so another one is tried.
        if (job.step !== 'finish') throw error;
        signalOf(job).throwIfAborted();
        drafts.note(draft.id, { error: { step: 'finish', message: error.message } });
      }
    };
    // The project's notes stay with a design that is put in other words.
    const notes = direction?.effective.startsWith(prompt.trim()) ? direction.effective.slice(prompt.trim().length) : '';
    const item = { draft: job.draft, prompt, approved: job.step === 'image' ? undefined : pick.image, rounds: 0 };
    const draw = async ({ draft, redraw }) => {
      item.rounds++;
      queue.plan(job, stepsOf(job, 'image'));
      await drafts.run(draft, 'image', false, { ...tools, wording: redraw && redraw + notes });
    };
    const actions = { set: drafts.update, pick: (id, { step, take }) => drafts.pick(id, step, take), review: (id, { take, ...review }) => drafts.review(id, take, review) };
    try {
      if (job.change && job.step === 'image') {
        // The user asked for this picture, so it isn't replaced by another.
        await drafts.run(job.draft, 'image', false, tools);
        item.approved = drafts.get(job.draft).pick.image;
      }
      else if (!item.approved) await draw(item);
      else if (job.step) await run(drafts.get(job.draft), { step: job.step, auto: true });
      await buildUntilGood(item, kind, { find: drafts.get, post: async ({ action, id, ...change }) => actions[action](id, change), run, draw, picture, decide });
    } catch (error) {
      if (!(error instanceof Unchecked)) throw error;
      const { settings: { glow }, pick } = drafts.get(job.draft);
      // Which colors glow would be a guess, and can be most of the asset.
      const dark = item.glows && glow && !glow.colors;
      if (dark) drafts.update(job.draft, { glow: null });
      await drafts.run(job.draft, pick.mesh ? 'finish' : undefined, true, tools);
      drafts.warn(job.draft, `Nothing checked this${dark ? ', and nothing glows until you choose the colors' : ''}: ${error.message}`);
    }
  }

  // Step by step, the user decides. What a vision model makes of it only stands beside the takes, so the page doesn't
  // wait for it and nothing happens when it fails.
  async function hint({ draft: id, step }) {
    const draft = drafts.get(id);
    const asked = { ...draft, prompt: wanted(draft) };
    const picture = take => readFileSync(drafts.file(id, take.id, 'picture'));
    const ask = look(closing.signal);
    checking.add(id);
    try {
      if (step === 'image') {
        // A changed picture is drawn by itself, and picked.
        const fresh = draft.takes.image.filter(take => !take.review && take.model !== 'supplied');
        const { verdicts, glows } = await judgePictures(ask, { ...asked, build: draft.settings.build }, fresh.map(picture));
        verdicts.forEach((verdict, i) => drafts.review(id, fresh[i].id, { ok: verdict.usable, reason: verdict.reason }));
        if (glows && drafts.get(id).settings.glow === undefined) drafts.update(id, { glow: { strength: glowStrength } });
      } else {
        const finish = drafts.picked(draft, 'finish');
        const { usable, reason, colors } = await judgeMesh(ask, asked, picture(drafts.picked(draft, 'image')), picture(finish));
        drafts.review(id, finish.id, { ok: usable, reason, colors });
      }
    } catch (error) { console.error(`No check: ${error.message}`); }
    finally { checking.delete(id); }
  }

  async function runMetahumanPreview(job) {
    const draft = drafts.get(job.draft);
    const finish = draft.takes.finish.find(take => take.id === job.take);
    if (!finish || finish.assembly !== 'metahuman-garment') throw new Error('Finish the character as MH Garment before previewing in Unreal');
    const dir = drafts.folder(draft.id);
    const outDir = join(dir, 'finish', finish.id, 'metahuman');
    mkdirSync(outDir, { recursive: true });
    await unload();
    job.progress = `Rendering ${job.preset} in Unreal`;
    if (fake) {
      const targetViews = job.motion ? [...metahumanStaticViews, ...metahumanMotionViews] : metahumanStaticViews;
      const views = Object.fromEntries(targetViews.map(view => {
        const file = join(outDir, `${view}.png`);
        writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
        return [view, file];
      }));
      drafts.saveMetahuman(draft.id, finish.id, { preset: job.preset, hair: job.hair, hairColor: job.hairColor, motion: job.motion, seconds: 0.1, views });
      return;
    }
    const textures = Object.fromEntries(Object.entries(finish.textures ?? {}).map(([k, v]) => [k, join(dir, v)]));
    drafts.saveMetahuman(draft.id, finish.id, await renderMetahumanPreview({
      fbx: join(dir, finish.files.fbx),
      handsFbx: finish.files.hands ? join(dir, finish.files.hands) : null,
      textures,
      preset: job.preset,
      hair: job.hair,
      hairColor: job.hairColor,
      motion: job.motion,
      outDir,
      scratch: metahumanScratch,
      characterName: `AB_${draft.id.slice(0, 8)}_${job.preset.replace(/[^a-zA-Z0-9]/g, '')}`,
      signal: signalOf(job),
    }));
  }

  async function runMotion(job, work) {
    const { prompt, duration, loop, direction } = motions.get(job.motion);
    const effective = direction ? motionSentence(direction.effective) : prompt;
    motions.note(job.motion, { error: undefined });
    const body = join(work, 'manny.glb');
    if (!fake) await writeManny(db, previews, body);
    queue.reach(job, 'generate');
    // After a restart the job makes its takes again, also those it already added.
    const had = new Set(motions.get(job.motion).takes.map(({ seed }) => seed));
    const adding = [];
    let failure;
    const add = async ({ glb, seed, warnings }) => {
      if (!had.has(seed)) motions.add(job.motion, { clip: await clipOnly(readFileSync(nativePath(glb))), seed, warnings });
    };
    try {
      await make(job, ['motion', join(work, 'takes'), body, `--prompt=${effective}`, '--duration', duration, '--takes', job.takes, '--seed', job.seed, ...(loop ? ['--loop'] : [])],
        take => adding.push(add(take).catch(error => { failure ??= error; })));
    } finally { await Promise.all(adding); }
    if (failure) throw failure;
  }

  // What characters and creatures are painted over.
  function posePicture(kind, build) {
    if (kind === 'prop') return;
    if (kind === 'creature') return readFileSync(script(`creature/pose-${creatureBuilds[build]}.png`));
    return host.read('mannequin/pose-open.png');
  }

  async function riggedPreview(job, work, fbx) {
    const copy = join(work, 'preview.fbx');
    copyFileSync(fbx, copy);
    await make(job, ['preview', copy]);
    const preview = join(work, 'preview.glb');
    await useUnrealBones(preview);
    return preview;
  }

  // asset says what was built and where it goes; built and files are what the mesh worker made of it.
  async function saveToPack(job, work, built, files, image, asset) {
    let rigged;
    const isMetahumanGarment = (asset.assembly ?? built.delivery?.assembly) === 'metahuman-garment';
    if (asset.kind === 'character' && !isMetahumanGarment && !fake) {
      queue.next(job, [previewStep]);
      try { rigged = await useGpu(job, () => { queue.reach(job, 'preview'); return riggedPreview(job, work, files.fbx); }); }
      catch (error) {
        signalOf(job).throwIfAborted();
        built.delivery.warnings.push(`Static preview only: ${error.message}`);
      }
    }
    begin(job);
    const { directory, pack } = packs.target(asset.pack);
    const rig = files.rig && JSON.parse(readFileSync(files.rig, 'utf8'));
    const metadata = { prompt: asset.prompt, skinOf: asset.skinOf, style: asset.style, kind: asset.kind, size: asset.size ?? null,
      imageOrigin: asset.imageOrigin, imageModel: asset.imageModel, imageSeed: asset.imageSeed, delivery: built.delivery,
      model: built.delivery?.model ?? 'microsoft/TRELLIS.2-4B', openEdges: built.open_edges,
      referenceDetail: built.reference_detail, pose: built.pose,
      ...(built.clips && { clips: built.clips }),
      // Reptiles and insects have a skeleton and movements of their own.
      ...(built.clips && foxBodies.includes(creatureBuilds[built.delivery.build]) && { credit: 'Skeleton, idle, walk and run based on the Khronos Fox by PixelMannen (CC0), tomkranis, AsoboStudio and scurest (CC BY 4.0)' }),
      ...(asset.metahuman && { metahuman: asset.metahuman }),
      ...(rig && { rig: { spanRatio: rig.span_ratio, limbOffsetCm: rig.limb_offset_cm } }), createdAt: new Date().toISOString() };
    saving.add(job);
    job.progress = 'Saving to pack';
    const glb = await timed(job, saveStep(asset.kind), async () => {
      const discard = saveMaster(packs.masterRoot, files, metadata);
      return publish(directory, { ...files, image }, metadata, file => indexFolderGlb(db, previews, pack, file, rigged))
        .catch(error => { discard(); throw error; });
    });
    const path = basename(glb);
    return [{ pack, path, file: glb, fbx: glb.replace(/\.glb$/, '.fbx'), kind: assetAt(db, pack, path, previews).kind, master: metadata.master, warnings: metadata.delivery?.warnings }];
  }

  // A finished asset whose new mesh came to nothing shows the one it had. Trying again starts from there too.
  function backToFinished({ draft: id, before, from }) {
    const { pick, error } = drafts.get(id);
    if (before?.finish && !pick.finish) drafts.note(id, { pick: before, error: error && { ...error, step: from } });
  }

  async function run(job) {
    let work;
    try {
      work = mkdtempSync(join(tmpdir(), 'supplydrop-mesh-'));
      if (job.action === 'draft') return await runDraft(job, work);
      await useGpu(job, () => runOnGpu(job, work), job.action === 'motion' ? 'kimodo' : undefined);
    } catch (error) {
      if (job.state !== 'stopping') job.error = error.message;
      if (job.draft && job.error) drafts.note(job.draft, { error: { step: job.step, message: job.error, auto: job.auto, pack: job.pack, change: job.change, touch: job.touch, head: job.head } });
      // A job the server's end interrupts goes on from where it is.
      if (job.action === 'draft' && !closing.signal.aborted) backToFinished(job);
      if (job.motion && job.error) motions.note(job.motion, { error: job.error });
    } finally {
      if (work) rmSync(work, { recursive: true, force: true });
      job.state = job.state === 'stopping' ? 'stopped' : job.error ? 'failed' : 'done';
      job.progress = { done: job.pack ? 'Saved to pack' : 'Done', stopped: 'Stopped', failed: 'Generation failed' }[job.state];
      job.endedAt = Date.now();
      saving.delete(job);
      controls.delete(job.id);
      if (['draft', 'motion'].includes(job.action) && job.state !== 'stopped') ended.push(job);
      if (!hasJobs() && ended.length) {
        tell(finishedNote(ended));
        ended = [];
      }
    }
  }

  async function runOnGpu(job, work) {
    if (job.action === 'metahuman-preview') return runMetahumanPreview(job);
    if (job.action === 'motion') return runMotion(job, work);
    if (job.action === 'preview') {
      if (!meshModels) throw new Error('Set up Blender first');
      const source = previewSource(db, packs, job);
      const rigged = await riggedPreview(job, work, source.fbx);
      signalOf(job).throwIfAborted();
      if (source.sha256 !== previewSource(db, packs, job).sha256) throw new Error('Character changed while preparing preview');
      saving.add(job);
      await indexFolderGlb(db, previews, job.pack, source.file, rigged);
      job.results = [{ pack: job.pack, path: job.path, previewRig: 'manny' }];
      return;
    }
    job.results = [await masterAction(db, packs, job, async (kind, archive, assembly) => {
      if (!fake && !meshModels) throw new Error('Set meshModels to export from a master');
      if (assembly === 'metahuman-garment') await needBody(job);
      const [built] = await make(job, ['export', kind, join(work, 'export'), archive, job.triangles, job.route]);
      saving.add(job);
      return built;
    })];
  }

  function halt(job) {
    job.state = 'stopping';
    job.progress = 'Stopping';
    controls.get(job.id).abort(new Error('Stopped'));
  }

  const staysPut = () => { if (models.move().progress) throw new Error('Wait until the models have moved'); };

  // OpenAI draws every picture at once.
  const pictureSteps = (model, takes) => model === 'openai' ? [{ id: 'image 1', name: 'Draw with OpenAI', turn: 'image', time: 'image openai' }]
    : Array.from({ length: takes }, (_, i) => ({ id: `image ${i + 1}`, name: takes > 1 ? `Draw picture ${i + 1}` : 'Draw the picture', turn: 'image', time: `image ${model}`, model }));
  const backStep = model => ({ ...pictureSteps(model, 1)[0], id: 'back', name: 'Draw its back', turn: 'back' });
  const sizeStep = { id: 'size', name: 'Estimate the size', turn: 'size', time: 'size' };
  const checkStep = { id: 'check', name: 'Check the result', turn: 'check', time: 'check' };
  const previewStep = { id: 'preview', name: 'Pose the preview', turn: 'preview', time: 'preview' };
  const saveStep = kind => ({ id: 'save', name: 'Save to the pack', turn: 'save', time: `save ${kind}` });

  // What each step of a draft takes on this machine.
  function madeBy(draft, { head } = {}) {
    const { kind, size, skinOf, settings: { imageModel, takes, meshModel, quality, underside, assembly, back, pivot } } = draft;
    const cutout = { id: 'cutout', name: 'Cut it out', turn: 'cutout', time: 'cutout' };
    const sized = assembly === 'metahuman-garment' || (size && (kind !== 'prop' || pivot));
    return {
      image: () => pictureSteps(imageModel, takes),
      cutout: () => [cutout, ...(back && !skinOf && meshModelInfo[meshModel].back ? [backStep(imageModel), { ...cutout, name: 'Cut out its back' }] : [])],
      mesh: () => [skinOf ? { id: 'mesh', name: 'Paint the mesh', turn: 'mesh', time: 'skin', model: 'trellis2' }
        : head !== undefined ? { id: 'mesh', name: 'Put on another head', turn: 'mesh', time: 'head', model: 'trellis2' }
        : { id: 'mesh', name: 'Build the mesh', turn: 'mesh', time: `mesh ${meshModel} ${quality}${headFrom(draft) ? ' heads' : ''}`, model: meshModel }],
      touch: () => [{ id: 'touch', name: 'Touch up the mesh', turn: 'mesh', time: 'touch' }],
      finish: () => [...(sized ? [] : [sizeStep]),
        { id: 'finish', name: 'Make the game mesh', turn: 'finish', time: ['finish', kind, assembly, underside && 'underside'].filter(Boolean).join(' ') }],
    };
  }

  // What a job does from a step on, if nothing has to be made again. Exports and previews have no estimate.
  function stepsOf(job, step = job.step) {
    if (job.action === 'motion') return [
      { id: 'generate', name: 'Generate takes', time: 'motion kimodo', count: job.takes, model: 'kimodo' },
      { id: 'fit', name: 'Put them on Manny', time: 'motion fit' }];
    if (job.action !== 'draft') return [];
    const draft = drafts.get(job.draft);
    if (job.touch) return madeBy(draft).touch();
    const made = madeBy(job.change ? { ...draft, settings: { ...draft.settings, takes: 1 } } : draft, job);
    const checked = job.check && job.auto;
    const steps = step === 'save' ? [] : drafts.ahead(draft, step, job.auto)
      .flatMap(name => [...made[name](), ...(checked && (name === 'finish' || (name === 'image' && !job.change)) ? [checkStep] : [])]);
    if (!job.pack) return steps;
    return [...steps, ...(draft.kind === 'character' && draft.settings.assembly !== 'metahuman-garment' ? [previewStep] : []), saveStep(draft.kind)];
  }

  function enqueue(job) {
    staysPut();
    if ([...recent.values()].filter(({ endedAt }) => !endedAt).length >= mostQueued) throw new Error('The mesh queue is full');
    Object.assign(job, { state: 'queued', progress: 'Queued', queuedAt: Date.now(), results: [] });
    queue.plan(job, stepsOf(job));
    recent.set(job.id, job);
    if (recent.size > 50) recent.delete([...recent.values()].find(old => old.endedAt)?.id);
    controls.set(job.id, new AbortController());
    const done = run(job).finally(() => running.delete(done));
    running.add(done);
    return job;
  }

  function startDraft(id, { step, auto, pack, change, touch, head }) {
    const missing = setup();
    if (missing) throw new Error(missing);
    const { prompt, kind, skinOf, settings, pick } = drafts.get(id);
    // A skin is painted over a shape that is known to be right.
    return enqueue({ id: randomUUID(), action: 'draft', draft: id, step, from: step, before: pick, auto, pack, change, touch, head, check: settings.check && !skinOf, prompt, kind });
  }

  // Everything but the look comes from the mesh. A skin of a skin belongs to the same original.
  function createSkin(id, { prompt, takes, skinOf }) {
    const { pack } = packs.target(skinOf.pack);
    const { file, meta, inputs } = skinSource(db, packs, { pack, path: skinOf.path });
    const { delivery } = meta;
    const original = meta.skinOf ?? { master: meta.master.id, name: skinOf.path.replace(/_\d+\.glb$/, ''), prompt: meta.prompt };
    return drafts.create({ id, kind: meta.kind, prompt, style: meta.style, takes, imageModel: 'flux2',
      size: meta.kind === 'character' ? meta.size ?? 1.8 : Math.round(Math.max(...meshSizeCm(file)) * 10) / 1000, pivot: delivery.pivot ?? undefined,
      triangles: delivery.requestedTriangles, build: delivery.build, heads: delivery.heads, underside: delivery.underside ?? undefined,
      // Its colors are new, so the ones that glow have to be found again.
      glow: delivery.glow ? { strength: delivery.glow.strength } : undefined,
      skinOf: { master: original.master, name: original.name, prompt: original.prompt, pack } }, { original: inputs });
  }

  // Everything the page and the CLI can do with an asset in progress.
  async function draft({ action, id, step, take, auto, ok, reason, colors, change, head, mode, marks, partOf, project, persona, ...input }) {
    const pack = input.pack === undefined ? undefined : packs.target(input.pack).pack;
    if (pack && !auto && action !== 'save') throw new Error('Choose the pack when saving, or when nothing stops before it');
    if (action === 'new' && input.skinOf) {
      const created = createSkin(id, input);
      startDraft(created.id, { auto, pack });
      return created;
    }
    if (action === 'new' && partOf) {
      const whole = drafts.get(partOf);
      if (whole.kind !== 'prop' || whole.skinOf || !whole.pick.image) throw new Error('A part needs a prop with a picture');
      const { imageModel, meshModel, quality, triangles } = whole.settings;
      const created = drafts.create({ size: whole.size, style: whole.style, imageModel, meshModel, quality, triangles, ...input, id, partOf, kind: 'prop' });
      startDraft(created.id, { auto, pack });
      return created;
    }
    if (action === 'new') {
      const [supplied, reference] = await Promise.all([input.imageData, input.referenceData].map(data => data === undefined ? undefined : uploadedPicture(data)));
      const { style, examples } = project ? briefs.look(project) : {};
      const direction = input.direction ?? briefs.direct(medium[input.kind], input.prompt, { project, persona });
      const painter = input.imageModel ?? usualPainter();
      if (!painter && !supplied) throw new Error('Choose an image model. None is installed on this machine, and OpenAI only draws when you ask for it');
      const created = drafts.create({ ...(!painter && { back: false }), ...input, style: input.style ?? (project ? (style ?? '') : undefined), direction, examples, id, imageModel: painter, meshModel: input.meshModel ?? models.first('mesh') }, { supplied, reference });
      startDraft(created.id, { auto, pack });
      return created;
    }
    if ([...recent.values()].some(job => job.draft === id && !job.endedAt)) throw new Error('Wait until this asset has finished its step, or stop it');
    if (step !== undefined && !steps.includes(step)) throw new Error(`Choose a step: ${steps.join(', ')}`);
    if (action === 'pick') return drafts.pick(id, step, take);
    if (action === 'review') return drafts.review(id, take, { ok, reason, colors });
    if (action === 'set') return drafts.update(id, input);
    if (action === 'delete') { drafts.remove(id); return { deleted: true }; }
    if (action === 'cutout') {
      if (!drafts.get(id).pick.image) throw new Error('The image step comes first');
      return drafts.addCutout(id, await uploadedCutout(input.imageData));
    }
    if (action === 'change' || action === 'fix') {
      if (typeof change !== 'string' || !change.trim() || change.length > 500) throw new Error(`Say what to ${action} in 1 to 500 characters`);
    }
    if (action === 'change') {
      if (!drafts.get(id).pick.image) throw new Error('The image step comes first');
      startDraft(id, { step: 'image', change: change.trim(), auto, pack });
      return drafts.get(id);
    }
    // The picture is right but the mesh isn't, so another one is built from it.
    if (action === 'fix') {
      const finish = drafts.picked(drafts.get(id), 'finish');
      if (!finish) throw new Error('The game mesh comes first');
      drafts.review(id, finish.id, { ok: false, reason: change.trim(), fix: true });
      startDraft(id, { step: 'mesh', auto: true, pack });
      return drafts.get(id);
    }
    // A small fault goes without building another mesh. The result is a take to look at.
    if (action === 'touch') {
      if (!drafts.get(id).pick.mesh) throw new Error('The mesh comes first');
      if (!['remove', 'smooth'].includes(mode)) throw new Error('Choose what to do with the marked spots: remove or smooth');
      if (!Array.isArray(marks) || !marks.length || marks.length > 100
        || !marks.every(mark => Array.isArray(mark) && mark.length === 4 && mark.every(Number.isFinite) && mark[3] > 0)) throw new Error('Mark 1 to 100 spots, each as x, y, z and radius');
      startDraft(id, { step: 'mesh', touch: { mode, marks } });
      return drafts.get(id);
    }
    // Puts another of the heads that were built from a close-up on the picked mesh, as another take.
    if (action === 'head') {
      const { takes: { mesh: meshes }, pick } = drafts.get(id);
      const current = meshes.find(take => take.id === pick.mesh);
      const body = meshes.find(take => take.id === (current?.headOf ?? pick.mesh));
      if (!body?.headChoices) throw new Error('This mesh has no other heads');
      if (!Number.isInteger(head) || head < 0 || head >= body.headChoices) throw new Error(`Choose one of its ${body.headChoices} heads`);
      const made = meshes.find(take => (take.headOf ?? take.id) === body.id && take.head === head);
      if (made) return drafts.pick(id, 'mesh', made.id);
      startDraft(id, { step: 'mesh', head });
      return drafts.get(id);
    }
    if (action === 'run') {
      const before = steps.slice(0, step ? steps.indexOf(step) : 0).find(earlier => !drafts.get(id).pick[earlier]);
      if (before) throw new Error(`The ${before} step comes first`);
      startDraft(id, { step, auto, pack });
      return drafts.get(id);
    }
    // Goes on as the job that failed was asked to. A mesh that was looked at and rejected is built again.
    if (action === 'retry') {
      const asset = drafts.get(id);
      const { error } = asset;
      const rejected = !error?.touch && error?.head === undefined && (drafts.picked(asset, 'finish') ?? drafts.picked(asset, 'mesh'))?.review?.ok === false;
      if (!rejected && !error) throw new Error('Nothing went wrong with that asset');
      startDraft(id, rejected ? { step: 'mesh', auto: true, pack: error?.pack } : error);
      return drafts.get(id);
    }
    if (action === 'save') {
      if (!pack) throw new Error('Choose a pack to save to');
      startDraft(id, { step: 'save', pack });
      return drafts.get(id);
    }
    if (action === 'metahuman-preview') {
      const currentDraft = drafts.get(id);
      if (currentDraft.kind !== 'character') throw new Error('Unreal MetaHuman preview only applies to characters');
      const finish = drafts.picked(currentDraft, 'finish');
      if (!finish || finish.assembly !== 'metahuman-garment') throw new Error('Make the game mesh as MH Garment before rendering in Unreal');
      const { preset, hair, hairColor, motion } = validateMetahumanOptions(input);
      enqueue({ id: randomUUID(), action: 'metahuman-preview', draft: id, step: 'finish', take: finish.id,
        preset, hair, hairColor, motion, prompt: currentDraft.prompt, kind: currentDraft.kind });
      return drafts.get(id);
    }
    throw new Error('Choose what to do: new, run, retry, change, fix, touch, head, cutout, pick, review, set, save, metahuman-preview or delete');
  }

  // The designs of a set, for someone to read before any is made.
  async function plan({ kind, brief, count, project }) {
    if (!Object.hasOwn(medium, kind)) throw new Error(`Choose a kind: ${Object.keys(medium).join(', ')}`);
    if (typeof brief !== 'string' || !brief.trim() || brief.length > 16000) throw new Error('Describe the set in 1 to 16000 characters');
    if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > mostQueued)) throw new Error(`Choose 1 to ${mostQueued} assets`);
    return planAssets(askFirst(llms.smart, closing.signal), { brief, kind, count, usualStyle: drafts.lastStyle(), world: project && worldOf(briefs.projectBrief(project), kind) });
  }

  // Everything the page can do with a described motion.
  async function motion({ action, id, take, takes = 3, pack, ...input }) {
    const working = id !== undefined && [...recent.values()].some(job => job.motion === id && !job.endedAt);
    if (action === 'new' || action === 'run') {
      const missing = setup() ?? (fake || models.list().motion[0].installed ? null : 'Set up Kimodo to make motion (see motion/README.md)');
      if (missing) throw new Error(missing);
      if (working) throw new Error('Wait until its takes are done');
      if (!Number.isInteger(takes) || takes < 1 || takes > 4) throw new Error('Choose 1 to 4 takes');
      const made = action === 'new' ? motions.create({ ...input, direction: input.direction ?? briefs.direct('Motion', input.prompt, input) }) : motions.get(id);
      const seed = made.takes.length ? Math.max(...made.takes.map(({ seed }) => seed)) + 1 : randomInt(2 ** 31);
      enqueue({ id: randomUUID(), action: 'motion', motion: made.id, prompt: made.prompt, takes, seed });
      return made;
    }
    if (action === 'save') {
      const { prompt, duration, loop, direction } = motions.get(id);
      const { seed, saved } = motions.take(id, take);
      if (saved) throw new Error('That take is already in a pack');
      return motions.saved(id, take, await publishMotion(db, previews, packs, { clip: readFileSync(motions.file(id, take)), pack, prompt, duration, seed, ...(loop && { loop }), ...(direction && { direction }) }));
    }
    if (action === 'delete') {
      if (working) throw new Error('Stop it first');
      motions.remove(id);
      return { deleted: true };
    }
    throw new Error('Choose what to do: new, run, save or delete');
  }

  const loaded = () => ({ ...queue.list(), sound: Boolean(sounds && !sounds.list().setup) });

  return {
    draft,
    plan,
    motion,
    motionFile: motions.file,
    draftFile: drafts.file,
    draftHeadFile: drafts.headFile,
    draftReferenceFile: drafts.referenceFile,
    draftMetahumanFile: drafts.metahumanFile,
    draftOf: drafts.savedAs,
    loaded,
    drafts: (all = drafts.list()) => ({ drafts: all, checking: [...checking], motions: motions.list(), style: drafts.lastStyle(all), models: models.list(), checkedBy: askedNames(llms.small), plannedBy: askedNames(llms.smart), painter: usualPainter(all), loaded: loaded(), move: models.move(), metahuman: metahumanOptions(), creatureBuilds, headCounts, oneHeaded }),
    modelFiles: () => models.files(),
    linkModels: folder => models.link(folder),
    doctorModels: () => models.doctor(),
    useFolder,
    useAgents,
    async changeModel(action, id) {
      if (action === 'move' || action === 'uninstall') {
        if (loading || hasJobs()) throw new Error('Wait until no asset is being generated');
        await unload();
      }
      return models.change(action, id);
    },
    // What was running or waiting when the server was last stopped goes on. Only a server does this, not a command.
    resume() {
      if (setup()) return;
      for (const job of unfinished.take()) {
        if ((job.draft ? drafts : motions).list().some(({ id }) => id === (job.draft ?? job.motion))) enqueue({ ...job, id: randomUUID() });
      }
    },
    busy: () => Boolean(loading) || hasJobs(),
    installing: () => models.busy(),
    stopInstalling: () => models.shutdown(),
    list: () => ({ jobs: [...recent.values()].reverse(), setup: setup(), triangleLimits, collections: 'drafts' }),
    master(input) {
      const request = masterRequest(input);
      return enqueue({ ...request, pack: packs.target(request.pack).pack, id: randomUUID() });
    },
    async wait() { while (running.size) await Promise.all(running); },
    memory: queue.memory,
    /** Loads or unloads a model, or changes how long one stays and whether jobs are grouped by it. */
    async changeLoaded({ load, unload: ends, ...changes }) {
      queue.change(changes);
      if (load === undefined && !ends) return;
      if (loading || hasJobs() || sounds?.busy()) throw new Error('Wait until nothing is loading or being generated');
      if (ends) return queue.loaded()?.unload();
      if (load === soundModel) {
        if (!sounds) throw new Error('Sound generation is not set up');
        return sounds.warm();
      }
      const missing = setup();
      if (missing) throw new Error(missing);
      const model = Object.values(models.list()).flat().find(({ id }) => id === load);
      if (!model || load === 'openai') throw new Error('Choose a model that runs on this machine');
      if (!model.installed && !fake) throw new Error('Install it first');
      staysPut();
      loading = (async () => {
        await sounds?.release();
        await make({}, ['load', load]);
      })().finally(() => { loading = undefined; });
      const loaded = loading.catch(() => {});
      queue.add(undefined, () => loaded);
      await loading;
    },
    async unload() {
      if (hasJobs()) throw new Error('Stop mesh generation before unloading its model');
      await unload();
    },
    stop(id) {
      const job = recent.get(id);
      if (!job || job.endedAt) throw new Error('That mesh job is no longer running');
      if (saving.has(job)) throw new Error('Already saving to pack');
      halt(job);
      if (job === onGpu && job.action !== 'metahuman-preview') void unload();
    },
    async shutdown() {
      clearImmediate(sizeScan);
      closing.abort();
      unfinished.save([...recent.values()].filter(job => job.action && (job.draft || job.motion) && !job.endedAt && !saving.has(job) && job.state !== 'stopping'));
      for (const job of recent.values()) if (!job.endedAt && !saving.has(job)) halt(job);
      await unload();
      await this.wait();
    },
  };
}
