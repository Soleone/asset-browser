import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { assetAt } from './catalog.js';
import { useUnrealBones } from './mesh-preview.js';
import { addMissingSizes, indexFolderGlb } from './folders.js';
import { reference, referenceFile, validateReference } from './mesh-reference.js';
import { linuxPath, nativePath } from './windows.js';
import { brief, drawWithOpenAI, skinBrief } from './openai-images.js';
import { judgeSize, validSize } from './checks.js';
import { creatureBuilds, draftStore, steps } from './drafts.js';
import { soundModel } from './generate.js';
import { generationQueue } from './generation-queue.js';
import { imageModels, modelLibrary } from './generation-models.js';
import { asker, parseVision } from './labelers.js';
import { masterAction, previewSource, saveMaster, skinSource, triangleLimits } from './mesh-master.js';
import { meshSizeCm } from './mesh-size.js';
import { clipOnly, motionStore, publishMotion, writeManny } from './motion.js';
import { motionSentence } from './direction.js';
import { metahumanMotionViews, metahumanOptions, metahumanStaticViews, renderMetahumanPreview, validateMetahumanOptions } from './ue-metahuman.js';

const kinds = ['prop', 'character'];
export const qualities = ['draft', 'standard'];
const script = name => fileURLToPath(new URL(`../mesh/${name}`, import.meta.url));
const windows = process.platform === 'win32';

function request({ kind, prompt, pack, image, imageData, size, takes, quality = 'standard', retain = true, action, path, triangles, route = 'grid' }) {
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
  if (size !== undefined && !validSize(size)) throw new Error('Choose a longest side of up to 100 meters, or none to have it estimated');
  const most = pack === undefined ? 8 : 6;
  if (takes !== undefined && (!Number.isInteger(takes) || takes < 1 || takes > most)) throw new Error(`Choose 1 to ${most} ${pack === undefined ? 'image' : 'mesh'} takes`);
  if (!qualities.includes(quality)) throw new Error(`Choose a quality: ${qualities.join(' or ')}`);
  const [least, limit] = triangleLimits[kind];
  if (triangles !== undefined && (!Number.isInteger(triangles) || triangles < least || triangles > limit)) throw new Error(`Choose ${least} to ${limit} triangles`);
  return { kind, prompt: prompt.trim(), pack, size, takes, quality, triangles, retain };
}

const slugOf = (text, words) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, words).join('-').slice(0, 60);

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
        copyFileSync(source, base + suffix, constants.COPYFILE_EXCL);
        written.push(base + suffix);
      }
      if (built.textures && Object.keys(built.textures).length) {
        const texDir = `${base}-textures`;
        mkdirSync(texDir, { recursive: true });
        dirs.push(texDir);
        for (const [channel, source] of Object.entries(built.textures)) {
          if (!source) continue;
          const dest = join(texDir, `${channel}.png`);
          copyFileSync(source, dest, constants.COPYFILE_EXCL);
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
      for (const { startedAt, phases, ...job } of jobs) db.prepare('INSERT INTO unfinished_jobs (job) VALUES (?)').run(JSON.stringify(job));
    },
    take: () => db.prepare('DELETE FROM unfinished_jobs RETURNING id, job').all().sort((a, b) => a.id - b.id).map(({ job }) => JSON.parse(job)),
  };
}

