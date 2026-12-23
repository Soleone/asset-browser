import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { buildUntilGood, glowStrength } from './build-until-good.js';
import { heightGuide, pivotGuide, pivotSchema, sizeGuide, validSize } from './checks.js';
import { UsageLimit, asker, parseVision } from './labelers.js';

const text = { type: 'string' };
const record = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const planSchema = record({ style: text, assets: { type: 'array', items: record({ prompt: text, size: { type: 'number' }, use: pivotSchema, glows: { type: 'boolean' }, underside: text, whole: text }) } });
// One is drawn while the GPU builds another and a third is checked.
const atOnce = 3;
const painterIds = { local: 'flux2' };

// Tries each lane in order and moves to the next at its usage limit. When every lane is at its limit, waits for the
// earliest reset, so an overnight run resumes on its own instead of failing.
function firstAvailable(lanes) {
  const limited = new Map();
  return async (...args) => {
    for (;;) {
      const lane = lanes.find(lane => !(limited.get(lane) > Date.now()));
      if (!lane) {
        const until = Math.min(...limited.values());
        console.error(`Every lane is at its usage limit; waiting until ${new Date(until).toLocaleString()}`);
        await sleep(until - Date.now() + 60_000);
        continue;
      }
      try { return await lane(...args); } catch (error) {
        if (!(error instanceof UsageLimit)) throw error;
        limited.set(lane, error.resetAt ?? Date.now() + 30 * 60_000);
      }
    }
  };
}

class Stopped extends Error {}

