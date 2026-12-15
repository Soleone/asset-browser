import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { assetAt, mannequinClip } from './catalog.js';
import { matchMannequin } from './mesh-preview.js';
import { indexFolderMesh } from './folders.js';
import { reference, referenceFile, validateReference } from './mesh-reference.js';
import { nativePath } from './windows.js';
import { brief, drawWithOpenAI } from './openai-images.js';
import { draftStore, steps } from './drafts.js';
import { imageModels, modelLibrary } from './generation-models.js';
import { masterAction, previewSource, saveMaster, triangleLimits } from './mesh-master.js';

const kinds = ['prop', 'character'];
export const qualities = ['draft', 'standard'];
const idleMinutes = 10;
const script = name => fileURLToPath(new URL(`../mesh/${name}`, import.meta.url));
const windows = process.platform === 'win32';
// The mesh models only run in WSL, so on Windows every path the pipeline sees is its /mnt form.
const linuxPath = path => windows ? path.replace(/^([a-z]):[\\/]/i, (_, drive) => `/mnt/${drive.toLowerCase()}/`).replaceAll('\\', '/') : path;

function request({ kind, prompt, pack, image, imageData, height, takes, quality = 'standard', retain = true, action, path, triangles, route = 'grid' }) {
  if (action !== undefined) {
    if (!['inspect', 'purge', 'export', 'preview'].includes(action) || !['grid', 'direct'].includes(route)
      || typeof pack !== 'string' || typeof path !== 'string') throw new Error('Invalid master request');
    return { action, pack, path, triangles, route, prompt: `${action}: ${path}` };
  }
  if (typeof retain !== 'boolean') throw new Error('Choose whether to retain the master');
  if (!kinds.includes(kind)) throw new Error(`Choose a kind: ${kinds.join(' or ')}`);
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) throw new Error('Enter a prompt of 1 to 2000 characters');
  if (pack !== undefined && (typeof pack !== 'string' || !pack)) throw new Error('Choose a custom pack');
  if ((image !== undefined || imageData !== undefined) && pack === undefined) throw new Error('Building a mesh from an image needs a custom pack');
  if (height !== undefined && (!Number.isFinite(height) || height <= 0 || height > 100)) throw new Error('Height must be from 0 to 100 meters');
  if (kind === 'prop' && pack !== undefined && height === undefined) throw new Error('Props need a height in meters');
  const most = pack === undefined ? 8 : 6;
  if (takes !== undefined && (!Number.isInteger(takes) || takes < 1 || takes > most)) throw new Error(`Choose 1 to ${most} ${pack === undefined ? 'image' : 'mesh'} takes`);
  if (!qualities.includes(quality)) throw new Error(`Choose a quality: ${qualities.join(' or ')}`);
  const [least, limit] = triangleLimits[kind];
  if (triangles !== undefined && (!Number.isInteger(triangles) || triangles < least || triangles > limit)) throw new Error(`Choose ${least} to ${limit} triangles`);
  return { kind, prompt: prompt.trim(), pack, height, takes, quality, triangles, retain };
}

// Publish the GLB last so a scanner never sees it without its metadata and preview.
async function publish(directory, built, metadata, index) {
  const slug = metadata.prompt.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 5).join('-').slice(0, 60) || metadata.kind;
  for (let copy = 1; ; copy++) {
    const base = join(directory, `${slug}_${copy}`);
    const sidecar = `${base}.glb.json`;
    let fd;
    try { fd = openSync(sidecar, 'wx'); }
    catch (error) { if (error.code === 'EEXIST') continue; throw error; }
    const written = [sidecar];
    try {
      try { writeFileSync(fd, JSON.stringify(metadata, null, 2) + '\n'); }
      finally { closeSync(fd); }
      for (const [source, suffix] of [[built.fbx, '.fbx'], [built.preview, '-preview.png'], [built.image, '-reference.png'], [built.glb, '.glb']]) {
        copyFileSync(source, base + suffix, constants.COPYFILE_EXCL);
        written.push(base + suffix);
      }
      await index(`${base}.glb`);
      return `${base}.glb`;
    } catch (error) {
      for (const file of written.reverse()) rmSync(file, { force: true });
      if (error.code !== 'EEXIST' || written.includes(`${base}.glb`)) throw error;
    }
  }
}

