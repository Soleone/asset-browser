import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { assetAt } from './catalog.js';
import { indexFolderMesh } from './folders.js';
import { nativePath } from './windows.js';

const kinds = ['prop', 'character'];
const script = fileURLToPath(new URL('../mesh/make.py', import.meta.url));
const windows = process.platform === 'win32';
// The mesh models only run in WSL, so on Windows every path the pipeline sees is its /mnt form.
const linuxPath = path => windows ? path.replace(/^([a-z]):[\\/]/i, (_, drive) => `/mnt/${drive.toLowerCase()}/`).replaceAll('\\', '/') : path;

function request({ kind, prompt, pack, image, height, takes = 4 }) {
  if (!kinds.includes(kind)) throw new Error(`Choose a kind: ${kinds.join(' or ')}`);
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) throw new Error('Enter a prompt of 1 to 2000 characters');
  if (pack !== undefined && (typeof pack !== 'string' || !pack)) throw new Error('Choose a custom pack');
  if (image !== undefined && (typeof image !== 'string' || !existsSync(nativePath(image)))) throw new Error(`No image at ${image}`);
  if (image !== undefined && pack === undefined) throw new Error('Building a mesh from an image needs a custom pack');
  if (height !== undefined && (!Number.isFinite(height) || height <= 0 || height > 100)) throw new Error('Height must be from 0 to 100 meters');
  if (kind === 'prop' && pack !== undefined && height === undefined) throw new Error('Props need a height in meters');
  if (!Number.isInteger(takes) || takes < 1 || takes > 8) throw new Error('Choose 1 to 8 image takes');
  return { kind, prompt: prompt.trim(), pack, image: image && nativePath(image), height, takes };
}