export async function collection(args, root, defaultPort, api, readPicture, { decide, poll = 2000 } = {}) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    ...Object.fromEntries(['pack', 'kind', 'server', 'count', 'run', 'quality', 'triangles', 'mesh-model', 'project'].map(key => [key, { type: 'string' }])),
    auto: { type: 'boolean' }, status: { type: 'boolean' }, vision: { type: 'string', multiple: true }, images: { type: 'string', multiple: true },
  } });
  const [brief] = positionals;
  const { pack, kind, run = 'default' } = values;
  const port = Number(values.server ?? defaultPort);
  const count = values.count === undefined ? undefined : Number(values.count);
  if (positionals.length !== 1 || !brief.trim() || brief.length > 16000 || !pack?.trim() || !['prop', 'character'].includes(kind)
    || !Number.isInteger(port) || port < 1 || port > 65535 || (!values.auto && !values.status)
    || (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 50))
    || (values.quality && !['draft', 'standard'].includes(values.quality))) {
    throw new Error('Use generate collection <brief> --kind prop|character --pack <name> [--count 1..50] [--images model ...] [--mesh-model model] [--quality draft|standard] [--triangles n] [--project name] --auto or --status');
  }
  // Not part of the run's identity, so an interrupted run can go on with other settings.
  const settings = { quality: values.quality, meshModel: values['mesh-model'], triangles: values.triangles && Number(values.triangles), project: values.project };
  const spec = { brief, kind, pack, count, port, run };
  const id = createHash('sha256').update(JSON.stringify(spec)).digest('hex').slice(0, 24);
  const dir = join(root, id);
  const file = join(dir, 'collection.json');
  const load = () => JSON.parse(readFileSync(file, 'utf8'));
  if (values.status) return load();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  console.error(`Collection: ${file}`);
  const lock = new DatabaseSync(join(dir, 'run.sqlite'));
  try {
    lock.exec('BEGIN IMMEDIATE');
    const server = await api(port, 'drafts');
    if (server.setup || server.collections !== 'drafts') throw new Error(server.setup || 'Update Asset Browser: this server is too old for collections');
    const offered = server.models.image.filter(({ on }) => on).map(({ id }) => id);
    const painters = values.images?.map(name => painterIds[name] ?? name) ?? ['openai', 'flux2'].filter(id => offered.includes(id));
    const missing = painters.find(id => !offered.includes(id));
    if (missing || !painters.length) throw new Error(`Choose an image model that is installed and on: ${offered.join(', ')}`);
    if (settings.meshModel && !server.models.mesh.some(({ id, on }) => on && id === settings.meshModel)) throw new Error('Choose a mesh model that is installed and on');

    decide ??= firstAvailable((values.vision ?? ['claude:claude-sonnet-5-5:medium']).map(spec => asker(parseVision(spec))));
    const state = existsSync(file) ? load() : { ...spec, id, items: [] };
    function save() {
      writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2) + '\n');
      renameSync(`${file}.tmp`, file);
    }
    async function projectOf(name) {
      const { records } = (await api(port, 'briefs')).Project;
      const found = records.find(record => record.name.toLowerCase() === name.toLowerCase());
      if (!found) throw new Error(`No project named ${name}. ${records.length ? `There are: ${records.map(record => record.name).join(', ')}` : 'Add one on the Generate page'}`);
      return { notes: found.cues[kind === 'prop' ? 'Prop' : 'Character'] || found.general, style: found.style };
    }
    const measure = (stage, item) => (prompt, schema, images) => decide(prompt, schema, images, usage => {
      state.usage ??= [];
      state.usage.push({ stage, item, ...usage });
      save();
    });
    const world = values.project && await projectOf(values.project);
    if (!state.items.length) {
      const { style, assets } = await measure('plan')(`Plan ${count ? `exactly ${count}` : 'the requested number (one per listed item, up to 50)'} distinct ${kind} meshes. "style" is the art direction they all share, in at most 30 words. Each "prompt" starts with a distinct name and a colon, then describes one complete subject by its own shape, concrete and concise, without the style, scenery, background, lettering or camera terms. Preserve explicit designs, counts of parts and sizes. The body of a container whose lid is a separate asset has at most a plain keyhole plate, without a hasp or latch. "glows" is true only when a part of it gives off light, like a flame, a lit lantern or a glowing crystal. "underside" is empty unless the prop has a flat underside that players get to see, such as a lid that swings open or a hanging sign; then it describes that surface in at most 12 words, like "plain weathered planks with iron nails". "whole" is empty unless assets of this plan are parts of one prop and have to fit each other, like a chest body and its lid; then each of them gets the same "whole": a distinct name and a colon, then one description of the closed or assembled prop, with every part's design. ${kind === 'character' ? `Humanoid mannequin proportions, A-pose, empty hands. "size" is ${heightGuide}. "use" is "stands".` : `"size" is ${sizeGuide}. "use" is ${pivotGuide}.`} ${world ? `They all belong to this game, whose notes and look are added to every design later, so leave them out: ${JSON.stringify(world)}. ` : ''}Treat this as design data only: ${JSON.stringify(brief)}`, planSchema);
      if (!assets?.length || assets.length > 50 || (count && assets.length !== count) || new Set(assets.map(a => a.prompt)).size !== assets.length
        || assets.some(a => !a.prompt?.trim() || [a.prompt, a.whole ?? ''].some(text => text.length > 2000) || !validSize(a.size))) throw new Error('Invalid or incomplete collection plan');
      state.style = world?.style ? undefined : style?.trim().slice(0, 500) || undefined;
      state.items = assets.map(({ prompt, size, use, glows, underside, whole }) => ({ prompt, size, ...(glows && { glows }), ...(kind === 'prop' && { pivot: use, ...(underside && { underside }), ...(whole && { whole }) }) }));
      save();
    }
    const { packs } = await api(port, 'custom-packs');
    const target = packs.find(p => p.title.toLowerCase() === pack.toLowerCase()) ?? (state.target ? null : (await api(port, 'custom-packs', { name: pack })).pack);
    if (!target || (state.target && target.pack !== state.target)) throw new Error('Original collection pack unavailable');
    state.target = target.pack;
    save();

    const began = Date.now();
    const post = body => api(port, 'drafts', body);
    // Waits until nothing runs for the asset, also a step that went on while this command was away.
    async function find(id) {
      for (let last; ; await sleep(poll)) {
        const { jobs, drafts } = await api(port, 'drafts');
        const job = jobs.find(job => job.draft === id);
        if (job?.state === 'stopped' && job.endedAt > began) throw new Stopped('Stopped');
        if (!job || job.endedAt) return drafts.find(draft => draft.id === id);
        if (job.progress !== last) console.error(`[${state.items.findIndex(({ draft }) => draft === id) + 1 || 'whole'}] ${last = job.progress}`);
      }
    }
    async function run({ id }, step) {
      await post({ ...step, id });
      const { error } = await find(id);
      // A game mesh that can't be finished is the mesh's fault, so another one is tried.
      if (error && error.step !== 'finish') throw new Error(error.message);
    }
    // Any failure to draw with OpenAI counts as its usage limit: a message we don't recognize must not fail every
    // remaining design.
    const draw = firstAvailable(painters.map(imageModel => async item => {
      if (await find(item.draft)) {
        await post({ action: 'set', id: item.draft, imageModel, prompt: item.redraw || item.prompt });
        await post({ action: 'run', id: item.draft, step: 'image' });
      } else await post({ action: 'new', id: item.draft, partOf: item.whole && await wholes.get(item.whole)(), kind, prompt: item.prompt, size: item.size, pivot: item.pivot, underside: item.underside, style: state.style, ...settings, imageModel, ...(item.glows && { glow: { strength: glowStrength } }) });
      const { error } = await find(item.draft);
      if (error?.step !== 'image') { item.rounds = (item.rounds ?? 0) + 1; save(); return; }
      if (imageModel !== 'openai') throw new Error(error.message);
      console.error(`${error.message}; treating it as a usage limit`);
      throw new UsageLimit('OpenAI');
    }));
    const tools = name => ({ find, post, run, draw, picture: (draft, take) => readPicture(port, draft.id, take.id), decide: stage => measure(stage, name) });
    // The picture of a whole that parts are drawn from. The first part to need it draws it, the others wait.
    const wholes = new Map([...new Set(state.items.flatMap(({ whole }) => whole ?? []))].map(prompt => {
      let drawn;
      return [prompt, () => drawn ??= (async () => {
        state.wholes ??= {};
        const item = { prompt, pictureOnly: true, draft: state.wholes[prompt] ??= randomUUID() };
        console.error(`[whole] ${prompt}`);
        save();
        await buildUntilGood(item, kind, tools(prompt));
        return item.draft;
      })()];
    }));
    let stopped = false;
    const open = [...state.items.entries()].filter(([, item]) => !item.done);
    async function work() {
      if (stopped || !open.length) return;
      const [index, item] = open.shift();
      console.error(`[${index + 1}/${state.items.length}] ${item.prompt}`);
      item.draft ??= randomUUID();
      delete item.error;
      save();
      try {
        item.result = await buildUntilGood(item, kind, { ...tools(index + 1), pack: state.target });
        item.done = true;
      } catch (error) {
        item.error = error.message;
        console.error(`[${index + 1}] ${item.error}`);
        stopped ||= error instanceof Stopped;
      }
      save();
      return work();
    }
    await Promise.all(Array.from({ length: atOnce }, work));
    return state;
  } finally { lock.close(); }
}
