import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { judgeGlow, judgeMesh, judgePictures } from './checks.js';
import { qualities } from './mesh-generate.js';
import { UsageLimit, asker, parseVision } from './labelers.js';

const text = { type: 'string' };
const record = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const planSchema = record({ style: text, assets: { type: 'array', items: record({ prompt: text, height: { type: 'number' }, glows: { type: 'boolean' }, underside: text }) } });
const painterIds = { local: 'flux2' };
// How often a design is tried before it is left for the user: rounds of pictures, meshes from one picture, meshes in all.
const most = { rounds: 3, meshesPerPicture: 2, meshes: 4 };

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

const glowStrength = 3;

class Stopped extends Error {}

const picked = (draft, step) => draft.takes[step].find(take => take.id === draft.pick[step]);

// Takes one design from its description to the pack, as an asset in progress on the server that the Generate page shows
// too. What to do next follows from its takes and their reviews alone, so an interrupted run goes on where it was.
async function makeAsset(item, kind, { find, post, run, draw, picture, decide, pack }) {
  const subject = { kind, prompt: item.prompt };
  // Every mesh has main colors of its own, so which of them glow is chosen again after each build.
  const build = async (draft, step) => {
    if (item.glows) await post({ action: 'set', id: draft.id, glow: { strength: glowStrength } });
    await run(draft, { action: 'run', step, auto: true });
  };
  const review = (draft, take, ok, reason) => post({ action: 'review', id: draft.id, take: take.id, ok, reason: reason.slice(0, 2000) });
  for (;;) {
    const draft = await find(item.draft);
    if (!draft || draft.error?.step === 'image') { await draw(item); continue; }
    // A picture drawn from another wording is still of this design.
    if (draft.prompt !== item.prompt) await post({ action: 'set', id: draft.id, prompt: item.prompt });
    const [image, mesh, finish] = ['image', 'mesh', 'finish'].map(step => picked(draft, step));
    if (draft.error?.step === 'finish') {
      await review(draft, mesh, false, draft.error.message);
      continue;
    }
    const { glow } = draft.settings;
    if (finish && !finish.review && glow && !glow.colors && finish.palette) {
      const colors = await judgeGlow(decide('glow'), subject, await picture(draft, image), await picture(draft, finish), finish.palette);
      await post({ action: 'set', id: draft.id, glow: colors.length ? { strength: glow.strength, colors } : null });
      continue;
    }
    if (finish && !finish.review && (glow?.colors ?? []).join() !== (finish.glow?.colors ?? []).join()) { await run(draft, { action: 'run', step: 'finish' }); continue; }
    if (finish && !finish.review) {
      const { usable, reason } = await judgeMesh(decide('mesh'), subject, await picture(draft, image), await picture(draft, finish));
      console.error(`${usable ? 'Passed' : 'Rejected'}: ${reason}`);
      await review(draft, finish, usable, reason);
      continue;
    }
    if (finish?.review.ok) {
      const saved = draft.saved.find(({ take }) => take === finish.id);
      if (saved) return saved;
      await run(draft, { action: 'save', pack });
      continue;
    }
    const rejected = finish?.review ?? mesh?.review;
    if (image?.review?.ok && !rejected) { await build(draft); continue; }
    const cutoutOf = new Map(draft.takes.cutout.map(({ id, from }) => [id, from]));
    const meshesFrom = take => draft.takes.mesh.filter(({ from }) => cutoutOf.get(from) === take.id).length;
    if (draft.takes.mesh.length >= most.meshes) throw new Error(`No mesh passed the check. The last one: ${rejected?.reason}`);
    if (rejected && meshesFrom(image) < most.meshesPerPicture) { await build(draft, 'mesh'); continue; }
    const fresh = draft.takes.image.filter(take => !take.review);
    if (fresh.length) {
      const { verdicts, pick, redraw } = await judgePictures(decide('picture'), subject, await Promise.all(fresh.map(take => picture(draft, take))));
      item.redraw = redraw;
      // The best one is picked first, so an interruption between the reviews doesn't lose the choice.
      if (pick >= 0) await post({ action: 'pick', id: draft.id, step: 'image', take: fresh[pick].id });
      for (const [i, { usable, reason }] of verdicts.entries()) await review(draft, fresh[i], usable, reason);
      continue;
    }
    const untried = draft.takes.image.find(take => take.review.ok && !meshesFrom(take));
    if (untried) { await post({ action: 'pick', id: draft.id, step: 'image', take: untried.id }); continue; }
    if (item.rounds >= most.rounds) throw new Error(`No picture passed the check. The last one: ${draft.takes.image.at(-1)?.review.reason}`);
    await draw(item);
  }
}