// Publish the GLB last so a scanner never sees it without its metadata and preview.
function publish(directory, built, metadata) {
  const slug = metadata.prompt.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 5).join('-').slice(0, 60) || metadata.kind;
  for (let copy = 1; ; copy++) {
    const base = join(directory, `${slug}_${copy}`);
    try { writeFileSync(`${base}.glb.json`, JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx' }); }
    catch (error) { if (error.code === 'EEXIST') continue; throw error; }
    copyFileSync(built.fbx, `${base}.fbx`);
    copyFileSync(built.preview, `${base}-preview.png`);
    copyFileSync(built.image, `${base}-reference.png`);
    copyFileSync(built.glb, `${base}.glb`);
    return `${base}.glb`;
  }
}

// Prop and character generation: reference images from a prompt, then a mesh from a picked image, cleaned up, rigged
// for characters and saved into a custom pack. Each job runs mesh/make.py once; it loads its models itself, so nothing
// stays on the GPU between jobs. settings.meshModels is the folder mesh/setup.sh filled.
export function meshJobs(db, previews, packs, { meshModels, audioModels }, sounds) {
  const fake = process.env.ASSET_BROWSER_MESH_WORKER;
  const hf = process.env.HF_HOME ?? (audioModels && join(audioModels, 'hf'));
  const setup = () => fake || (meshModels && hf) ? null : 'Set up mesh generation in WSL and set meshModels (see mesh/README.md).';
  const recent = new Map();
  let tail = Promise.resolve();
  let current;
  let child;
  const hasJobs = () => [...recent.values()].some(job => !job.endedAt);

  function command(args) {
    if (fake) return [process.execPath, [fake, ...args]];
    const env = [`MESH_MODELS=${linuxPath(meshModels)}`, `HF_HOME=${linuxPath(hf)}`];
    return windows ? ['wsl.exe', ['-e', 'env', ...env, 'python3', linuxPath(script), ...args]]
      : ['env', [...env, 'python3', script, ...args]];
  }

  // Runs make.py, showing its steps as the job's progress; resolves the JSON lines it printed.
  function make(job, args) {
    const [cmd, argv] = command(args.map(arg => linuxPath(String(arg))));
    child = spawn(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    const results = [];
    createInterface({ input: child.stdout }).on('line', line => {
      if (line.startsWith('step: ')) job.progress = line.slice(6);
      else if (line.startsWith('{')) results.push(JSON.parse(line));
    });
    return new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', code => {
        child = undefined;
        if (job.state === 'stopping') reject(new Error('Stopped'));
        else if (code) reject(new Error(stderr.trim().split('\n').slice(-3).join('\n') || `make.py exited with ${code}`));
        else resolve(results);
      });
    });
  }

  async function run(job) {
    current = job;
    if (job.state !== 'stopping') job.state = 'running';
    const work = mkdtempSync(join(tmpdir(), 'asset-browser-mesh-'));
    try {
      // One GPU job at a time: the sound model leaves the card before a mesh job starts.
      if (job.state === 'stopping') throw new Error('Stopped');
      await sounds?.unload();
      let image = job.image;
      if (!image) {
        const [{ images }] = await make(job, ['images', job.kind, join(work, 'images'), job.prompt, '--takes', job.pack ? 1 : job.takes]);
        if (!job.pack) {
          // Images only: keep them where the caller can look at them and pick one.
          job.results = images.map(file => ({ image: nativePath(file) }));
          return;
        }
        image = nativePath(images[0]);
      }
      const [built] = await make(job, ['build', job.kind, join(work, 'build'), image, ...(job.height ? ['--height', job.height] : [])]);
      const files = Object.fromEntries(Object.entries(built).map(([key, value]) => [key, typeof value === 'string' ? nativePath(value) : value]));
      const { directory, pack } = packs.target(job.pack);
      const rig = files.rig && JSON.parse(readFileSync(files.rig, 'utf8'));
      const metadata = { prompt: job.prompt, kind: job.kind, height: job.height ?? null, imageModel: 'black-forest-labs/FLUX.2-klein-4B',
        model: 'microsoft/TRELLIS.2-4B', pick: built.pick, openEdges: built.open_edges,
        referenceDetail: built.reference_detail, candidates: built.candidates,
        ...(rig && { rig: { spanRatio: rig.span_ratio, limbOffsetCm: rig.limb_offset_cm } }), createdAt: new Date().toISOString() };
      const glb = publish(directory, { ...files, image }, metadata);
      await indexFolderMesh(db, previews, pack, glb);
      const path = basename(glb);
      const asset = assetAt(db, pack, path, previews);
      job.results = [{ pack, path, file: glb, fbx: glb.replace(/\.glb$/, '.fbx'), kind: asset.kind }];
    } catch (error) {
      if (job.state !== 'stopping') job.error = error.message;
    } finally {
      // Image takes stay for the caller to pick from; everything else was copied out.
      if (job.results.some(result => result.image)) rmSync(join(work, 'build'), { recursive: true, force: true });
      else rmSync(work, { recursive: true, force: true });
      job.state = job.state === 'stopping' ? 'stopped' : job.error ? 'failed' : 'done';
      job.progress = { done: job.pack ? 'Saved to pack' : 'Pick an image and build it', stopped: 'Stopped', failed: 'Generation failed' }[job.state];
      job.endedAt = Date.now();
      current = undefined;
    }
  }

  return {
    busy: hasJobs,
    list: () => ({ jobs: [...recent.values()].reverse(), setup: setup() }),
    enqueue(input) {
      const missing = setup();
      if (missing) throw new Error(missing);
      if (sounds?.busy()) throw new Error('Wait for sound generation to finish before generating meshes');
      if ([...recent.values()].filter(job => !job.endedAt).length >= 32) throw new Error('The mesh queue is full');
      const spec = request(input);
      if (spec.pack) spec.pack = packs.target(spec.pack).pack;
      const job = { ...spec, id: randomUUID(), state: 'queued', progress: 'Queued', results: [] };
      recent.set(job.id, job);
      if (recent.size > 50) recent.delete([...recent.values()].find(old => old.endedAt)?.id);
      tail = tail.then(() => run(job));
      return job;
    },
    wait: () => tail,
    // A reference image an images-only job drew, for the page to show.
    image: (id, take) => recent.get(id)?.results[take]?.image,
    stop(id) {
      const job = recent.get(id);
      if (!job || job.endedAt) throw new Error('That mesh job is no longer running');
      job.state = 'stopping';
      job.progress = 'Stopping';
      // shortcut: on Windows this ends wsl.exe; the WSL side may finish its current stage first.
      if (job === current) child?.kill();
    },
    async shutdown() {
      for (const job of recent.values()) if (!job.endedAt) job.state = 'stopping';
      child?.kill();
      await tail;
    },
  };
}
