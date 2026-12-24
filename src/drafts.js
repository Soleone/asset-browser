import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { imageModels, meshModels } from './generation-models.js';
import { validSize } from './checks.js';
import { meshSizeCm } from './mesh-size.js';
import { triangleLimits } from './mesh-master.js';
import { defaultStyle } from './openai-images.js';
import { approvedDirection } from './direction.js';

// An asset on its way to a pack is a folder: draft.json and every take of every step. Each take names the take it was
// made from, so picking an earlier one brings back what was already made from it, and only the rest runs again.
export const steps = ['image', 'cutout', 'mesh', 'finish'];
// These two need someone's eye. The others follow from them.
const stops = ['image', 'mesh'];
const seeds = [42, 1, 2, 3, 4, 5];
const uuid = /^[a-f0-9-]{36}$/;
// Until someone picks the colors, the brightest parts glow.
const glowStrength = [0.1, 100];
const humanAssemblies = ['freeform', 'metahuman-garment'];
// What a creature can be built like, and the body that goes with it: how it is drawn, rigged and animated.
// mesh/make.py knows the proportions.
export const creatureBuilds = { wolf: 'legs', lion: 'legs', bear: 'legs', horse: 'legs', deer: 'legs', bull: 'legs', boar: 'legs', badger: 'legs', rat: 'legs', lizard: 'lizard', snake: 'snake', spider: 'spider', scorpion: 'scorpion', ant: 'ant', beetle: 'beetle', wasp: 'wasp', dragonfly: 'dragonfly', bird: 'bird', bat: 'bat', wyvern: 'wyvern', griffin: 'griffin', pegasus: 'pegasus', dragon: 'dragon' };
// The bodies whose skeleton and first animations come from the Khronos Fox, so they carry its credit.
export const foxBodies = ['legs', 'griffin', 'pegasus', 'dragon'];
const medium = { prop: 'Prop', character: 'Character', creature: 'Creature' };

const oneOf = (name, value, allowed) => {
  if (!allowed.includes(value)) throw new Error(`Choose ${name}: ${allowed.join(' or ')}`);
  return value;
};

