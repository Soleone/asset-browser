import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { imageModels, meshModels } from './generation-models.js';
import { pivots, validSize } from './checks.js';
import { meshSizeCm } from './mesh-size.js';
import { triangleLimits } from './mesh-master.js';
import { defaultStyle, isGarment } from './openai-images.js';
import { approvedDirection } from './direction.js';

// An asset on its way to a pack is a folder: draft.json and every take of every step. Each take names the take it was
// made from, so picking an earlier one brings back what was already made from it, and only the rest runs again.
export const steps = ['image', 'cutout', 'mesh', 'finish'];
// These two need someone's eye. The others follow from them.
const stops = ['image', 'mesh'];
const referenceName = 'reference.png';
// How many heads mesh_trellis.py builds from a close-up.
const headChoices = 8;
const seeds = [42, 1, 2, 3, 4, 5];
const uuid = /^[a-f0-9-]{36}$/;
// Until someone picks the colors, the brightest parts glow.
const glowStrength = [0.1, 100];
// Edges with a face on one side only are holes or ragged rims. More of them than this can be seen: most meshes have none,
// and a dense one has some in its creases.
const ragged = triangles => triangles >= 20000 ? 60 : 10;
const mostBuilds = 3;
const humanAssemblies = ['freeform', 'metahuman-garment'];
// What a creature can be built like, and the body that goes with it: how it is drawn, rigged and animated.
// mesh/make.py knows the proportions.
export const creatureBuilds = { wolf: 'hanging', lion: 'hanging', bear: 'heavy', horse: 'hanging', deer: 'legs', bull: 'heavy', boar: 'heavy', badger: 'heavy', rat: 'legs', lizard: 'lizard', snake: 'snake', spider: 'spider', scorpion: 'scorpion', crab: 'crab', ant: 'ant', beetle: 'beetle', wasp: 'wasp', dragonfly: 'dragonfly', moth: 'moth', bird: 'bird', bat: 'bat', wyvern: 'wyvern', griffin: 'griffin', pegasus: 'pegasus', dragon: 'dragon', raptor: 'raptor', rex: 'rex', ostrich: 'ostrich', triceratops: 'triceratops', stegosaurus: 'stegosaurus', sauropod: 'sauropod', hydra: 'hydra', centaur: 'centaur', naga: 'naga', arachne: 'arachne' };
// A creature is drawn with one head. More are copied from it when the game mesh is made, which takes a neck.
export const headCounts = [1, 2, 3, 5];
export const halfHuman = ['centaur', 'naga', 'arachne'];
// A character's head, like a half-human's, is too small a part of the mesh for a face. An outfit has no head, and a rough mesh is only for a look.
export const headFrom = ({ kind, skinOf, settings: { assembly, build, quality } }) => skinOf ? undefined
  : halfHuman.includes(build) ? build
  : kind === 'character' && quality === 'standard' && !isGarment({ kind, assembly }) ? 'character' : undefined;
export const oneHeaded = ['spider', 'scorpion', 'crab', 'ant', 'beetle', 'wasp', 'dragonfly', 'moth', ...halfHuman];
// The bodies whose skeleton and first animations come from the Khronos Fox, so they carry its credit.
export const foxBodies = ['legs', 'hanging', 'heavy', 'griffin', 'pegasus', 'dragon', 'triceratops', 'stegosaurus', 'sauropod', 'hydra', 'centaur'];
export const medium = { prop: 'Prop', character: 'Character', creature: 'Creature' };

// What an asset has to show: its description, what was changed about the picture it is built from, and what the user
// wanted fixed in its earlier meshes.
export function wanted({ kind, prompt, settings: { assembly, heads, build }, takes, pick }) {
  const { changes = [] } = takes.image.find(({ id }) => id === pick.image) ?? {};
  const subject = isGarment({ kind, assembly }) ? `Only the outfit of this character, on a plain grey mannequin whose head and hands stay bare: ${prompt}`
    : heads > 1 ? `${prompt}. Shown with one head: the other ${heads - 1} are added later`
    : halfHuman.includes(build) ? `${prompt}. Its hands are empty and nothing hangs on its back: weapons and bags are added later` : prompt;
  const fixes = takes.finish.filter(({ review }) => review?.fix).map(({ review }) => review.reason);
  return [subject, ...changes.map(change => `Changed afterwards: ${change}`), ...fixes.map(fix => `An earlier mesh was rejected for this, so it has to be right now: ${fix}`)].join('\n');
}

