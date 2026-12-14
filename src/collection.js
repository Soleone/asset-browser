import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { nativePath } from './windows.js';
import { UsageLimit, asker, parseVision } from './labelers.js';
import { referenceFile } from './mesh-reference.js';

const text = { type: 'string' };
const record = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const planSchema = record({ assets: { type: 'array', items: record({ prompt: text, height: { type: 'number' } }) } });
const choiceSchema = record({ pick: { type: 'integer' }, reason: text });
const reviewSchema = record({ usable: { type: 'boolean' }, reason: text });

// Asks each vision lane in order and moves to the next at its usage limit. When every lane is at its limit, waits for
// the earliest reset, so an overnight run resumes on its own instead of failing.
function judges(lanes) {
  const asks = lanes.map(lane => asker(lane));
  return async (prompt, schema, images, recordUsage) => {
    for (;;) {
      const resets = [];
      for (const ask of asks) {
        try { return await ask(prompt, schema, images, recordUsage); } catch (error) {
          if (!(error instanceof UsageLimit)) throw error;
          resets.push(error.resetAt ?? Date.now() + 30 * 60_000);
        }
      }
      const until = Math.min(...resets);
      console.error(`Every judge is at its usage limit; waiting until ${new Date(until).toLocaleString()}`);
      await sleep(until - Date.now() + 60_000);
    }
  };
}

export async function collection(args, root, defaultPort, api, mesh, decide) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    ...Object.fromEntries(['pack', 'kind', 'server', 'count', 'run'].map(key => [key, { type: 'string' }])),
    auto: { type: 'boolean' }, status: { type: 'boolean' }, vision: { type: 'string', multiple: true },
  } });
  const [brief] = positionals;
  const { pack, kind, run = 'default' } = values;
  const port = Number(values.server ?? defaultPort);
  const count = values.count === undefined ? undefined : Number(values.count);
  if (positionals.length !== 1 || !brief.trim() || brief.length > 16000 || !pack?.trim() || !['prop', 'character'].includes(kind)
    || !Number.isInteger(port) || port < 1 || port > 65535 || (!values.auto && !values.status)
    || (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 50))) {
    throw new Error('Use generate collection <brief> --kind prop|character --pack <name> [--count 1..50] --auto or --status');
  }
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
    decide ??= judges((values.vision ?? ['codex:gpt-6-luna:medium']).map(parseVision));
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
              const drawn = await mesh(port, { ...input, takes: 4 });
              if (drawn.stopped) { item.error = 'Stopped'; save(); return state; }
              if (drawn.error) { attempt.failure = drawn.error; save(); continue; }
              item.references = drawn.results.map(({ image, imageSeed }, i) => {
                const name = `${attempt.id}-${i}.png`;
                writeFileSync(join(dir, name), referenceFile(image).bytes);
                return { name, imageSeed };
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
            const built = await mesh(port, { ...input, pack: state.target, collectionItem: attempt.id, retain: true,
              imageData: bytes(attempt.choice).toString('base64'), imageOrigin: 'local', imageSeed: attempt.choice.imageSeed });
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
