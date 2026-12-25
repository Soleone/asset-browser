import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readPicture } from './mesh-reference.js';

const sleep = ms => new Promise(done => setTimeout(done, ms));
const number = value => value === undefined ? undefined : Number(value);

// Follows a job until it ends, and gives the drafts of that moment.
async function followed(api, port, mine) {
  for (let last; ;) {
    const { jobs, ...rest } = await api(port, 'drafts');
    const job = jobs.find(mine);
    if (!job || job.endedAt) {
      if (job?.error) process.exitCode = 1;
      return { ...rest, error: job?.error };
    }
    if (job.progress !== last) console.error(last = job.progress);
    await sleep(1000);
  }
}

// supplydrop generate motion ...: makes takes of a motion, and saves the best one when given a pack.
export async function motionCommand(args, defaultPort, api) {
  const { values, positionals: [prompt, ...rest] } = parseArgs({ args, allowPositionals: true, options: {
    ...Object.fromEntries(['server', 'pack', 'duration', 'takes', 'project', 'persona'].map(name => [name, { type: 'string' }])), loop: { type: 'boolean' } } });
  if (!prompt || rest.length) throw new Error('Describe one motion in a single sentence. See --help.');
  const port = number(values.server) ?? defaultPort;
  const post = async body => (await api(port, 'motions', body)).motion;
  if (values.pack) {
    const { packs } = await api(port, 'custom-packs');
    values.pack = packs.find(({ title }) => title.toLowerCase() === values.pack.toLowerCase())?.pack;
    if (!values.pack) throw new Error('No custom pack has that name');
  }
  const { id } = await post({ action: 'new', prompt, duration: number(values.duration) ?? 4, takes: number(values.takes), loop: values.loop, project: values.project, persona: values.persona });
  const { motions, error } = await followed(api, port, job => job.motion === id);
  const made = motions.find(motion => motion.id === id);
  if (!values.pack || !made?.takes.length) return { ...made, error };
  // Takes with a warning, such as sliding feet, only go to the pack when there is nothing better.
  const [take] = made.takes.toSorted((a, b) => a.warnings.length - b.warnings.length);
  return post({ action: 'save', id, take: take.id, pack: values.pack });
}

// supplydrop draft ...: the same steps as the Generate page, on the running server.
export async function draftCommand(args, defaultPort, api) {
  const { values, positionals: [action = 'list', ...rest] } = parseArgs({ args, allowPositionals: true, options: {
    ...Object.fromEntries(['server', 'kind', 'pack', 'size', 'style', 'image', 'reference', 'images', 'takes', 'mesh-model', 'quality', 'triangles', 'step', 'prompt', 'glow', 'glow-colors', 'underside', 'build', 'heads', 'skin-of', 'match-colors', 'back', 'pivot', 'project', 'persona']
      .map(name => [name, { type: 'string' }])), auto: { type: 'boolean' }, unchecked: { type: 'boolean' } } });
  const port = number(values.server) ?? defaultPort;
  const settings = { kind: values.kind, size: values.size === 'auto' ? null : number(values.size), style: values.style, imageModel: values.images,
    takes: number(values.takes), meshModel: values['mesh-model'], quality: values.quality, triangles: number(values.triangles), underside: values.underside, pivot: values.pivot, build: values.build, heads: number(values.heads),
    match: values['match-colors'] === undefined ? undefined : values['match-colors'] === 'on',
    back: values.back === undefined ? undefined : values.back === 'on',
    // 0 turns it off. Colors alone can't be changed, since the server takes the glow as one setting.
    glow: values.glow === undefined ? undefined : values.glow === '0' ? null : { strength: number(values.glow), colors: values['glow-colors']?.split(',') } };
  if (values['glow-colors'] && !settings.glow) throw new Error('--glow-colors needs --glow with its strength');
  for (const name of ['match-colors', 'back']) if (!['on', 'off', undefined].includes(values[name])) throw new Error(`Use --${name} on or off`);
  const post = async body => (await api(port, 'drafts', body)).draft;

  // Follows the steps until the asset waits for a pick, is finished or failed.
  const follow = async ({ id }) => (await followed(api, port, job => job.draft === id)).drafts.find(draft => draft.id === id);

  const [id, step, take] = rest;
  if (action === 'list' && !rest.length) {
    return (await api(port, 'drafts')).drafts.map(({ id, kind, prompt, pick, saved, error }) => ({ id, kind, prompt, pick, saved: saved.length, error }));
  }
  if (action === 'models' && !rest.length) return (await api(port, 'drafts')).models;
  if (action === 'new' && rest.length === 1) {
    if (values['skin-of']) {
      const [, pack, path] = values['skin-of'].match(/^(.+)\/([^/]+\.glb)$/) ?? [];
      if (!path) throw new Error('--skin-of needs a saved mesh, like "Dungeon Props/iron-key_1.glb"');
      return follow(await post({ action, prompt: rest[0], auto: values.auto, pack: values.pack, takes: settings.takes, skinOf: { pack, path } }));
    }
    const encoded = file => file && readPicture(resolve(file));
    const pictures = { imageData: encoded(values.image), referenceData: encoded(values.reference) };
    return follow(await post({ action, prompt: rest[0], auto: values.auto, pack: values.pack, check: !values.unchecked, project: values.project, persona: values.persona, ...settings, ...pictures }));
  }
  if (action === 'show' && rest.length === 1) {
    const found = (await api(port, 'drafts')).drafts.find(draft => draft.id === id);
    if (!found) throw new Error('That asset no longer exists');
    return found;
  }
  if (action === 'part' && rest.length === 2) {
    return follow(await post({ action: 'new', partOf: id, prompt: rest[1], auto: values.auto, pack: values.pack, check: !values.unchecked, ...settings }));
  }
  if (['change', 'fix'].includes(action) && rest.length === 2) return follow(await post({ action, id, change: rest[1], auto: action === 'fix' || values.auto, pack: values.pack }));
  if (action === 'head' && rest.length === 2) return follow(await post({ action, id, head: Number(rest[1]) - 1 }));
  if (action === 'cutout' && rest.length === 2) return post({ action, id, imageData: readPicture(resolve(rest[1])) });
  if (action === 'pick' && rest.length === 3) return post({ action, id, step, take });
  if (action === 'set' && rest.length === 1) return post({ action, id, prompt: values.prompt, ...settings });
  if (action === 'run' && rest.length === 1) return follow(await post({ action, id, step: values.step, auto: values.auto, pack: values.pack }));
  if (action === 'save' && rest.length === 1) return follow(await post({ action, id, pack: values.pack }));
  if (action === 'delete' && rest.length === 1) return post({ action, id });
  throw new Error('Invalid arguments for draft. See --help.');
}
