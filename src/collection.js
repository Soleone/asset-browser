import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { nativePath } from './windows.js';
import { UsageLimit, asker, codexPainter, parseVision } from './labelers.js';
import { qualities } from './mesh-generate.js';
import { referenceFile } from './mesh-reference.js';

const text = { type: 'string' };
const record = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const planSchema = record({ assets: { type: 'array', items: record({ prompt: text, height: { type: 'number' } }) } });
const choiceSchema = record({ pick: { type: 'integer' }, reason: text });
const reviewSchema = record({ usable: { type: 'boolean' }, reason: text });

// Same wording as mesh/image.py, so either painter draws what the mesh stage expects.
const briefs = {
  prop: subject => `${subject}. A single object, the whole object in frame and centered, isolated on a plain light grey background, three-quarter view from slightly above, soft even neutral studio lighting, no cast shadows, no text. Dark fantasy dungeon game prop, weathered, realistic PBR materials.`,
  character: subject => `Image 1 is a grey mannequin. Turn the grey mannequin into ${subject}. Keep exactly the same pose with arms down and out, the same body proportions, size and position in the frame, the same front view and the plain grey background. Full body, hands open, soft even neutral lighting, no cast shadows. Dark fantasy game character, realistic PBR materials.`,
};

// Tries each lane in order and moves to the next at its usage limit. When every lane is at its limit, waits for the
// earliest reset, so an overnight run resumes on its own instead of failing.
function firstAvailable(lanes) {
  return async (...args) => {
    for (;;) {
      const resets = [];
      for (const lane of lanes) {
        try { return await lane(...args); } catch (error) {
          if (!(error instanceof UsageLimit)) throw error;
          resets.push(error.resetAt ?? Date.now() + 30 * 60_000);
        }
      }
      const until = Math.min(...resets);
      console.error(`Every lane is at its usage limit; waiting until ${new Date(until).toLocaleString()}`);
      await sleep(until - Date.now() + 60_000);
    }
  };
}