// Prop and character generation: reference images from a prompt, then a mesh from a picked image, cleaned up, rigged
// for characters and saved into a custom pack. mesh/make.py stays running between jobs with the mesh model loaded, in
// system memory unless it is generating. settings.meshModels is the folder mesh/setup.sh filled.
export function meshJobs(db, previews, packs, { meshModels, audioModels }, sounds) {
  const fake = process.env.ASSET_BROWSER_MESH_WORKER;
  const hf = process.env.HF_HOME ?? (audioModels && join(audioModels, 'hf'));
  const setup = () => fake || (meshModels && hf) ? null : `In the Asset Browser config, set ${!meshModels ? 'meshModels to the WSL models directory (usually /home/<user>/.local/share/asset-gen)' : 'audioModels to the folder containing the hf cache'}. Restart Asset Browser after saving.`;
  const recent = new Map();
  let tail = Promise.resolve();
  let current;
  let saving;
  let worker;
  let idle;
  let loading;
  let draining;
  let drawing;
  let model = 'off';
  let loadedModel = 'trellis2';
  const models = modelLibrary(db, meshModels, python);
  const drafts = draftStore(packs.draftRoot);
  const hasJobs = () => [...recent.values()].some(job => !job.endedAt);

  function python(name, args) {
    const env = [`MESH_MODELS=${linuxPath(meshModels)}`, `HF_HOME=${linuxPath(hf ?? meshModels)}`];
    return windows ? ['wsl.exe', ['-e', 'env', ...env, 'python3', linuxPath(script(name)), ...args]]
      : ['env', [...env, 'python3', script(name), ...args]];
  }

  function startWorker() {
    const [cmd, argv] = fake ? [process.execPath, [fake]] : python('make.py', ['serve']);
    const child = spawn(cmd, argv, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const started = { child, stderr: '', closed: new Promise(done => child.on('close', done)) };
    child.stderr.on('data', chunk => { started.stderr = (started.stderr + chunk).slice(-4000); });
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', line => {
      if (line.startsWith('step: ')) started.request?.onStep(line.slice(6));
      else if (line.startsWith('model: ')) [, model, loadedModel = loadedModel] = line.split(' ');
      else if (line.startsWith('{')) started.request?.onAnswer(line);
    });
    child.on('error', error => started.request?.reject(error));
    child.on('close', () => {
      if (worker === started) { worker = undefined; model = 'off'; }
      started.request?.reject(new Error(started.stderr.trim().split('\n').slice(-20).join('\n') || 'The mesh service stopped'));
    });
    return started;
  }

  // Runs one make.py command in the service, showing its steps as the job's progress; resolves the JSON lines it printed.
  async function make(job, args) {
    clearTimeout(idle);
    await draining;
    const service = worker ??= startWorker();
    service.stderr = '';
    const results = [];
    return new Promise((resolve, reject) => {
      service.request = { reject, onStep: text => { job.progress = text; }, onAnswer: line => {
        let answer;
        try { answer = JSON.parse(line); } catch { return reject(new Error('Invalid mesh worker response')); }
        if (!('end' in answer)) results.push(answer);
        else if (answer.end) reject(new Error([...service.stderr.trim().split('\n').slice(-20), answer.end].join('\n').trim()));
        else resolve(results);
      } };
      service.child.stdin.write(JSON.stringify(args.map(arg => linuxPath(String(arg)))) + '\n');
    }).finally(() => { service.request = undefined; });
  }

  // Closing stdin ends the service with everything it started, also in the middle of a job.
  async function unload() {
    clearTimeout(idle);
    if (!worker) return draining;
    const { child, closed } = worker;
    worker = undefined;
    model = 'unloading';
    child.stdin.end();
    draining = closed.then(() => { draining = undefined; model = 'off'; });
    await draining;
  }
  const resetIdle = () => {
    clearTimeout(idle);
    if (worker && !hasJobs()) idle = setTimeout(unload, idleMinutes * 60_000).unref();
  };

  // Codex runs beside the server, so drawing with OpenAI needs neither the GPU nor the mesh service.
  async function drawReferences(job, directory, takes) {
    if (job.imageOrigin === 'local') {
      await sounds?.unload();
      if (job.state === 'stopping') throw new Error('Stopped');
      return drawLocally(job, directory, { ...job, model: 'flux2', takes });
    }
    job.progress = 'Drawing with OpenAI';
    drawing = new AbortController();
    try {
      const drawn = await drawWithOpenAI({ kind: job.kind, prompt: job.prompt, takes, signal: drawing.signal,
        pose: job.kind === 'character' ? mannequinPose() : undefined });
      mkdirSync(directory);
      return drawn.map((bytes, i) => {
        const path = join(directory, `openai-${i + 1}.png`);
        writeFileSync(path, bytes);
        writeFileSync(join(directory, `openai-${i + 1}.json`), JSON.stringify({ model: 'openai', sha256: createHash('sha256').update(bytes).digest('hex') }));
        return path;
      });
    } catch (error) {
      throw new Error(`OpenAI drew no image: ${error.message}. FLUX.2 klein can draw it on this machine instead.`, { cause: error });
    } finally { drawing = undefined; }
  }

  async function drawLocally(job, directory, { kind, prompt, style, model: painter, takes, seed = 0 }) {
    const [{ images }] = await make(job, ['images', kind, directory, brief[kind](prompt, style), '--model', painter, '--takes', takes, '--seed', seed]);
    return images.map(nativePath);
  }

  // Runs a draft's steps in the queue, up to its next stop, or to the end and into a pack if one was given.
  async function runDraft(job, work) {
    const halt = () => { if (job.state === 'stopping') throw new Error('Stopped'); };
    const run = async args => {
      halt();
      await sounds?.unload();
      halt();
      const results = await make(job, args);
      return results.map(result => Object.fromEntries(Object.entries(result).map(([key, value]) => [key, typeof value === 'string' ? nativePath(value) : value])));
    };
    const draw = async ({ kind, prompt, style, model: painter, takes, seed }) => {
      if (painter !== 'openai') {
        await sounds?.unload();
        halt();
        const files = await drawLocally(job, join(work, 'images'), { kind, prompt, style, model: painter, takes, seed });
        return files.map((file, i) => ({ bytes: readFileSync(file), seed: seed + i }));
      }
      job.progress = 'Drawing with OpenAI';
      drawing = new AbortController();
      try {
        return (await drawWithOpenAI({ kind, prompt, style, takes, signal: drawing.signal, pose: kind === 'character' ? mannequinPose() : undefined }))
          .map(bytes => ({ bytes }));
      } catch (error) {
        throw new Error(`OpenAI drew no image: ${error.message}`, { cause: error });
      } finally { drawing = undefined; }
    };
    if (job.step !== 'save') {
      await drafts.run(job.draft, job.step, job.auto, { run, draw, onStep: step => { job.step = step; } });
      halt();
      if (!job.pack) return;
      job.step = 'save';
    }
    const draft = drafts.get(job.draft);
    const dir = drafts.folder(draft.id);
    const [image, mesh, finish] = ['image', 'mesh', 'finish'].map(step => drafts.picked(draft, step));
    if (!finish) throw new Error('Finish the asset before saving it');
    const files = Object.fromEntries(Object.entries(finish.files).map(([key, file]) => [key, join(dir, file)]));
    const local = image.model !== 'openai' && image.model !== 'supplied';
    job.results = await saveToPack(job, work, { ...finish.built, delivery: { ...finish.built.delivery, quality: mesh.quality, warnings: [...finish.warnings] } },
      files, join(dir, image.picture), { kind: draft.kind, prompt: draft.prompt, style: draft.style, height: finish.height, pack: job.pack, retain: true,
        imageOrigin: local ? 'local' : image.model, imageModel: local ? imageModels[image.model].label : null, imageSeed: image.seed });
    drafts.note(draft.id, { saved: [...draft.saved, { pack: job.results[0].pack, path: job.results[0].path, take: finish.id }] });
  }

  // Only WSL can read the mesh models folder, so Windows asks it for the picture.
  function mannequinPose() {
    const path = `${meshModels}/mannequin/pose.png`;
    return windows ? execFileSync('wsl.exe', ['-e', 'cat', path], { maxBuffer: 16 * 1024 * 1024, windowsHide: true }) : readFileSync(path);
  }

  function published(pack, glb, metadata) {
    const path = basename(glb);
    const asset = assetAt(db, pack, path, previews);
    if (!asset) throw new Error(`Check the previous collection publication: ${path} is not indexed`);
    return [{ pack, path, file: glb, fbx: glb.replace(/\.glb$/, '.fbx'), kind: asset.kind, master: metadata.master, warnings: metadata.delivery?.warnings }];
  }

  async function riggedPreview(job, work, fbx, clip) {
    const copy = join(work, 'preview.fbx');
    copyFileSync(fbx, copy);
    await make(job, ['preview', copy]);
    const preview = join(work, 'preview.glb');
    await matchMannequin(preview, clip);
    return preview;
  }

  // asset says what was built and where it goes; built and files are what the mesh worker made of it.
  async function saveToPack(job, work, built, files, image, asset) {
    const clip = asset.kind === 'character' && !fake && mannequinClip(db, previews);
    let rigged;
    if (clip) {
      try { rigged = await riggedPreview(job, work, files.fbx, clip); }
      catch (error) {
        if (job.state === 'stopping') throw error;
        built.delivery.warnings.push(`Static preview only: ${error.message}`);
      }
    }
    if (job.state === 'stopping') throw new Error('Stopped');
    const { directory, pack } = packs.target(asset.pack);
    const rig = files.rig && JSON.parse(readFileSync(files.rig, 'utf8'));
    const metadata = { prompt: asset.prompt, style: asset.style, kind: asset.kind, height: asset.height ?? null, collectionItem: asset.collectionItem,
      imageOrigin: asset.imageOrigin, imageModel: asset.imageModel, imageSeed: asset.imageSeed, delivery: built.delivery,
      model: built.delivery?.model ?? 'microsoft/TRELLIS.2-4B', pick: built.pick, openEdges: built.open_edges,
      referenceDetail: built.reference_detail, candidates: built.candidates,
      ...(rig && { rig: { spanRatio: rig.span_ratio, limbOffsetCm: rig.limb_offset_cm } }), createdAt: new Date().toISOString() };
    saving = job;
    job.progress = 'Saving to pack';
    const discard = asset.retain && saveMaster(packs.masterRoot, files, metadata);
    const glb = await publish(directory, { ...files, image }, metadata, file => indexFolderMesh(db, previews, pack, file, rigged))
      .catch(error => { if (discard) discard(); throw error; });
    return published(pack, glb, metadata);
  }

  async function run(job, bytes) {
    current = job;
    job.startedAt = Date.now();
    if (job.state !== 'stopping') job.state = 'running';
    let work;
    try {
      work = mkdtempSync(join(tmpdir(), 'asset-browser-mesh-'));
      // One GPU job at a time: the sound model leaves the card before a mesh job starts.
      if (job.state === 'stopping') throw new Error('Stopped');
      if (job.action === 'draft') return await runDraft(job, work);
      if (job.action === 'preview') {
        const clip = mannequinClip(db, previews);
        if (!meshModels || !clip) throw new Error('Set up Blender and index a UE5 Manny animation pack first');
        const source = previewSource(db, packs, job);
        const rigged = await riggedPreview(job, work, source.fbx, clip);
        if (job.state === 'stopping') throw new Error('Stopped');
        if (source.sha256 !== previewSource(db, packs, job).sha256) throw new Error('Character changed while preparing preview');
        saving = job;
        await indexFolderMesh(db, previews, job.pack, source.file, rigged);
        job.results = [{ pack: job.pack, path: job.path, previewRig: 'manny' }];
        return;
      }
      if (job.action) {
        job.results = [await masterAction(db, packs, job, async (kind, archive) => {
          if (!fake && !meshModels) throw new Error('Set meshModels to export from a master');
          await sounds?.unload();
          if (job.state === 'stopping') throw new Error('Stopped');
          const [built] = await make(job, ['export', kind, join(work, 'export'), archive, job.triangles, job.route]);
          saving = job;
          return built;
        })];
        return;
      }
      let image;
      // The CLI may have disconnected after publication, even across a server restart.
      if (job.collectionItem) {
        const { directory, pack } = packs.target(job.pack);
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith('.glb.json')) continue;
          const raw = readFileSync(join(directory, entry.name), 'utf8');
          if (!raw.includes(job.collectionItem)) continue;
          const metadata = JSON.parse(raw);
          if (metadata.collectionItem !== job.collectionItem) continue;
          if (metadata.prompt !== job.prompt || metadata.kind !== job.kind) throw new Error('Check the previous collection publication before retrying');
          job.results = published(pack, join(directory, entry.name.slice(0, -5)), metadata);
          return;
        }
      }
      if (bytes) {
        await validateReference(bytes);
        image = join(work, 'reference.png');
        writeFileSync(image, bytes);
      }
      if (job.state === 'stopping') throw new Error('Stopped');
      if (!image) {
        const images = await drawReferences(job, join(work, 'images'), job.pack ? 1 : job.takes ?? (job.imageOrigin === 'openai' ? 2 : 4));
        if (!job.pack) {
          // Images only: keep them where the caller can look at them and pick one.
          job.results = images.map(file => ({ image: file, imageOrigin: job.imageOrigin,
            imageModel: job.imageModel, imageSeed: referenceFile(file).imageSeed }));
          return;
        }
        [image] = images;
        job.imageSeed = referenceFile(image).imageSeed;
      }
      if (job.state === 'stopping') throw new Error('Stopped');
      await sounds?.unload();
      if (job.state === 'stopping') throw new Error('Stopped');
      const [built] = await make(job, ['build', job.kind, join(work, 'build'), image, '--quality', job.quality, ...(job.height ? ['--height', job.height] : []),
        ...(job.takes ? ['--takes', job.takes] : []), ...(job.triangles ? ['--triangles', job.triangles] : []), ...(job.retain ? ['--retain'] : [])]);
      const files = Object.fromEntries(Object.entries(built).map(([key, value]) => [key, typeof value === 'string' ? nativePath(value) : value]));
      job.results = await saveToPack(job, work, built, files, image, job);
    } catch (error) {
      if (job.state !== 'stopping') job.error = error.message;
      if (job.draft && job.error) drafts.note(job.draft, { error: { step: job.step, message: job.error } });
    } finally {
      // Image takes stay for the caller to pick from; everything else was copied out.
      if (job.results.some(result => result.image)) rmSync(join(work, 'build'), { recursive: true, force: true });
      else if (work) rmSync(work, { recursive: true, force: true });
      job.state = job.state === 'stopping' ? 'stopped' : job.error ? 'failed' : 'done';
      job.progress = { done: job.pack ? 'Saved to pack' : job.draft ? 'Done' : 'Pick an image and build it', stopped: 'Stopped', failed: 'Generation failed' }[job.state];
      job.endedAt = Date.now();
      saving = undefined;
      current = undefined;
      resetIdle();
    }
  }

  const staysPut = () => { if (models.move().progress) throw new Error('Wait until the models have moved'); };

  function enqueue(job, bytes) {
    staysPut();
    if ([...recent.values()].filter(({ endedAt }) => !endedAt).length >= 32) throw new Error('The mesh queue is full');
    recent.set(job.id, job);
    if (recent.size > 50) recent.delete([...recent.values()].find(old => old.endedAt)?.id);
    tail = tail.then(() => run(job, bytes));
    return job;
  }

  function startDraft(id, { step, auto, pack }) {
    const missing = setup();
    if (missing) throw new Error(missing);
    if (sounds?.busy()) throw new Error('Wait for sound generation to finish before generating meshes');
    const { prompt, kind } = drafts.get(id);
    return enqueue({ id: randomUUID(), action: 'draft', draft: id, step, auto, pack, prompt, kind, state: 'queued', progress: 'Queued', results: [] });
  }

  // Everything the page and the CLI can do with an asset in progress.
  async function draft({ action, id, step, take, auto, ...input }) {
    const pack = input.pack === undefined ? undefined : packs.target(input.pack).pack;
    if (pack && !auto && action !== 'save') throw new Error('Choose the pack when saving, or when nothing stops before it');
    if (action === 'new') {
      const { bytes } = input.image === undefined && input.imageData === undefined ? {} : reference(input);
      if (bytes) await validateReference(bytes);
      const created = drafts.create({ ...input, imageModel: input.imageModel ?? models.first('image'), meshModel: input.meshModel ?? models.first('mesh') }, bytes);
      startDraft(created.id, { auto, pack });
      return created;
    }
    if ([...recent.values()].some(job => job.draft === id && !job.endedAt)) throw new Error('Wait until this asset has finished its step, or stop it');
    if (step !== undefined && !steps.includes(step)) throw new Error(`Choose a step: ${steps.join(', ')}`);
    if (action === 'pick') return drafts.pick(id, step, take);
    if (action === 'set') return drafts.update(id, input);
    if (action === 'delete') { drafts.remove(id); return { deleted: true }; }
    if (action === 'run') {
      const before = steps.slice(0, step ? steps.indexOf(step) : 0).find(earlier => !drafts.get(id).pick[earlier]);
      if (before) throw new Error(`The ${before} step comes first`);
      startDraft(id, { step, auto, pack });
      return drafts.get(id);
    }
    if (action === 'save') {
      if (!pack) throw new Error('Choose a pack to save to');
      startDraft(id, { step: 'save', pack });
      return drafts.get(id);
    }
    throw new Error('Choose what to do: new, run, pick, set, save or delete');
  }

  return {
    draft,
    draftFile: drafts.file,
    drafts: () => ({ drafts: drafts.list(), style: drafts.lastStyle(), models: models.list(), move: models.move() }),
    modelFiles: models.files,
    async changeModel(action, id) {
      if (action === 'move') {
        if (loading || hasJobs()) throw new Error('Wait until no asset is being generated');
        await unload();
      }
      return models.change(action, id);
    },
    busy: () => Boolean(loading) || hasJobs(),
    list: () => ({ jobs: [...recent.values()].reverse(), setup: setup(), model, loadedModel, idleMinutes, qualities, triangleLimits, acceptsImageData: true, masters: true, collections: true }),
    enqueue(input) {
      const missing = setup();
      if (missing && !input.action) throw new Error(missing);
      if (sounds?.busy()) throw new Error('Wait for sound generation to finish before generating meshes');
      const spec = request(input);
      if (spec.pack) spec.pack = packs.target(spec.pack).pack;
      const { bytes, ...origin } = spec.action ? {} : reference(input);
      if (!bytes && origin.imageOrigin === 'openai' && !spec.pack && spec.takes > 4) throw new Error('OpenAI draws up to 4 images at a time');
      if (input.collectionItem !== undefined) {
        if (!bytes || !spec.retain || typeof input.collectionItem !== 'string' || !/^[a-f0-9-]{36}$/.test(input.collectionItem)) throw new Error('Invalid collection item');
        spec.collectionItem = input.collectionItem;
      }
      return enqueue({ ...spec, ...origin, id: randomUUID(), state: 'queued', progress: 'Queued', results: [] }, bytes);
    },
    wait: () => tail,
    // A reference image an images-only job drew, for the page to show.
    image: (id, take) => recent.get(id)?.results[take]?.image,
    async load() {
      const missing = setup();
      if (missing) throw new Error(missing);
      if (hasJobs()) throw new Error('The model loads with the running job');
      staysPut();
      loading ??= make({}, ['load']).finally(() => { loading = undefined; resetIdle(); });
      tail = loading.catch(() => {});
      await loading;
    },
    async unload() {
      if (hasJobs()) throw new Error('Stop mesh generation before unloading its model');
      await unload();
    },
    stop(id) {
      const job = recent.get(id);
      if (!job || job.endedAt) throw new Error('That mesh job is no longer running');
      if (job === saving) throw new Error('Already saving to pack');
      job.state = 'stopping';
      job.progress = 'Stopping';
      if (job !== current) return;
      if (drawing) drawing.abort();
      else void unload();
    },
    async shutdown() {
      for (const job of recent.values()) if (!job.endedAt && job !== saving) job.state = 'stopping';
      await models.shutdown();
      await unload();
      await tail;
    },
  };
}