function checked(draft) {
  const { kind, prompt, size, settings } = draft;
  oneOf('a kind', kind, Object.keys(medium));
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) throw new Error('Enter a description of 1 to 2000 characters');
  if (typeof draft.style !== 'string' || !draft.style.trim() || draft.style.length > 500) throw new Error('Enter a style of 1 to 500 characters');
  if (size != null && !validSize(size)) throw new Error('Choose a longest side of up to 100 meters, or none to have it estimated');
  // A skin's picture must keep the outline, which only FLUX.2 klein is known to do.
  oneOf('an image model', settings.imageModel, draft.skinOf ? ['flux2'] : Object.keys(imageModels));
  const { most } = imageModels[settings.imageModel];
  if (!Number.isInteger(settings.takes) || settings.takes < 1 || settings.takes > most) throw new Error(`Choose 1 to ${most} pictures`);
  oneOf('a mesh model', settings.meshModel, Object.keys(meshModels));
  oneOf('a quality', settings.quality, ['draft', 'standard']);
  const [least, limit] = triangleLimits[kind];
  if (!Number.isInteger(settings.triangles) || settings.triangles < least || settings.triangles > limit) throw new Error(`Choose ${least} to ${limit} triangles`);
  const { glow, underside, assembly, build } = settings;
  if (kind === 'creature') oneOf('what the creature is built like', build, Object.keys(creatureBuilds));
  else if (build) throw new Error('Only creatures are built like an animal');
  if (assembly && (kind !== 'character' || !humanAssemblies.includes(assembly))) throw new Error(`Choose a character assembly: ${humanAssemblies.join(', ')}`);
  if (underside && (kind !== 'prop' || typeof underside !== 'string' || underside.length > 300)) throw new Error('Describe the underside of a prop in up to 300 characters');
  if (glow && (!Number.isFinite(glow.strength) || glow.strength < glowStrength[0] || glow.strength > glowStrength[1])) throw new Error(`Choose a glow strength from ${glowStrength.join(' to ')}`);
  if (glow?.colors && !(Array.isArray(glow.colors) && glow.colors.length && glow.colors.length <= 10 && glow.colors.every(color => /^#[a-f0-9]{6}$/.test(color)))) throw new Error('Choose 1 to 10 glowing colors, like #40e0d0');
  return draft;
}

const sameGlow = (asked, made) => !asked === !made && (!asked || (asked.strength === made.strength
  && (!asked.colors || [...asked.colors].sort().join() === [...made.colors].sort().join())));

function withChanges(draft, { prompt, style, size, imageModel, takes, meshModel, quality, triangles, glow, underside, assembly, build }) {
  const given = values => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  // Another painter starts at its own number of pictures.
  if (imageModel && imageModel !== draft.settings.imageModel) takes ??= imageModels[imageModel]?.takes;
  if (build && draft.takes.image.length && creatureBuilds[build] !== creatureBuilds[draft.settings.build]) {
    throw new Error(`Its picture was drawn with the body of a ${draft.settings.build}. Make a new creature that is built like a ${build}`);
  }
  return checked({ ...draft, ...given({ prompt, style, size }),
    settings: { ...draft.settings, ...given({ imageModel, takes, meshModel, quality, triangles, underside, assembly, build,
      glow: glow && { strength: glow.strength, colors: glow.colors } }) } });
}

export function draftStore(root) {
  const folder = id => {
    if (typeof id !== 'string' || !uuid.test(id) || !existsSync(join(root, id, 'draft.json'))) throw new Error('That asset no longer exists');
    return join(root, id);
  };
  const get = id => JSON.parse(readFileSync(join(folder(id), 'draft.json'), 'utf8'));
  function save(draft) {
    const file = join(root, draft.id, 'draft.json');
    writeFileSync(`${file}.new`, JSON.stringify({ ...draft, updatedAt: Date.now() }, null, 2));
    renameSync(`${file}.new`, file);
    return get(draft.id);
  }
  const list = () => (existsSync(root) ? readdirSync(root) : []).filter(id => existsSync(join(root, id, 'draft.json')))
    .map(get).sort((a, b) => b.createdAt - a.createdAt);
  // Assets mostly belong to the same game, so the next one starts with the style of the last.
  const lastStyle = () => list()[0]?.style ?? defaultStyle;
  const picked = (draft, step) => draft.takes[step].find(take => take.id === draft.pick[step]);

  // Props used to have a height, which made anything lying flat far too large. Their game mesh knows its longest side.
  for (const draft of list()) {
    if (draft.kind !== 'prop' || !draft.height) continue;
    const { height, ...rest } = draft;
    for (const take of rest.takes.finish) {
      take.sizeCm = meshSizeCm(join(root, draft.id, take.scene));
      take.size = Math.round(Math.max(...take.sizeCm) * 10) / 1000;
    }
    save({ ...rest, size: picked(rest, 'finish')?.size });
  }

  // Later steps follow a pick: what was already made from it comes back, the rest waits to run.
  function choose(draft, step, take) {
    if (!draft.takes[step]?.some(({ id }) => id === take)) throw new Error('That take no longer exists');
    draft.pick[step] = take;
    for (let i = steps.indexOf(step) + 1; i < steps.length; i++) {
      draft.pick[steps[i]] = draft.takes[steps[i]].findLast(({ from }) => from && from === draft.pick[steps[i - 1]])?.id ?? null;
    }
  }

  // What a check said about a take. A rejected one stays, so it can be fixed or used anyway.
  function review(id, take, { ok, reason }) {
    if (typeof ok !== 'boolean' || typeof reason !== 'string' || reason.length > 2000) throw new Error('A review needs a verdict and a reason of up to 2000 characters');
    const draft = get(id);
    const found = Object.values(draft.takes).flat().find(entry => entry.id === take);
    if (!found) throw new Error('That take no longer exists');
    found.review = { ok, reason };
    return save({ ...draft, error: undefined });
  }

  function add(id, step, takes) {
    const draft = get(id);
    draft.takes[step].push(...takes);
    choose(draft, step, takes[0].id);
    return save(draft);
  }

  // A skin has the same steps, but paints over the picture and the mesh of the asset it is for.
  const skinArgs = (draft, dir) => draft.skinOf ? ['--skin-of', join(dir, 'original')] : [];

  // Each step makes its takes in the draft's folder with the tools the mesh queue lends it.
  const make = {
    async image(draft, dir, { draw }) {
      const { imageModel, takes } = draft.settings;
      const effective = draft.direction?.effective ?? draft.prompt;
      const started = Date.now();
      const drawn = await draw({ ...draft, prompt: effective, original: draft.skinOf && join(dir, 'original'), model: imageModel, takes, seed: draft.takes.image.filter(take => take.model === imageModel).length });
      const seconds = (Date.now() - started) / 1000 / drawn.length;
      mkdirSync(join(dir, 'image'), { recursive: true });
      return drawn.map(({ bytes, seed }) => {
        const id = randomUUID();
        writeFileSync(join(dir, 'image', `${id}.png`), bytes);
        return { id, model: imageModel, prompt: effective, seed, seconds, picture: `image/${id}.png` };
      });
    },
    async cutout(draft, dir, { run }) {
      const image = picked(draft, 'image');
      const id = randomUUID();
      await run(['cutout', join(dir, image.picture), join(dir, 'cutout', `${id}.png`), ...skinArgs(draft, dir)]);
      return [{ id, from: image.id, picture: `cutout/${id}.png` }];
    },
    async mesh(draft, dir, { run }) {
      const cutout = picked(draft, 'cutout');
      const { meshModel, triangles } = draft.settings;
      const quality = draft.skinOf ? undefined : draft.settings.quality;
      const same = draft.takes.mesh.filter(take => take.from === cutout.id && take.model === meshModel && take.quality === quality);
      const seed = seeds[same.length] ?? same.length;
      const id = randomUUID();
      const started = Date.now();
      await run(['mesh', draft.kind, join(dir, cutout.picture), join(dir, 'mesh', id), '--seed', seed,
        ...(draft.skinOf ? skinArgs(draft, dir) : ['--model', meshModel, '--quality', quality, '--triangles', triangles])]);
      return [{ id, from: cutout.id, model: meshModel, quality, seed, seconds: (Date.now() - started) / 1000, scene: `mesh/${id}.glb` }];
    },
    async finish(draft, dir, { run, estimateSize }) {
      const mesh = picked(draft, 'mesh');
      const { triangles, glow, underside, assembly, build } = draft.settings;
      const mode = draft.kind === 'character' ? (assembly || 'freeform') : undefined;
      let size = draft.kind === 'character' ? undefined : draft.size;
      if (draft.kind !== 'character' && !size) {
        size = await estimateSize(draft, join(dir, picked(draft, 'image').picture));
        save({ ...get(draft.id), size });
      }
      const done = draft.takes.finish.find(take => take.from === mesh.id && take.triangles === triangles && take.size === size
        && take.build === build && sameGlow(glow, take.glow) && (take.underside || '') === (underside || '')
        && (draft.kind !== 'character' || (take.assembly || 'freeform') === mode));
      if (done) return [done];
      const id = randomUUID();
      const started = Date.now();
      const [built] = await run(['finish', draft.kind, join(dir, 'finish', id), join(dir, 'mesh', mesh.id),
        join(dir, picked(draft, 'image').picture), join(dir, picked(draft, 'cutout').picture),
        ...(size ? ['--size', size] : []), '--triangles', triangles, ...(underside ? [`--underside=${underside}`] : []),
        ...(mode && mode !== 'freeform' ? ['--assembly', mode] : []),
        ...(build ? ['--build', build] : []),
        ...(glow ? ['--glow', glow.strength, ...(glow.colors ? ['--glow-colors', ...glow.colors] : [])] : [])]);
      const inside = file => relative(dir, file).replaceAll('\\', '/');
      const files = Object.fromEntries(['glb', 'fbx', 'hands', 'preview', 'stats', 'rig', 'master'].flatMap(key => built[key] ? [[key, inside(built[key])]] : []));
      const textures = built.textures ? Object.fromEntries(Object.entries(built.textures).map(([k, v]) => [k, inside(v)])) : undefined;
      return [{ id, from: mesh.id, triangles, size, sizeCm: built.delivery.sizeCm, underside: underside || undefined, ...(mode && { assembly: mode }), build, clips: built.clips && Object.keys(built.clips), glow: built.delivery.glow ?? null, palette: built.palette, seconds: (Date.now() - started) / 1000, scene: files.glb, picture: files.preview,
        files, ...(textures && { textures }), warnings: built.delivery.warnings, built: { ...built, ...files, image: undefined } }];
    },
  };

  return {
    list, get, lastStyle, folder, review,
    savedAs: (pack, path) => list().find(draft => draft.saved.some(saved => saved.pack === pack && saved.path === path)),
    next: draft => steps.find(step => !draft.pick[step]),
    /** The steps a run would do, up to its next stop. */
    ahead(draft, step = this.next(draft), through) {
      const left = step ? steps.slice(steps.indexOf(step)) : [];
      return through ? left : left.slice(0, left.findIndex(name => stops.includes(name)) + 1 || undefined);
    },
    // A caller that may lose the answer names the asset itself, so it can find it again. A skin brings the working files
    // of its mesh, which stay even when that mesh is deleted.
    create({ id = randomUUID(), skinOf, direction, ...input }, reference, original) {
      const { kind } = input;
      if (!uuid.test(id) || existsSync(join(root, id))) throw new Error('Choose a new id');
      const approved = reference || skinOf ? undefined : approvedDirection(medium[kind], input.prompt, direction);
      const draft = withChanges({ id, kind, skinOf, ...(approved && { direction: approved }), createdAt: Date.now(), style: lastStyle(),
        settings: { imageModel: 'openai', takes: imageModels.openai.takes, meshModel: 'trellis2', quality: 'standard', triangles: triangleLimits[kind]?.[0] * (input.quality === 'draft' ? 1 : 2), ...(kind === 'creature' && { build: 'wolf' }) },
        takes: { image: [], cutout: [], mesh: [], finish: [] }, pick: { image: null, cutout: null, mesh: null, finish: null }, saved: [] }, input);
      const dir = join(root, draft.id);
      mkdirSync(join(dir, 'image'), { recursive: true });
      if (original) linkSync(original, join(dir, 'original'));
      if (reference) {
        const id = randomUUID();
        writeFileSync(join(dir, 'image', `${id}.png`), reference);
        draft.takes.image.push({ id, model: 'supplied', picture: `image/${id}.png` });
        draft.pick.image = id;
      }
      return save(draft);
    },
    update: (id, changes) => save(withChanges(get(id), changes)),
    pick(id, step, take) {
      const draft = get(id);
      choose(draft, step, take);
      return save({ ...draft, error: undefined });
    },
    note: (id, changes) => save({ ...get(id), ...changes }),
    // Runs one step again, or the next one that has nothing yet, and goes on to the next stop.
    async run(id, step, through, tools) {
      save({ ...get(id), error: undefined });
      for (step ??= this.next(get(id)); step; step = this.next(get(id))) {
        tools.onStep(step);
        const draft = get(id);
        const takes = await make[step](draft, folder(id), tools);
        if (draft.takes[step].some(take => take.id === takes[0].id)) this.pick(id, step, takes[0].id);
        else add(id, step, takes);
        if (!through && stops.includes(step)) return;
      }
    },
    file(id, take, type) {
      const found = Object.values(get(id).takes).flat().find(entry => entry.id === take)?.[oneOf('a file', type, ['picture', 'scene'])];
      return found && join(folder(id), found);
    },
    metahumanFile(id, take, view) {
      const found = get(id).takes.finish.find(entry => entry.id === take)?.metahuman?.views?.[view];
      return found && join(folder(id), found);
    },
    saveMetahuman(id, take, { preset, hair, hairColor, motion = false, seconds, views }) {
      const draft = get(id);
      const dir = folder(id);
      const found = draft.takes.finish.find(entry => entry.id === take);
      if (!found) throw new Error('That take no longer exists');
      const relViews = Object.fromEntries(Object.entries(views).map(([k, v]) => [k, relative(dir, v).replaceAll('\\', '/')]));
      found.metahuman = { preset, hair, hairColor, motion: Boolean(motion), seconds, updatedAt: Date.now(), views: relViews };
      return save({ ...draft, error: undefined });
    },
    picked,
    remove: id => rmSync(folder(id), { recursive: true, force: true }),
  };
}