// Prop and character generation: reference images from a prompt, then a mesh from a picked image, cleaned up, rigged
// for characters and saved into a custom pack. mesh/make.py stays running between jobs with the last model loaded.
// settings.meshModels is the folder mesh/setup.sh filled.
export function meshJobs(db, previews, packs, { meshModels, audioModels, scratch }, sounds) {
  const fake = process.env.ASSET_BROWSER_MESH_WORKER;
  const hf = process.env.HF_HOME ?? (audioModels && join(audioModels, 'hf'));
  const setup = () => fake || (meshModels && hf) ? null : `In the Asset Browser config, set ${!meshModels ? 'meshModels to the WSL models directory (usually /home/<user>/.local/share/asset-gen)' : 'audioModels to the folder containing the hf cache'}. Restart Asset Browser after saving.`;
  const recent = new Map();
  const queue = sounds?.queue ?? generationQueue(db);
  let current;
  let saving;
  let worker;
  let loading;
  let draining;
  let drawing;
  const models = modelLibrary(db, meshModels, python);
  const drafts = draftStore(packs.draftRoot);
  const motions = motionStore(packs.motionRoot);
  const unfinished = unfinishedJobs(db);
  addMissingSizes(db);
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
      service.request = { reject, onStep: text => { job.progress = text; }, onPhase: name => { job.phases[name] = Date.now(); }, onAnswer: line => {
        let answer;
        try { answer = JSON.parse(line); } catch { return reject(new Error('Invalid mesh worker response')); }
        if (!('end' in answer)) onResult ? onResult(answer) : results.push(answer);
        else if (answer.end) reject(new Error([answer.end, ...service.stderr.trim().split('\n').slice(-20)].join('\n').trim()));
        else resolve(results);
      } };
      service.child.stdin.write(JSON.stringify(args.map(arg => linuxPath(String(arg)))) + '\n');
    }).finally(() => { service.request = undefined; });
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

  // Codex runs beside the server, so drawing with OpenAI needs neither the GPU nor the mesh service.
  async function drawReferences(job, directory, takes) {
    if (job.imageOrigin === 'local') {
      await sounds?.release();
      if (job.state === 'stopping') throw new Error('Stopped');
      return drawLocally(job, directory, { ...job, model: 'flux2', takes });
    }
    job.progress = 'Drawing with OpenAI';
    drawing = new AbortController();
    try {
      const drawn = await drawWithOpenAI({ kind: job.kind, prompt: job.prompt, takes, signal: drawing.signal,
        pose: posePicture(job.kind) });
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

  async function estimateSize(job, asset, picture) {
    job.progress = 'Estimating the size';
    drawing = new AbortController();
    try { return await judgeSize(asker(parseVision('codex:gpt-6-luna:medium'), drawing.signal), asset, picture); }
    catch (error) { throw new Error(`Couldn't estimate the size: ${error.message}. Enter its longest side instead.`, { cause: error }); }
    finally { drawing = undefined; }
  }

  async function drawLocally(job, directory, { kind, prompt, style, build, original, model: painter, takes, seed = 0 }) {
    const [{ images }] = await make(job, ['images', kind, directory, original ? skinBrief(kind, prompt) : brief[kind](prompt, style, creatureBuilds[build]),
      '--model', painter, '--takes', takes, '--seed', seed, ...(original ? ['--skin-of', original] : []), ...(build ? ['--build', build] : [])]);
    return images.map(nativePath);
  }

  // Runs a draft's steps in the queue, up to its next stop, or to the end and into a pack if one was given.
  async function runDraft(job, work) {
    const halt = () => { if (job.state === 'stopping') throw new Error('Stopped'); };
    const run = async args => {
      halt();
      await sounds?.release();
      halt();
      const results = await make(job, args);
      const mapPaths = value => typeof value === 'string' ? nativePath(value)
        : value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === 'string' ? nativePath(v) : v]))
          : value;
      return results.map(result => Object.fromEntries(Object.entries(result).map(([key, value]) => [key, mapPaths(value)])));
    };
    const draw = async ({ kind, prompt, style, settings: { build }, original, model: painter, takes, seed }) => {
      if (painter !== 'openai') {
        await sounds?.release();
        halt();
        const files = await drawLocally(job, join(work, 'images'), { kind, prompt, style, build, original, model: painter, takes, seed });
        return files.map((file, i) => ({ bytes: readFileSync(file), seed: seed + i }));
      }
      job.progress = 'Drawing with OpenAI';
      drawing = new AbortController();
      try {
        return (await drawWithOpenAI({ kind, prompt, style, body: creatureBuilds[build], takes, signal: drawing.signal, pose: posePicture(kind, build) }))
          .map(bytes => ({ bytes }));
      } catch (error) {
        throw new Error(`OpenAI drew no image: ${error.message}`, { cause: error });
      } finally { drawing = undefined; }
    };
    if (job.step !== 'save') {
      await drafts.run(job.draft, job.step, job.auto, { run, draw, estimateSize: (draft, picture) => { halt(); return estimateSize(job, draft, picture); }, onStep: step => { job.step = step; } });
      halt();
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
        skinOf: draft.skinOf && { ...draft.skinOf, look: draft.prompt }, style: draft.style, size: finish.size, pack: job.pack, retain: true,
        assembly: finish.assembly, metahuman,
        imageOrigin: local ? 'local' : image.model, imageModel: local ? imageModels[image.model].label : null, imageSeed: image.seed });
    drafts.note(draft.id, { saved: [...draft.saved, { pack: job.results[0].pack, path: job.results[0].path, take: finish.id }] });
  }

  async function runMetahumanPreview(job) {
    const draft = drafts.get(job.draft);
    const finish = draft.takes.finish.find(take => take.id === job.take);
    if (!finish || finish.assembly !== 'metahuman-garment') throw new Error('Finish the character as MH Garment before previewing in Unreal');
    const dir = drafts.folder(draft.id);
    const outDir = join(dir, 'finish', finish.id, 'metahuman');
    mkdirSync(outDir, { recursive: true });
    await sounds?.release();
    await unload();
    if (job.state === 'stopping') throw new Error('Stopped');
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
    drawing = new AbortController();
    try {
      const result = await renderMetahumanPreview({
        fbx: join(dir, finish.files.fbx),
        handsFbx: finish.files.hands ? join(dir, finish.files.hands) : null,
        textures,
        preset: job.preset,
        hair: job.hair,
        hairColor: job.hairColor,
        motion: job.motion,
        outDir,
        // Unreal's compiled shaders stay here, so later previews start faster.
        scratch: join(scratch ?? tmpdir(), 'metahuman-preview'),
        characterName: `AB_${draft.id.slice(0, 8)}_${job.preset.replace(/[^a-zA-Z0-9]/g, '')}`,
        signal: drawing.signal,
      });
      drafts.saveMetahuman(draft.id, finish.id, result);
    } finally { drawing = undefined; }
  }

  async function runMotion(job, work) {
    const { prompt, duration, loop, direction } = motions.get(job.motion);
    const effective = direction ? motionSentence(direction.effective) : prompt;
    motions.note(job.motion, { error: undefined });
    job.phases = { load: Date.now() };
    const body = join(work, 'manny.glb');
    if (!fake) await writeManny(db, previews, body);
    await sounds?.release();
    if (job.state === 'stopping') throw new Error('Stopped');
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
    const { generate, fit } = job.phases;
    motions.note(job.motion, { seconds: { take: (fit - generate) / 1000 / job.takes, fit: (Date.now() - fit) / 1000 } });
  }

  // What characters and creatures are painted over. Only WSL can read the mesh models folder, so Windows asks it for the
  // mannequin.
  function posePicture(kind, build) {
    if (kind === 'prop') return;
    if (kind === 'creature') return readFileSync(script(`creature/pose-${creatureBuilds[build]}.png`));
    const path = `${meshModels}/mannequin/pose.png`;
    return windows ? execFileSync('wsl.exe', ['-e', 'cat', path], { maxBuffer: 16 * 1024 * 1024, windowsHide: true }) : readFileSync(path);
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
      try { rigged = await riggedPreview(job, work, files.fbx); }
      catch (error) {
        if (job.state === 'stopping') throw error;
        built.delivery.warnings.push(`Static preview only: ${error.message}`);
      }
    }
    if (job.state === 'stopping') throw new Error('Stopped');
    const { directory, pack } = packs.target(asset.pack);
    const rig = files.rig && JSON.parse(readFileSync(files.rig, 'utf8'));
    const metadata = { prompt: asset.prompt, skinOf: asset.skinOf, style: asset.style, kind: asset.kind, size: asset.size ?? null,
      imageOrigin: asset.imageOrigin, imageModel: asset.imageModel, imageSeed: asset.imageSeed, delivery: built.delivery,
      model: built.delivery?.model ?? 'microsoft/TRELLIS.2-4B', pick: built.pick, openEdges: built.open_edges,
      referenceDetail: built.reference_detail, candidates: built.candidates,
      ...(built.clips && { clips: built.clips }),
      // Lizards and snakes have a skeleton and movements of their own.
      ...(built.clips && creatureBuilds[built.delivery.build] === 'legs' && { credit: 'Skeleton, idle, walk and run based on the Khronos Fox by PixelMannen (CC0), tomkranis, AsoboStudio and scurest (CC BY 4.0)' }),
      ...(asset.metahuman && { metahuman: asset.metahuman }),
      ...(rig && { rig: { spanRatio: rig.span_ratio, limbOffsetCm: rig.limb_offset_cm } }), createdAt: new Date().toISOString() };
    saving = job;
    job.progress = 'Saving to pack';
    const discard = asset.retain && saveMaster(packs.masterRoot, files, metadata);
    const glb = await publish(directory, { ...files, image }, metadata, file => indexFolderGlb(db, previews, pack, file, rigged))
      .catch(error => { if (discard) discard(); throw error; });
    const path = basename(glb);
    return [{ pack, path, file: glb, fbx: glb.replace(/\.glb$/, '.fbx'), kind: assetAt(db, pack, path, previews).kind, master: metadata.master, warnings: metadata.delivery?.warnings }];
  }

  async function run(job, bytes) {
    current = job;
    job.startedAt = Date.now();
    if (job.state !== 'stopping') Object.assign(job, { state: 'running', progress: 'Starting' });
    let work;
    try {
      work = mkdtempSync(join(tmpdir(), 'asset-browser-mesh-'));
      // One GPU job at a time: the sound model leaves the card before a mesh job starts.
      if (job.state === 'stopping') throw new Error('Stopped');
      if (job.action === 'draft') return await runDraft(job, work);
      if (job.action === 'metahuman-preview') return await runMetahumanPreview(job);
      if (job.action === 'motion') return await runMotion(job, work);
      if (job.action === 'preview') {
        if (!meshModels) throw new Error('Set up Blender first');
        const source = previewSource(db, packs, job);
        const rigged = await riggedPreview(job, work, source.fbx);
        if (job.state === 'stopping') throw new Error('Stopped');
        if (source.sha256 !== previewSource(db, packs, job).sha256) throw new Error('Character changed while preparing preview');
        saving = job;
        await indexFolderGlb(db, previews, job.pack, source.file, rigged);
        job.results = [{ pack: job.pack, path: job.path, previewRig: 'manny' }];
        return;
      }
      if (job.action) {
        job.results = [await masterAction(db, packs, job, async (kind, archive) => {
          if (!fake && !meshModels) throw new Error('Set meshModels to export from a master');
          await sounds?.release();
          if (job.state === 'stopping') throw new Error('Stopped');
          const [built] = await make(job, ['export', kind, join(work, 'export'), archive, job.triangles, job.route]);
          saving = job;
          return built;
        })];
        return;
      }
      let image;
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
      if (job.kind === 'prop') job.size ??= await estimateSize(job, job, image);
      await sounds?.release();
      if (job.state === 'stopping') throw new Error('Stopped');
      const [built] = await make(job, ['build', job.kind, join(work, 'build'), image, '--quality', job.quality, ...(job.kind === 'prop' ? ['--size', job.size] : []),
        ...(job.takes ? ['--takes', job.takes] : []), ...(job.triangles ? ['--triangles', job.triangles] : []), ...(job.retain ? ['--retain'] : [])]);
      const files = Object.fromEntries(Object.entries(built).map(([key, value]) => [key, typeof value === 'string' ? nativePath(value) : value]));
      job.results = await saveToPack(job, work, built, files, image, job);
    } catch (error) {
      if (job.state !== 'stopping') job.error = error.message;
      if (job.draft && job.error) drafts.note(job.draft, { error: { step: job.step, message: job.error } });
      if (job.motion && job.error) motions.note(job.motion, { error: job.error });
    } finally {
      // Image takes stay for the caller to pick from; everything else was copied out.
      if (job.results.some(result => result.image)) rmSync(join(work, 'build'), { recursive: true, force: true });
      else if (work) rmSync(work, { recursive: true, force: true });
      job.state = job.state === 'stopping' ? 'stopped' : job.error ? 'failed' : 'done';
      job.progress = { done: job.pack ? 'Saved to pack' : job.draft || job.motion ? 'Done' : 'Pick an image and build it', stopped: 'Stopped', failed: 'Generation failed' }[job.state];
      job.endedAt = Date.now();
      saving = undefined;
      current = undefined;
    }
  }

  const staysPut = () => { if (models.move().progress) throw new Error('Wait until the models have moved'); };

  // The model a job loads first and the one it ends with, so the queue can run jobs that share one together.
  function modelsOf(job, bytes) {
    const used = [];
    if (job.action === 'motion') used.push('kimodo');
    else if (job.action === 'draft' && job.step !== 'save') {
      const draft = drafts.get(job.draft);
      const { imageModel, meshModel, underside } = draft.settings;
      const models = { image: Object.hasOwn(imageModels, imageModel) && imageModel !== 'openai' && imageModel, mesh: draft.skinOf ? 'trellis2' : meshModel, finish: underside && 'flux2' };
      used.push(...drafts.ahead(draft, job.step, job.auto).map(step => models[step]));
    } else if (!job.action) used.push(!bytes && job.imageOrigin === 'local' && 'flux2', job.pack && 'trellis2');
    const [needs, ...later] = used.filter(Boolean);
    return { needs, leaves: later.at(-1) ?? needs };
  }

  function enqueue(job, bytes) {
    staysPut();
    if ([...recent.values()].filter(({ endedAt }) => !endedAt).length >= 32) throw new Error('The mesh queue is full');
    Object.assign(job, { state: 'queued', progress: 'Queued', queuedAt: Date.now(), results: [] });
    recent.set(job.id, job);
    if (recent.size > 50) recent.delete([...recent.values()].find(old => old.endedAt)?.id);
    queue.add(job.id, () => run(job, bytes), modelsOf(job, bytes));
    return job;
  }

  function startDraft(id, { step, auto, pack }) {
    const missing = setup();
    if (missing) throw new Error(missing);
    const { prompt, kind } = drafts.get(id);
    return enqueue({ id: randomUUID(), action: 'draft', draft: id, step, auto, pack, prompt, kind });
  }

  // Everything but the look comes from the mesh. A skin of a skin belongs to the same original.
  function createSkin(id, { prompt, takes, skinOf }) {
    const { pack } = packs.target(skinOf.pack);
    const { file, meta, inputs } = skinSource(db, packs, { pack, path: skinOf.path });
    const { delivery } = meta;
    const original = meta.skinOf ?? { master: meta.master.id, name: skinOf.path.replace(/_\d+\.glb$/, ''), prompt: meta.prompt };
    return drafts.create({ id, kind: meta.kind, prompt, style: meta.style, takes, imageModel: 'flux2',
      size: meta.kind !== 'character' ? Math.round(Math.max(...meshSizeCm(file)) * 10) / 1000 : undefined,
      triangles: delivery.requestedTriangles, build: delivery.build, underside: delivery.underside ?? undefined,
      // Its colors are new, so the ones that glow have to be found again.
      glow: delivery.glow ? { strength: delivery.glow.strength } : undefined,
      skinOf: { master: original.master, name: original.name, prompt: original.prompt, pack } }, undefined, inputs);
  }

  // Everything the page and the CLI can do with an asset in progress.
  async function draft({ action, id, step, take, auto, ok, reason, ...input }) {
    const pack = input.pack === undefined ? undefined : packs.target(input.pack).pack;
    if (pack && !auto && action !== 'save') throw new Error('Choose the pack when saving, or when nothing stops before it');
    if (action === 'new' && input.skinOf) {
      const created = createSkin(id, input);
      startDraft(created.id, { auto, pack });
      return created;
    }
    if (action === 'new') {
      const { bytes } = input.image === undefined && input.imageData === undefined ? {} : reference(input);
      if (bytes) await validateReference(bytes);
      const created = drafts.create({ ...input, id, imageModel: input.imageModel ?? models.first('image'), meshModel: input.meshModel ?? models.first('mesh') }, bytes);
      startDraft(created.id, { auto, pack });
      return created;
    }
    if ([...recent.values()].some(job => job.draft === id && !job.endedAt)) throw new Error('Wait until this asset has finished its step, or stop it');
    if (step !== undefined && !steps.includes(step)) throw new Error(`Choose a step: ${steps.join(', ')}`);
    if (action === 'pick') return drafts.pick(id, step, take);
    if (action === 'review') return drafts.review(id, take, { ok, reason });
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
    throw new Error('Choose what to do: new, run, pick, review, set, save, metahuman-preview or delete');
  }

  // Everything the page can do with a described motion.
  async function motion({ action, id, take, takes = 3, pack, ...input }) {
    const working = id !== undefined && [...recent.values()].some(job => job.motion === id && !job.endedAt);
    if (action === 'new' || action === 'run') {
      const missing = setup() ?? (fake || models.list().motion[0].installed ? null : 'Set up Kimodo to make motion (see motion/README.md)');
      if (missing) throw new Error(missing);
      if (working) throw new Error('Wait until its takes are done');
      if (!Number.isInteger(takes) || takes < 1 || takes > 4) throw new Error('Choose 1 to 4 takes');
      const made = action === 'new' ? motions.create(input) : motions.get(id);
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

  return {
    draft,
    motion,
    motionFile: motions.file,
    draftFile: drafts.file,
    draftMetahumanFile: drafts.metahumanFile,
    draftOf: drafts.savedAs,
    drafts: () => ({ drafts: drafts.list(), motions: motions.list(), style: drafts.lastStyle(), models: models.list(), loaded: { ...queue.list(), sound: Boolean(sounds && !sounds.list().setup) }, move: models.move(), metahuman: metahumanOptions(), creatureBuilds }),
    modelFiles: models.files,
    async changeModel(action, id) {
      if (action === 'move') {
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
    list: () => ({ jobs: [...recent.values()].reverse(), setup: setup(), qualities, triangleLimits, acceptsImageData: true, masters: true, collections: 'drafts' }),
    enqueue(input) {
      const missing = setup();
      if (missing && !input.action) throw new Error(missing);
      const spec = request(input);
      if (spec.pack) spec.pack = packs.target(spec.pack).pack;
      const { bytes, ...origin } = spec.action ? {} : reference(input);
      if (!bytes && origin.imageOrigin === 'openai' && !spec.pack && spec.takes > 4) throw new Error('OpenAI draws up to 4 images at a time');
      return enqueue({ ...spec, ...origin, id: randomUUID() }, bytes);
    },
    wait: queue.done,
    // A reference image an images-only job drew, for the page to show.
    image: (id, take) => recent.get(id)?.results[take]?.image,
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
      if (job === saving) throw new Error('Already saving to pack');
      job.state = 'stopping';
      job.progress = 'Stopping';
      if (job !== current) return;
      if (drawing) drawing.abort();
      else void unload();
    },
    async shutdown() {
      unfinished.save([...recent.values()].filter(job => job.action && (job.draft || job.motion) && !job.endedAt && job !== saving && job.state !== 'stopping'));
      for (const job of recent.values()) if (!job.endedAt && job !== saving) job.state = 'stopping';
      await models.shutdown();
      await unload();
      await queue.done();
    },
  };
}