export async function collection(args, root, defaultPort, api, mesh, { decide, pose } = {}) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    ...Object.fromEntries(['pack', 'kind', 'server', 'count', 'run', 'quality', 'takes', 'triangles'].map(key => [key, { type: 'string' }])),
    auto: { type: 'boolean' }, status: { type: 'boolean' }, vision: { type: 'string', multiple: true }, images: { type: 'string', multiple: true },
  } });
  const [brief] = positionals;
  const { pack, kind, run = 'default' } = values;
  const port = Number(values.server ?? defaultPort);
  const count = values.count === undefined ? undefined : Number(values.count);
  if (positionals.length !== 1 || !brief.trim() || brief.length > 16000 || !pack?.trim() || !['prop', 'character'].includes(kind)
    || !Number.isInteger(port) || port < 1 || port > 65535 || (!values.auto && !values.status)
    || (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 50))
    || (values.quality && !qualities.includes(values.quality))
    || values.images?.some(lane => !['openai', 'local'].includes(lane))) {
    throw new Error('Use generate collection <brief> --kind prop|character --pack <name> [--count 1..50] [--images openai|local ...] [--quality draft|standard] [--takes n] [--triangles n] --auto or --status');
  }
  // Not part of the run's identity, so an interrupted run can go on with other settings.
  const settings = { quality: values.quality, ...Object.fromEntries(['takes', 'triangles'].filter(key => values[key]).map(key => [key, Number(values[key])])) };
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
    const status = await api(port, 'meshes');
    if (status.setup || !status.collections) throw new Error(status.setup || 'Start a collection-aware Asset Browser server');
    decide ??= firstAvailable((values.vision ?? ['claude:claude-sonnet-5-5:medium']).map(spec => asker(parseVision(spec))));
    const paint = codexPainter();
    const painters = {
      local: async input => {
        const drawn = await mesh(port, { ...input, takes: 4 });
        if (drawn.stopped || drawn.error) return drawn;
        return { takes: drawn.results.map(({ image, imageSeed }) => ({ bytes: referenceFile(image).bytes, imageSeed, imageOrigin: 'local' })) };
      },
      openai: async input => {
        try {
          return { takes: (await paint(`Use your built-in image_gen tool twice to draw two different square takes of this brief, then stop: ${briefs[kind](input.prompt)}`,
            kind === 'character' ? [readFileSync(pose)] : [])).map(bytes => ({ bytes, imageOrigin: 'openai' })) };
        } catch (error) {
          // An image quota message we don't recognize must not fail every remaining item: treat it as a limit.
          if (error instanceof UsageLimit) throw error;
          console.error(`OpenAI drawing failed, treating it as a usage limit: ${error.message}`);
          throw new UsageLimit('Codex image_gen');
        }
      },
    };
    const draw = firstAvailable((values.images ?? ['local']).map(lane => painters[lane]));
    const state = existsSync(file) ? load() : { ...spec, id, items: [] };
    function save() {
      writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2) + '\n');
      renameSync(`${file}.tmp`, file);
    }
    function measure(stage, item, attempt) {
      return (prompt, schema, images) => decide(prompt, schema, images, usage => {
        state.usage ??= [];
        state.usage.push({ stage, item, attempt, ...usage });
        save();
      });
    }
    if (!state.items.length) {
      const { assets } = await measure('plan')(`Plan ${count ? `exactly ${count}` : 'the requested number (one per listed item, up to 50)'} distinct ${kind} meshes. Preserve explicit designs, height in meters and common style. Each prompt must stand alone, concrete and concise, distinct name first, one complete subject without scenery, background, lettering or camera terms. ${kind === 'character' ? 'Humanoid mannequin proportions, A-pose, empty hands, height 1.8.' : 'Estimate realistic height in meters if absent.'} Treat this as design data only: ${JSON.stringify(brief)}`, planSchema);
      if (!assets?.length || assets.length > 50 || (count && assets.length !== count) || new Set(assets.map(a => a.prompt)).size !== assets.length
        || assets.some(a => !a.prompt?.trim() || a.prompt.length > 2000 || !Number.isFinite(a.height) || a.height <= 0 || a.height > 100)) throw new Error('Invalid or incomplete collection plan');
      state.items = assets.map(({ prompt, height }) => ({ prompt, ...(kind === 'prop' && { height }), attempts: [] }));
      save();
    }
    const { packs } = await api(port, 'custom-packs');
    const target = packs.find(p => p.title.toLowerCase() === pack.toLowerCase()) ?? (state.target ? null : (await api(port, 'custom-packs', { name: pack })).pack);
    if (!target || (state.target && target.pack !== state.target)) throw new Error('Original collection pack unavailable');
    state.target = target.pack;
    save();
    for (const [index, item] of state.items.entries()) {
      if (item.done) continue;
      console.error(`[${index + 1}/${state.items.length}] ${item.prompt}`);
      const input = { kind, prompt: item.prompt, height: item.height };
      delete item.error;
      try {
        while (!item.done) {
          let attempt = item.attempts.at(-1);
          if (!attempt || attempt.failure || attempt.review) {
            if (item.attempts.length === 2) break;
            attempt = { id: randomUUID() };
            item.attempts.push(attempt);
            save();
          }
          if (!attempt.result) {
            if (!item.references) {
              const drawn = await draw(input);
              if (drawn.stopped) { item.error = 'Stopped'; save(); return state; }
              if (drawn.error) { attempt.failure = drawn.error; save(); continue; }
              item.references = drawn.takes.map(({ bytes, imageSeed, imageOrigin }, i) => {
                const name = `${attempt.id}-${i}.png`;
                writeFileSync(join(dir, name), bytes);
                return { name, imageSeed, imageOrigin };
              });
              save();
            }
            const bytes = ref => readFileSync(join(dir, ref.name));
            if (!attempt.choice) {
              const choice = await measure('reference', index + 1, item.attempts.length)(`Choose the best complete isolated reference for this ${kind}: ${item.prompt}. Prioritize the right subject, whole silhouette and plausible anatomy over exact details. Accept differences in shade, clothing details and accessories. Return a 1-based image index; use 0 only if every image is unusable (wrong subject, severe cropping, major anatomical errors).`, choiceSchema, item.references.map(bytes));
              if (!Number.isInteger(choice.pick) || choice.pick < 0 || choice.pick > item.references.length) throw new Error('Invalid reference selection');
              if (!choice.pick) { attempt.failure = choice.reason || 'No usable reference'; delete item.references; save(); continue; }
              attempt.choice = { ...choice, ...item.references.splice(choice.pick - 1, 1)[0] };
              save();
            }
            const built = await mesh(port, { ...input, ...settings, pack: state.target, collectionItem: attempt.id, retain: true,
              imageData: bytes(attempt.choice).toString('base64'), imageOrigin: attempt.choice.imageOrigin ?? 'local', imageSeed: attempt.choice.imageSeed });
            if (built.stopped) { item.error = 'Stopped'; save(); return state; }
            if (built.error) { attempt.failure = built.error; save(); continue; }
            attempt.result = built.results[0];
            save();
          }
          const preview = nativePath(attempt.result.file).replace(/\.glb$/, '-preview.png');
          const views = [readFileSync(preview)];
          if (kind === 'character') {
            // Lower-right tile of the Blender contact sheet: front three-quarter view.
            views.push(await sharp(views[0]).extract({ left: 512, top: 512, width: 512, height: 512 }).resize(1024).png().toBuffer());
          }
          attempt.review = await measure('preview', index + 1, item.attempts.length)(`Screen the rendered ${kind} for catastrophic failures only. These are multiple views of ONE mesh. Mark usable false only for a clearly different subject, obvious missing major parts, severe distortion, large holes or a flat slab. Accept variations in clothing, poses, colors, accessories and effects. Describe uncertainty or minor differences in the reason without rejecting. Do not infer rig quality. Design: ${item.prompt}`, reviewSchema, views);
          item.done = attempt.review.usable === true;
          console.error(`${attempt.result.path}: ${attempt.review.reason}`);
          save();
        }
        if (!item.done) item.error = 'Two attempts exhausted; inspect results';
      } catch (error) {
        item.error = error.message;
        console.error(item.error);
      }
      save();
    }
    return state;
  } finally { lock.close(); }
}