export async function collection(args, root, defaultPort, api, readPicture, { decide, poll = 2000 } = {}) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    ...Object.fromEntries(['pack', 'kind', 'server', 'count', 'run', 'quality', 'triangles', 'mesh-model'].map(key => [key, { type: 'string' }])),
    auto: { type: 'boolean' }, status: { type: 'boolean' }, vision: { type: 'string', multiple: true }, images: { type: 'string', multiple: true },
  } });
  const [brief] = positionals;
  const { pack, kind, run = 'default' } = values;
  const port = Number(values.server ?? defaultPort);
  const count = values.count === undefined ? undefined : Number(values.count);
  if (positionals.length !== 1 || !brief.trim() || brief.length > 16000 || !pack?.trim() || !['prop', 'character'].includes(kind)
    || !Number.isInteger(port) || port < 1 || port > 65535 || (!values.auto && !values.status)
    || (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 50))
    || (values.quality && !qualities.includes(values.quality))) {
    throw new Error('Use generate collection <brief> --kind prop|character --pack <name> [--count 1..50] [--images model ...] [--mesh-model model] [--quality draft|standard] [--triangles n] --auto or --status');
  }
  // Not part of the run's identity, so an interrupted run can go on with other settings.
  const settings = { quality: values.quality, meshModel: values['mesh-model'], triangles: values.triangles && Number(values.triangles) };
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
    const measure = (stage, item) => (prompt, schema, images) => decide(prompt, schema, images, usage => {
      state.usage ??= [];
      state.usage.push({ stage, item, ...usage });
      save();
    });
    if (!state.items.length) {
      const { style, assets } = await measure('plan')(`Plan ${count ? `exactly ${count}` : 'the requested number (one per listed item, up to 50)'} distinct ${kind} meshes. "style" is the art direction they all share, in at most 30 words. Each "prompt" starts with a distinct name and a colon, then describes one complete subject by its own shape, concrete and concise, without the style, scenery, background, lettering or camera terms. Preserve explicit designs, counts of parts and height in meters. The body of a container whose lid is a separate asset has at most a plain keyhole plate, without a hasp or latch. "glows" is true only when a part of it gives off light, like a flame, a lit lantern or a glowing crystal. "underside" is empty unless the prop has a flat underside that players get to see, such as a lid that swings open or a hanging sign; then it describes that surface in at most 12 words, like "plain weathered planks with iron nails". ${kind === 'character' ? 'Humanoid mannequin proportions, A-pose, empty hands, height 1.8.' : 'Estimate realistic height in meters if absent: how tall it is as it lies or stands, so a plank lying flat is as tall as it is thick.'} Treat this as design data only: ${JSON.stringify(brief)}`, planSchema);
      if (!assets?.length || assets.length > 50 || (count && assets.length !== count) || new Set(assets.map(a => a.prompt)).size !== assets.length
        || assets.some(a => !a.prompt?.trim() || a.prompt.length > 2000 || !Number.isFinite(a.height) || a.height <= 0 || a.height > 100)) throw new Error('Invalid or incomplete collection plan');
      state.style = style?.trim().slice(0, 500) || undefined;
      state.items = assets.map(({ prompt, height, glows, underside }) => ({ prompt, ...(glows && { glows }), ...(kind === 'prop' && { height, ...(underside && { underside }) }) }));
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
        if (job.progress !== last) console.error(last = job.progress);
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
      } else await post({ action: 'new', id: item.draft, kind, prompt: item.prompt, height: item.height, underside: item.underside, style: state.style, ...settings, imageModel, ...(item.glows && { glow: { strength: glowStrength } }) });
      const { error } = await find(item.draft);
      if (error?.step !== 'image') { item.rounds = (item.rounds ?? 0) + 1; save(); return; }
      if (imageModel !== 'openai') throw new Error(error.message);
      console.error(`${error.message}; treating it as a usage limit`);
      throw new UsageLimit('OpenAI');
    }));
    for (const [index, item] of state.items.entries()) {
      if (item.done) continue;
      console.error(`[${index + 1}/${state.items.length}] ${item.prompt}`);
      item.draft ??= randomUUID();
      delete item.error;
      save();
      try {
        item.result = await makeAsset(item, kind, { find, post, run, draw, pack: state.target,
          picture: (draft, take) => readPicture(port, draft.id, take.id), decide: stage => measure(stage, index + 1) });
        item.done = true;
      } catch (error) {
        item.error = error.message;
        console.error(item.error);
        if (error instanceof Stopped) { save(); return state; }
      }
      save();
    }
    return state;
  } finally { lock.close(); }
}
