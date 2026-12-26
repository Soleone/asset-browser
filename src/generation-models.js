import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { modelHost } from './model-host.js';
import { nativePath } from './windows.js';

// What can draw a reference image and build a mesh. folder is where mesh/make.py looks for it under meshModels; takes is
// how many pictures one run draws unless asked otherwise. rough says a mesh model has a fast mode with less detail, back that it can be shown a second picture from behind. gigabytes is its size on disk with its Python environment, gated the page where Hugging Face wants a license accepted first.
// mesh/install.py installs those, the ones marked native only on Windows itself: elsewhere see mesh/README.md and motion/README.md. On Windows what every mesh needs comes with TRELLIS.2.
export const imageModels = {
  openai: { label: 'OpenAI', takes: 2, most: 4, note: 'Follows the description best. Sent to OpenAI, on your ChatGPT plan.' },
  flux3: { label: 'FLUX 3 Klein', folder: 'flux3', takes: 2, most: 4, gigabytes: 26, license: 'FLUX Kommunity License', url: 'https://huggingface.co/black-forest-labs/flux-3-image-klein', gated: 'https://huggingface.co/black-forest-labs/flux-3-image-klein',
    note: 'Clean and detailed. On this machine, with about 20 GB of free video memory.' },
  hidream: { label: 'HiDream-O1', folder: 'hidream', takes: 1, most: 2, gigabytes: 41, license: 'MIT', url: 'https://huggingface.co/HiDream-ai/HiDream-O1-Image',
    note: 'Dramatic, but follows instructions loosely, and takes minutes. On this machine, with about 20 GB of free video memory.' },
  flux2: { label: 'FLUX.2 klein', folder: 'image', takes: 4, most: 8, gigabytes: 20, license: 'Apache 2.0', url: 'https://huggingface.co/black-forest-labs/FLUX.2-klein-4B',
    note: 'Simple results in seconds. On this machine.' },
};
export const meshModels = {
  trellis2: { label: 'TRELLIS.2', folder: 'trellis2', gigabytes: 27, native: true, rough: true, back: true, license: 'MIT', url: 'https://huggingface.co/microsoft/TRELLIS.2-4B', note: 'The best all-rounder.' },
  pixal3d: { label: 'Pixal3D', folder: 'pixal3d', gigabytes: 27, license: 'MIT', url: 'https://huggingface.co/TencentARC/Pixal3D',
    note: 'Follows the image more closely. Better on flat and intricate shapes, worse on open frames.' },
};
const motionModels = {
  kimodo: { label: 'Kimodo', folder: 'kimodo', gigabytes: 22, native: true, license: 'NVIDIA Open Model License', url: 'https://huggingface.co/nvidia/Kimodo-SOMA-RP-v1.2', gated: 'https://huggingface.co/meta-llama/Meta-Llama-3-8B-Instruct', gatedName: 'Meta Llama 3', note: 'Makes people move, from a description.' },
};
// Elsewhere sounds have their own folder and Python, see audio/README.md.
const soundModels = {
  'stable-audio': { label: 'Stable Audio 3', folder: 'stable-audio', gigabytes: 17, native: true, license: 'Stability AI Community License', url: 'https://huggingface.co/stabilityai/stable-audio-3-medium', gated: 'https://huggingface.co/stabilityai/stable-audio-3-medium', note: 'Makes sound effects, from a description.' },
};

