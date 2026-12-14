import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { assetAt, mannequinClip } from './catalog.js';
import { matchMannequin } from './mesh-preview.js';
import { indexFolderMesh } from './folders.js';
import { reference, referenceFile, validateReference } from './mesh-reference.js';
import { nativePath } from './windows.js';
import { masterAction, previewSource, saveMaster } from './mesh-master.js';

const kinds = ['prop', 'character'];
const script = fileURLToPath(new URL('../mesh/make.py', import.meta.url));
const windows = process.platform === 'win32';
// The mesh models only run in WSL, so on Windows every path the pipeline sees is its /mnt form.
const linuxPath = path => windows ? path.replace(/^([a-z]):[\\/]/i, (_, drive) => `/mnt/${drive.toLowerCase()}/`).replaceAll('\\', '/') : path;

function request({ kind, prompt, pack, image, imageData, height, takes = 4, retain = true, action, path, triangles, route = 'grid' }) {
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
  if (!Number.isInteger(takes) || takes < 1 || takes > 8) throw new Error('Choose 1 to 8 image takes');
  return { kind, prompt: prompt.trim(), pack, height, takes, retain };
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
// for characters and saved into a custom pack. Each job runs mesh/make.py once; it loads its models itself, so nothing
// stays on the GPU between jobs. settings.meshModels is the folder mesh/setup.sh filled.
export function meshJobs(db, previews, packs, { meshModels, audioModels }, sounds) {
  const fake = process.env.ASSET_BROWSER_MESH_WORKER;
  const hf = process.env.HF_HOME ?? (audioModels && join(audioModels, 'hf'));
  const setup = () => fake || (meshModels && hf) ? null : `In the Asset Browser config, set ${!meshModels ? 'meshModels to the WSL models directory (usually /home/<user>/.local/share/asset-gen)' : 'audioModels to the folder containing the hf cache'}. Restart Asset Browser after saving.`;
  const recent = new Map();
  let tail = Promise.resolve();
  let current;
  let saving;
  let child;
  function stopWorker() {
    if (!child?.pid) return;
    if (windows) child.kill();
    else {
      // make.py waits on Blender or TRELLIS. Stop the whole group before the next queued GPU job.
      try { process.kill(-child.pid, 'SIGTERM'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }
  const hasJobs = () => [...recent.values()].some(job => !job.endedAt);

  function command(args) {
    if (fake) return [process.execPath, [fake, ...args]];
    const env = [`MESH_MODELS=${linuxPath(meshModels)}`, `HF_HOME=${linuxPath(hf ?? meshModels)}`];
    return windows ? ['wsl.exe', ['-e', 'env', ...env, 'python3', linuxPath(script), ...args]]
      : ['env', [...env, 'python3', script, ...args]];
  }

  // Runs make.py, showing its steps as the job's progress; resolves the JSON lines it printed.
  function make(job, args) {
    const [cmd, argv] = command(args.map(arg => linuxPath(String(arg))));
    child = spawn(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'], detached: !windows, windowsHide: true });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    const results = [];
    createInterface({ input: child.stdout }).on('line', line => {
      if (line.startsWith('step: ')) job.progress = line.slice(6);
      else if (line.startsWith('{')) {
        try { results.push(JSON.parse(line)); }
        catch { job.error = 'Invalid mesh worker response'; }
      }
    });
    return new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', code => {
        child = undefined;
        if (job.state === 'stopping') reject(new Error('Stopped'));
        else if (job.error) reject(new Error(job.error));
        else if (code) reject(new Error(stderr.trim().split('\n').slice(-20).join('\n') || `make.py exited with ${code}`));
        else resolve(results);
      });
    });
  }

  function published(pack, glb, metadata) {
    const path = basename(glb);
    const asset = assetAt(db, pack, path, previews);
    if (!asset) throw new Error(`Check the previous collection publication: ${path} is not indexed`);
    return [{ pack, path, file: glb, fbx: glb.replace(/\.glb$/, '.fbx'), kind: asset.kind, master: metadata.master, warnings: metadata.delivery?.warnings }];
  }

  async function run(job, bytes) {
    current = job;
    if (job.state !== 'stopping') job.state = 'running';
    let work;
    try {
      work = mkdtempSync(join(tmpdir(), 'asset-browser-mesh-'));
      // One GPU job at a time: the sound model leaves the card before a mesh job starts.
      if (job.state === 'stopping') throw new Error('Stopped');
      async function riggedPreview(fbx, clip) {
        const copy = join(work, 'preview.fbx');
        copyFileSync(fbx, copy);
        await make(job, ['preview', copy]);
        const preview = join(work, 'preview.glb');
        await matchMannequin(preview, clip);
        return preview;
      }
      if (job.action === 'preview') {
        const clip = mannequinClip(db, previews);
        if (!meshModels || !clip) throw new Error('Set up Blender and index a UE5 Manny animation pack first');
        const source = previewSource(db, packs, job);
        const rigged = await riggedPreview(source.fbx, clip);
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
      await sounds?.unload();
      if (job.state === 'stopping') throw new Error('Stopped');
      if (!image) {
        const [{ images }] = await make(job, ['images', job.kind, join(work, 'images'), job.prompt, '--takes', job.pack ? 1 : job.takes]);
        if (!job.pack) {
          // Images only: keep them where the caller can look at them and pick one.
          job.results = images.map(file => ({ image: nativePath(file), imageOrigin: job.imageOrigin,
            imageModel: job.imageModel, imageSeed: referenceFile(file).imageSeed }));
          return;
        }
        image = nativePath(images[0]);
        job.imageSeed = referenceFile(image).imageSeed;
      }
      const [built] = await make(job, ['build', job.kind, join(work, 'build'), image, ...(job.height ? ['--height', job.height] : []), ...(job.retain ? ['--retain'] : [])]);
      const files = Object.fromEntries(Object.entries(built).map(([key, value]) => [key, typeof value === 'string' ? nativePath(value) : value]));
      const clip = job.kind === 'character' && !fake && mannequinClip(db, previews);
      let rigged;
      if (clip) {
        try { rigged = await riggedPreview(files.fbx, clip); }
        catch (error) {
          if (job.state === 'stopping') throw error;
          built.delivery.warnings.push(`Static preview only: ${error.message}`);
        }
      }
      if (job.state === 'stopping') throw new Error('Stopped');
      const { directory, pack } = packs.target(job.pack);
      const rig = files.rig && JSON.parse(readFileSync(files.rig, 'utf8'));
      const metadata = { prompt: job.prompt, kind: job.kind, height: job.height ?? null, collectionItem: job.collectionItem,
        imageOrigin: job.imageOrigin, imageModel: job.imageModel, imageSeed: job.imageSeed, delivery: built.delivery,
        model: built.delivery?.model ?? 'microsoft/TRELLIS.2-4B', pick: built.pick, openEdges: built.open_edges,
        referenceDetail: built.reference_detail, candidates: built.candidates,
        ...(rig && { rig: { spanRatio: rig.span_ratio, limbOffsetCm: rig.limb_offset_cm } }), createdAt: new Date().toISOString() };
      saving = job;
      job.progress = 'Saving to pack';
      const discard = job.retain && saveMaster(packs.masterRoot, files, metadata);
      const glb = await publish(directory, { ...files, image }, metadata, file => indexFolderMesh(db, previews, pack, file, rigged))
        .catch(error => { if (discard) discard(); throw error; });
      job.results = published(pack, glb, metadata);
    } catch (error) {
      if (job.state !== 'stopping') job.error = error.message;
    } finally {
      // Image takes stay for the caller to pick from; everything else was copied out.
      if (job.results.some(result => result.image)) rmSync(join(work, 'build'), { recursive: true, force: true });
      else if (work) rmSync(work, { recursive: true, force: true });
      job.state = job.state === 'stopping' ? 'stopped' : job.error ? 'failed' : 'done';
      job.progress = { done: job.pack ? 'Saved to pack' : 'Pick an image and build it', stopped: 'Stopped', failed: 'Generation failed' }[job.state];
      job.endedAt = Date.now();
      saving = undefined;
      current = undefined;
    }
  }

  return {
    busy: hasJobs,
    list: () => ({ jobs: [...recent.values()].reverse(), setup: setup(), acceptsImageData: true, masters: true, collections: true }),
    enqueue(input) {
      const missing = setup();
      if (missing && !input.action) throw new Error(missing);
      if (sounds?.busy()) throw new Error('Wait for sound generation to finish before generating meshes');
      if ([...recent.values()].filter(job => !job.endedAt).length >= 32) throw new Error('The mesh queue is full');
      const spec = request(input);
      if (spec.pack) spec.pack = packs.target(spec.pack).pack;
      const { bytes, ...origin } = spec.action ? {} : reference(input);
      if (input.collectionItem !== undefined) {
        if (!bytes || !spec.retain || typeof input.collectionItem !== 'string' || !/^[a-f0-9-]{36}$/.test(input.collectionItem)) throw new Error('Invalid collection item');
        spec.collectionItem = input.collectionItem;
      }
      const job = { ...spec, ...origin, id: randomUUID(), state: 'queued', progress: 'Queued', results: [] };
      recent.set(job.id, job);
      if (recent.size > 50) recent.delete([...recent.values()].find(old => old.endedAt)?.id);
      tail = tail.then(() => run(job, bytes));
      return job;
    },
    wait: () => tail,
    // A reference image an images-only job drew, for the page to show.
    image: (id, take) => recent.get(id)?.results[take]?.image,
    stop(id) {
      const job = recent.get(id);
      if (!job || job.endedAt) throw new Error('That mesh job is no longer running');
      if (job === saving) throw new Error('Already saving to pack');
      job.state = 'stopping';
      job.progress = 'Stopping';
      // shortcut: on Windows this ends wsl.exe; the WSL side may finish its current stage first.
      if (job === current) stopWorker();
    },
    async shutdown() {
      for (const job of recent.values()) if (!job.endedAt && job !== saving) job.state = 'stopping';
      stopWorker();
      await tail;
    },
  };
}