const oneOf = (name, value, allowed) => {
  if (!allowed.includes(value)) throw new Error(`Choose ${name}: ${allowed.join(' or ')}`);
  return value;
};

function checked(draft) {
  const { kind, prompt, size, settings } = draft;
  oneOf('a kind', kind, Object.keys(medium));
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) throw new Error('Enter a description of 1 to 2000 characters');
  if (typeof draft.style !== 'string' || draft.style.length > 500) throw new Error('Enter a style of up to 500 characters');
  if (size != null && !validSize(size)) throw new Error('Choose a size of up to 100 meters, or none to have it estimated');
  // A skin's picture must keep the outline, which only FLUX.2 klein is known to do.
  oneOf('an image model', settings.imageModel, draft.skinOf ? ['flux2'] : Object.keys(imageModels));
  if (draft.reference && (kind !== 'prop' || settings.imageModel !== 'openai')) throw new Error('Only OpenAI can draw from a reference picture, and only props');
  const { most } = imageModels[settings.imageModel];
  if (!Number.isInteger(settings.takes) || settings.takes < 1 || settings.takes > most) throw new Error(`Choose 1 to ${most} pictures`);
  oneOf('a mesh model', settings.meshModel, Object.keys(meshModels));
  oneOf('a quality', settings.quality, ['draft', 'standard']);
  if (settings.quality === 'draft' && !meshModels[settings.meshModel].rough) throw new Error(`${meshModels[settings.meshModel].label} has no rough detail. Choose Standard or another mesh model`);
  const [least, limit] = triangleLimits[kind];
  if (!Number.isInteger(settings.triangles) || settings.triangles < least || settings.triangles > limit) throw new Error(`Choose ${least} to ${limit} triangles`);
  const { glow, underside, assembly, match, check, back, pivot, build, heads } = settings;
  if (match !== undefined && typeof match !== 'boolean') throw new Error('Match the colors of the picture: true or false');
  if (check !== undefined && typeof check !== 'boolean') throw new Error('Check the results: true or false');
  if (back !== undefined && typeof back !== 'boolean') throw new Error('Draw the back too: true or false');
  if (kind === 'creature') oneOf('what the creature is built like', build, Object.keys(creatureBuilds));
  else if (build) throw new Error('Only creatures are built like an animal');
  if (heads !== undefined) oneOf('how many heads it has', heads, kind === 'creature' && !oneHeaded.includes(creatureBuilds[build]) ? headCounts : [1]);
  if (assembly && (kind !== 'character' || !humanAssemblies.includes(assembly))) throw new Error(`Choose a character assembly: ${humanAssemblies.join(', ')}`);
  if (pivot) oneOf('a use', pivot, kind === 'prop' ? pivots : ['stands']);
  if (underside && (kind !== 'prop' || typeof underside !== 'string' || underside.length > 300)) throw new Error('Describe the underside of a prop in up to 300 characters');
  if (glow && (!Number.isFinite(glow.strength) || glow.strength < glowStrength[0] || glow.strength > glowStrength[1])) throw new Error(`Choose a glow strength from ${glowStrength.join(' to ')}`);
  if (glow?.colors && !(Array.isArray(glow.colors) && glow.colors.length && glow.colors.length <= 10 && glow.colors.every(color => /^#[a-f0-9]{6}$/.test(color)))) throw new Error('Choose 1 to 10 glowing colors, like #40e0d0');
  return draft;
}

const sameGlow = (asked, made) => !asked === !made && (!asked || (asked.strength === made.strength
  && (!asked.colors || [...asked.colors].sort().join() === [...made.colors].sort().join())));

// A brief's notes stay with an asset whose description changes. Wording that was edited by hand belongs to the old one.
function redirected({ direction, prompt: before }, prompt) {
  if (!direction || !before || prompt === undefined || prompt === before) return direction;
  const old = direction.raw.trim();
  if (before !== direction.raw || !direction.effective.startsWith(old)) return undefined;
  return { ...direction, raw: prompt, effective: prompt.trim() + direction.effective.slice(old.length) };
}

function withChanges(draft, { prompt, style, size, imageModel, takes, meshModel, quality, triangles, glow, underside, assembly, match, check, back, pivot, build, heads }) {
  const given = values => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  // Another painter starts at its own number of pictures.
  if (imageModel && imageModel !== draft.settings.imageModel) takes ??= imageModels[imageModel]?.takes;
  if (build && draft.takes.image.length && creatureBuilds[build] !== creatureBuilds[draft.settings.build]) {
    throw new Error(`Its picture was drawn with the body of a ${draft.settings.build}. Make a new creature that is built like a ${build}`);
  }
  return checked({ ...draft, ...given({ prompt, style: typeof style === 'string' ? style.trim() : style, size }), direction: redirected(draft, prompt),
    settings: { ...draft.settings, ...given({ imageModel, takes, meshModel, quality, triangles, underside, assembly, match, check, back, pivot, build, heads,
      glow: glow && { strength: glow.strength, colors: glow.colors } }) } });
}

export function draftStore(root) {
  const byId = new Map();
  let sorted = null;
  let bySaved = null;
  if (existsSync(root)) {
    for (const id of readdirSync(root)) {
      const file = join(root, id, 'draft.json');
      if (uuid.test(id) && existsSync(file)) byId.set(id, JSON.parse(readFileSync(file, 'utf8')));
    }
  }
  const invalidate = () => { sorted = null; bySaved = null; };
  const folder = id => {
    if (typeof id !== 'string' || !uuid.test(id) || !byId.has(id)) throw new Error('That asset no longer exists');
    return join(root, id);
  };
  const get = id => {
    folder(id);
    return structuredClone(byId.get(id));
  };
  function save(draft) {
    const file = join(root, draft.id, 'draft.json');
    const text = JSON.stringify({ ...draft, updatedAt: Date.now() }, null, 2);
    writeFileSync(`${file}.new`, text);
    renameSync(`${file}.new`, file);
    const saved = JSON.parse(text);
    byId.set(draft.id, saved);
    invalidate();
    return structuredClone(saved);
  }
  const list = () => sorted ??= [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
  // Assets mostly belong to the same game, so the next one starts with the style of the last.
  const lastStyle = (all = list()) => all[0]?.style ?? defaultStyle;
  const picked = (draft, step) => draft.takes[step].find(take => take.id === draft.pick[step]);

  // Props used to have a height, which made anything lying flat far too large. Their game mesh knows its longest side.
  for (const draft of [...list()]) {
    if (draft.kind !== 'prop' || !draft.height) continue;
    const { height, ...rest } = structuredClone(draft);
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

  // What a check said about a take, or with fix the user. A rejected one stays, so it can be fixed or used anyway.
  function review(id, take, { ok, reason, colors, fix }) {
    if (typeof ok !== 'boolean' || [reason, colors ?? ''].some(text => typeof text !== 'string' || text.length > 2000)) throw new Error('A review needs a verdict and a reason of up to 2000 characters');
    const draft = get(id);
    const found = Object.values(draft.takes).flat().find(entry => entry.id === take);
    if (!found) throw new Error('That take no longer exists');
    found.review = { ok, reason, ...(colors && { colors }), ...(fix && { fix }) };
    return save({ ...draft, error: undefined });
  }

  function add(id, step, takes, pick = takes[0].id) {
    const draft = get(id);
    draft.takes[step].push(...takes);
    choose(draft, step, pick);
    return save(draft);
  }

  // A skin has the same steps, but paints over the picture and the mesh of the asset it is for.
  const skinArgs = (draft, dir) => draft.skinOf ? ['--skin-of', join(dir, 'original')] : [];

  // Each step makes its takes in the draft's folder with the tools the mesh queue lends it.
  const make = {
    async image(draft, dir, { draw, wording, change }) {
      const { imageModel } = draft.settings;
      const takes = change ? 1 : draft.settings.takes;
      const before = change && picked(draft, 'image');
      // A part is drawn from the picture of its whole, and changed like any other picture.
      const over = before?.picture ?? draft.whole;
      const effective = wording || (draft.direction?.effective ?? draft.prompt);
      mkdirSync(join(dir, 'image'), { recursive: true });
      const made = [];
      // Each picture is kept as soon as it is there, so it can be looked at while the next one is drawn. The first is picked.
      await draw({ kind: draft.kind, style: draft.style, assembly: draft.settings.assembly, build: draft.settings.build, heads: draft.settings.heads, prompt: change || effective, over: over && join(dir, over), part: !before && Boolean(draft.whole), examples: draft.examples?.map(file => join(dir, file)), reference: draft.reference && join(dir, referenceName), original: draft.skinOf && join(dir, 'original'), model: imageModel, takes, seed: draft.takes.image.filter(take => take.model === imageModel).length }, ({ bytes, seed }) => {
        const id = randomUUID();
        writeFileSync(join(dir, 'image', `${id}.png`), bytes);
        const take = { id, model: imageModel, prompt: before ? before.prompt : effective, ...(change && { changes: [...(before.changes ?? []), change] }), seed, picture: `image/${id}.png` };
        made.push(take);
        add(draft.id, 'image', [take], made[0].id);
      });
      return made;
    },
    async cutout(draft, dir, { run, drawBack }) {
      const image = picked(draft, 'image');
      const id = randomUUID();
      const take = { id, from: image.id, picture: `cutout/${id}.png` };
      await run(['cutout', join(dir, image.picture), join(dir, take.picture), ...skinArgs(draft, dir)]);
      const { back, imageModel, meshModel } = draft.settings;
      if (!back || draft.skinOf || !meshModels[meshModel].back) return [take];
      const { bytes, warning } = await drawBack({ kind: draft.kind, over: join(dir, image.picture), model: imageModel });
      if (warning) return [{ ...take, warnings: [warning] }];
      const drawn = join(dir, 'image', `${id}-back.png`);
      writeFileSync(drawn, bytes);
      await run(['cutout', drawn, join(dir, 'cutout', `${id}-back.png`)]);
      return [{ ...take, back: `cutout/${id}-back.png` }];
    },
    async mesh(draft, dir, { run, through, touch, head }) {
      if (touch) {
        const { warnings, seconds, touched = [], headChoices, headOf, head: _, ...before } = picked(draft, 'mesh');
        const id = randomUUID();
        await run(['touch', join(dir, 'mesh', before.id), join(dir, 'mesh', id), touch.mode, JSON.stringify(touch.marks)]);
        return [{ ...before, id, scene: `mesh/${id}.glb`, touched: [...touched, touch.mode], review: undefined }];
      }
      const cutout = picked(draft, 'cutout');
      const { meshModel, triangles } = draft.settings;
      const closeUp = headFrom(draft);
      const warned = openEdges => openEdges > ragged(triangles) && { warnings: [`${openEdges.toLocaleString('en')} open edges. Look for holes and ragged rims.`] };
      if (head !== undefined) {
        const { headOf, ...before } = picked(draft, 'mesh');
        const [id, body] = [randomUUID(), headOf ?? before.id];
        const [{ open_edges: openEdges }] = await run(['mesh', draft.kind, join(dir, cutout.picture), join(dir, 'mesh', id), '--seed', before.seed,
          '--triangles', triangles, '--build', draft.settings.build ?? 'character', '--head-of', join(dir, 'mesh', body), '--head', head]);
        return [{ id, from: before.from, model: before.model, quality: before.quality, seed: before.seed, scene: `mesh/${id}.glb`, headOf: body, head, openEdges, ...warned(openEdges) }];
      }
      const quality = draft.skinOf ? undefined : draft.settings.quality;
      const same = draft.takes.mesh.filter(take => !take.touched && take.from === cutout.id && take.model === meshModel && take.quality === quality);
      const built = [];
      for (;;) {
        const number = same.length + built.length;
        const seed = seeds[number] ?? number;
        const id = randomUUID();
        const started = Date.now();
        const [{ open_edges: openEdges } = {}] = await run(['mesh', draft.kind, join(dir, cutout.picture), join(dir, 'mesh', id), '--seed', seed,
          ...(draft.skinOf ? skinArgs(draft, dir) : ['--model', meshModel, '--quality', quality, '--triangles', triangles, ...(closeUp ? ['--build', closeUp] : []), ...(cutout.back && meshModels[meshModel].back ? ['--back', join(dir, cutout.back)] : [])])]);
        const holes = warned(openEdges);
        built.push({ id, from: cutout.id, model: meshModel, quality, seed, seconds: (Date.now() - started) / 1000, scene: `mesh/${id}.glb`,
          openEdges, ...holes });
        // Nobody looks at it before the game mesh, so the most closed of a few goes on.
        if (!through || !holes || built.length === mostBuilds) break;
      }
      built.sort((a, b) => a.openEdges - b.openEdges);
      if (closeUp) {
        const { warnings, ...best } = built[0];
        const started = Date.now();
        const [{ open_edges: openEdges, head }] = await run(['mesh', draft.kind, join(dir, cutout.picture), join(dir, 'mesh', best.id), '--seed', best.seed,
          '--triangles', triangles, '--build', closeUp, '--heads']);
        built[0] = { ...best, seconds: best.seconds + (Date.now() - started) / 1000, openEdges, head, headChoices, ...warned(openEdges) };
      }
      return built;
    },
    async finish(draft, dir, { run, estimateSize }) {
      const mesh = picked(draft, 'mesh');
      const { triangles, glow, underside, assembly, match = false, build, heads = 1 } = draft.settings;
      const mode = draft.kind === 'character' ? (assembly || 'freeform') : undefined;
      let { size } = draft;
      let { pivot } = draft.settings;
      if (mode === 'metahuman-garment') size = undefined; // it fits the MetaHuman's body
      else if (!size || (draft.kind === 'prop' && !pivot)) {
        const guess = await estimateSize(draft, join(dir, picked(draft, 'image').picture))
          .catch(error => { if (draft.kind !== 'character' && !size) throw error; return { size: 1.8, pivot: 'stands' }; });
        size ||= guess.size;
        pivot ||= guess.pivot;
        const latest = get(draft.id);
        save({ ...latest, size, settings: { ...latest.settings, pivot } });
      }
      pivot ??= 'stands';
      const done = draft.takes.finish.find(take => take.from === mesh.id && take.triangles === triangles && take.size === size
        && take.build === build && (take.heads ?? 1) === heads && sameGlow(glow, take.glow) && (take.underside || '') === (underside || '') && (take.match ?? false) === match && (take.pivot ?? 'stands') === pivot
        && (draft.kind !== 'character' || (take.assembly || 'freeform') === mode));
      if (done) return [done];
      const id = randomUUID();
      const started = Date.now();
      const [built] = await run(['finish', draft.kind, join(dir, 'finish', id), join(dir, 'mesh', mesh.id),
        join(dir, picked(draft, 'image').picture), join(dir, picked(draft, 'cutout').picture),
        ...(size ? ['--size', size] : []), '--pivot', pivot, '--triangles', triangles, ...(underside ? [`--underside=${underside}`] : []), ...(match ? ['--match'] : []),
        ...(mode && mode !== 'freeform' ? ['--assembly', mode] : []),
        ...(build ? ['--build', build] : []), ...(heads > 1 ? ['--heads', heads] : []),
        ...(glow ? ['--glow', glow.strength, ...(glow.colors ? ['--glow-colors', ...glow.colors] : [])] : [])]);
      const inside = file => relative(dir, file).replaceAll('\\', '/');
      const files = Object.fromEntries(['glb', 'fbx', 'hands', 'preview', 'stats', 'rig', 'master'].flatMap(key => built[key] ? [[key, inside(built[key])]] : []));
      const textures = built.textures ? Object.fromEntries(Object.entries(built.textures).map(([k, v]) => [k, inside(v)])) : undefined;
      return [{ id, from: mesh.id, triangles, size, pivot, sizeCm: built.delivery.sizeCm, underside: underside || undefined, ...(match && { match }), ...(mode && { assembly: mode }), build, ...(heads > 1 && { heads }), clips: built.clips && Object.keys(built.clips), glow: built.delivery.glow ?? null, palette: built.palette, seconds: (Date.now() - started) / 1000, scene: files.glb, picture: files.preview,
        files, ...(textures && { textures }), warnings: built.delivery.warnings, built: { ...built, ...files, image: undefined } }];
    },
  };

  return {
    list, get, lastStyle, folder, review,
    // A cutout someone made of the picked picture, when the automatic one lost a part.
    addCutout(id, bytes) {
      const draft = get(id);
      if (draft.skinOf) throw new Error("A skin keeps the outline of its original");
      const take = { id: randomUUID(), from: draft.pick.image, model: 'supplied' };
      take.picture = `cutout/${take.id}.png`;
      mkdirSync(join(folder(id), 'cutout'), { recursive: true });
      writeFileSync(join(folder(id), take.picture), bytes);
      return add(id, 'cutout', [take]);
    },
    savedAs(pack, path) {
      if (!bySaved) {
        bySaved = new Map();
        for (const draft of list()) {
          for (const saved of draft.saved) {
            const key = `${saved.pack}\0${saved.path}`;
            if (!bySaved.has(key)) bySaved.set(key, draft);
          }
        }
      }
      return bySaved.get(`${pack}\0${path}`);
    },
    next: draft => steps.find(step => !draft.pick[step]),
    /** The steps a run would do, up to its next stop. */
    ahead(draft, step = this.next(draft), through) {
      const left = step ? steps.slice(steps.indexOf(step)) : [];
      return through ? left : left.slice(0, left.findIndex(name => stops.includes(name)) + 1 || undefined);
    },
    // A caller that may lose the answer names the asset itself, so it can find it again. A skin brings the working files
    // of its mesh, which stay even when that mesh is deleted. A supplied picture is used as it is; a reference is only
    // looked at while drawing one.
    create({ id = randomUUID(), skinOf, partOf, direction, examples = [], ...input }, { supplied, reference, original } = {}) {
      const { kind } = input;
      if (!uuid.test(id) || existsSync(join(root, id))) throw new Error('Choose a new id');
      const approved = supplied || skinOf ? undefined : approvedDirection(medium[kind], input.prompt, direction);
      const draft = withChanges({ id, kind, skinOf, ...(reference && { reference: true }), ...(approved && { direction: approved }), createdAt: Date.now(), style: lastStyle(),
        settings: { imageModel: 'openai', takes: imageModels.openai.takes, meshModel: 'trellis2', quality: 'standard', match: true, back: kind === 'character', triangles: triangleLimits[kind]?.[0] * (input.quality === 'draft' ? 1 : 2), ...(kind === 'creature' && { build: 'wolf' }) },
        takes: { image: [], cutout: [], mesh: [], finish: [] }, pick: { image: null, cutout: null, mesh: null, finish: null }, saved: [] }, input);
      const dir = join(root, draft.id);
      mkdirSync(join(dir, 'image'), { recursive: true });
      if (partOf) {
        copyFileSync(join(folder(partOf), picked(get(partOf), 'image').picture), join(dir, 'image', 'whole.png'));
        Object.assign(draft, { partOf, whole: 'image/whole.png' });
      }
      if (original) linkSync(original, join(dir, 'original'));
      // Its own copies, so a project can change its examples without changing older assets. A reference says how to look
      // instead of them.
      if (examples.length && !supplied && !reference) {
        draft.examples = examples.map((file, i) => {
          copyFileSync(file, join(dir, 'image', `example-${i}.png`));
          return `image/example-${i}.png`;
        });
      }
      if (reference) writeFileSync(join(dir, referenceName), reference);
      if (supplied) {
        const id = randomUUID();
        writeFileSync(join(dir, 'image', `${id}.png`), supplied);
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
    warn(id, warning) {
      const draft = get(id);
      picked(draft, 'finish').warnings.push(warning);
      return save(draft);
    },
    note: (id, changes) => save({ ...get(id), ...changes }),
    // Runs one step again, or the next one that has nothing yet, and goes on to the next stop.
    async run(id, step, through, tools) {
      save({ ...get(id), error: undefined });
      for (step ??= this.next(get(id)); step; step = this.next(get(id))) {
        tools.onStep(step);
        const draft = get(id);
        const takes = await make[step](draft, folder(id), { ...tools, through });
        if (get(id).takes[step].some(take => take.id === takes[0].id)) this.pick(id, step, takes[0].id);
        else add(id, step, takes);
        if (!through && stops.includes(step)) return;
      }
    },
    file(id, take, type) {
      const found = Object.values(get(id).takes).flat().find(entry => entry.id === take)?.[oneOf('a file', type, ['picture', 'scene', 'back'])];
      return found && join(folder(id), found);
    },
    /** One of the heads built for a mesh, or "picture" for what they were built from. */
    headFile(id, take, name) {
      const made = get(id).takes.mesh.find(entry => entry.id === take);
      return made?.headChoices && (name === 'picture' || name < made.headChoices) ? join(folder(id), 'mesh', `${take}-heads`, `${name}.png`) : undefined;
    },
    referenceFile: id => get(id).reference && join(folder(id), referenceName),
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
    remove(id) {
      rmSync(folder(id), { recursive: true, force: true });
      byId.delete(id);
      invalidate();
    },
  };
}