// Which models there are, which of them are offered, installing more, and where their files are. python(name, args) is
// how to run a script of mesh/.
export function modelLibrary(db, root, python) {
  db.exec('CREATE TABLE IF NOT EXISTS hidden_models (id TEXT PRIMARY KEY)');
  const host = modelHost(root);
  const groups = { image: imageModels, mesh: meshModels, motion: motionModels, ...(host.native && { sound: soundModels }) };
  let folders;
  let current;
  // What was asked for while another one was being installed.
  const waiting = [];
  const failures = {};

  function list() {
    folders ??= root ? host.installed() : [];
    const hidden = db.prepare('SELECT id FROM hidden_models').all().map(({ id }) => id);
    return Object.fromEntries(Object.entries(groups).map(([type, models]) => [type, Object.entries(models).map(([id, { folder, native, gigabytes, ...model }]) => {
      const installed = !folder || folders.includes(folder);
      return { id, ...model, gigabytes: native && !host.native ? undefined : gigabytes, installed, on: installed && !hidden.includes(id), progress: current?.id === id ? current.progress : waiting.includes(id) ? 'Waiting for the others' : undefined, error: failures[id] };
    })]));
  }
  function find(id) {
    for (const models of Object.values(list())) {
      const model = models.find(model => model.id === id);
      if (model) return { model, models };
    }
    throw new Error(`Choose a model: ${Object.values(groups).flatMap(Object.keys).join(', ')}`);
  }

  // One at a time, as current. id is the model being installed, or 'move'.
  function start(id, script, args) {
    if (!root) throw new Error('Choose a folder for the models in Settings first');
    if (current) throw new Error(current.id === 'move' ? 'Wait until the models have moved' : 'Wait until the models are installed');
    delete failures[id];
    const started = current = { id, progress: 'Starting', stderr: '' };
    started.closed = run(started, script, args).catch(error => { started.stderr = error.message; return 1; }).then(code => {
      if (code !== 0 && !started.cancelled) failures[id] = started.stderr.split(/[\r\n]+/).filter(line => line.trim()).slice(-4).join('\n') || 'It stopped before it was done';
      current = undefined;
      folders = undefined;
      if (waiting.length) install(waiting.shift());
    });
  }
  async function run(started, script, args) {
    await host.prepare();
    if (started.cancelled) return;
    const [cmd, argv, env] = python(script, args);
    const child = started.child = spawn(cmd, argv, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    child.stdin.on('error', () => {});
    child.stderr.on('data', chunk => { started.stderr = (started.stderr + chunk).slice(-4000); });
    createInterface({ input: child.stdout }).on('line', line => { if (line.startsWith('step: ')) started.progress = line.slice(6); });
    child.on('error', error => { started.stderr = error.message; });
    return new Promise(done => child.on('close', done));
  }

  const install = id => start(id, 'install.py', [id, String(find(id).model.gigabytes)]);

  const actions = {
    on(id) {
      if (!find(id).model.installed) throw new Error('Install it first');
      db.prepare('DELETE FROM hidden_models WHERE id = ?').run(id);
    },
    off(id) {
      if (!find(id).models.some(model => model.on && model.id !== id)) throw new Error('Leave at least one on');
      db.prepare('INSERT OR IGNORE INTO hidden_models VALUES (?)').run(id);
    },
    install(id) {
      const { model } = find(id);
      if (model.progress) return;
      if (model.installed) throw new Error('It is already installed');
      if (!model.gigabytes) throw new Error('mesh/README.md and motion/README.md say how to install this one');
      if (current && current.id !== 'move') waiting.push(id);
      else install(id);
    },
    /** Moves every downloaded model to a folder, where later ones go too. */
    move(folder) {
      if (typeof folder !== 'string' || !folder.trim()) throw new Error('Enter a folder');
      start('move', 'model_files.py', ['move', folder.trim()]);
    },
    /** Uninstalls a local model and its owned weights. */
    async uninstall(id) {
      if (!root) throw new Error('Choose a folder for the models in Settings first');
      if (current) throw new Error('Wait until the models finish installing or moving');
      const { model } = find(id);
      if (id === 'openai') throw new Error('OpenAI is online and has no local files');
      if (!model.installed) throw new Error('That model is not installed');
      await host.prepare();
      const [cmd, args, env] = python('model_files.py', ['uninstall', id]);
      try {
        await promisify(execFile)(cmd, args, { env, windowsHide: true });
      } catch (error) {
        const message = String(error.stderr || error.message).trim().split(/[\r\n]+/).at(-1);
        throw new Error(message || `Could not uninstall ${model.label}`);
      }
      db.prepare('DELETE FROM hidden_models WHERE id = ?').run(id);
      folders = undefined;
    },
    // What was downloaded or moved stays, so doing it again goes on from there.
    async cancel(id) {
      if (waiting.includes(id)) return void waiting.splice(waiting.indexOf(id), 1);
      if (current?.id !== id) throw new Error('That is not running');
      const { child, closed } = current;
      current.cancelled = true;
      current.progress = 'Stopping';
      child?.stdin.end();
      await closed;
    },
  };

  async function runModelFiles(args) {
    if (!root) throw new Error('Choose a folder for the models in Settings first');
    await host.prepare();
    const [cmd, argv, env] = python('model_files.py', args);
    try {
      return JSON.parse((await promisify(execFile)(cmd, argv, { env, windowsHide: true })).stdout);
    } catch (error) {
      const message = String(error.stderr || error.message).trim().split(/[\r\n]+/).at(-1);
      throw new Error(message || 'Model files command failed');
    }
  }

  return {
    list,
    move: () => ({ progress: current?.id === 'move' ? current.progress : undefined, error: failures.move }),
    /** Which folder downloads go to, what is free there, and the size of each model and whether it is somewhere else. */
    async files() {
      const files = await runModelFiles(['show']);
      return { ...files, folder: nativePath(files.folder) };
    },
    /** Links this install to an existing weights folder (such as Windows's Models folder) without copying. */
    async link(folder) {
      if (typeof folder !== 'string' || !folder.trim()) throw new Error('Enter a folder');
      if (current) throw new Error('Wait until the models finish installing or moving');
      const linked = await runModelFiles(['link', folder.trim()]);
      folders = undefined;
      return linked;
    },
    /** Checks model symlinks and Windows-drive HF cache compatibility. */
    doctor: () => runModelFiles(['doctor']),
    /** The one a new asset starts with. */
    first: type => list()[type].find(({ on }) => on)?.id,
    async change(action, id) {
      if (!Object.hasOwn(actions, action)) throw new Error(`Choose what to do: ${Object.keys(actions).join(', ')}`);
      await actions[action](id);
      return list();
    },
    busy: () => Boolean(current),
    shutdown() {
      waiting.length = 0;
      return current && actions.cancel(current.id);
    },
  };
}
