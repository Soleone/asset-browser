import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { saveAnalysis } from './catalog.js';

const prompt = `You are cataloging an isolated 3D mesh for a game artist. All supplied images are views of the same asset. Ignore editor backgrounds and labels. Describe the visible object in one short sentence with its shape and visible features. Give 3 to 10 short search tags, including common object names someone might type (e.g. "pot", "planter", "jar" when appropriate), visible shape and style. Do not invent parts, functional properties or text that is not visible. If there is no usable view of the mesh, return an empty caption and empty tags.`;
const schema = {
  type: 'object',
  properties: { caption: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } },
  required: ['caption', 'tags'],
  additionalProperties: false,
};
const imageMimeTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

export async function analyze(db, previewDir, { pack = null, model, endpoint, protocol, limit }) {
  const analyzer = `${protocol}:${model}:mesh-v1`;
  const candidates = db.prepare(`SELECT * FROM assets WHERE kind = 'static-mesh' AND previewKey <> ''
    AND analyzer IS NOT ? AND (? IS NULL OR pack = ?) ORDER BY pack, path LIMIT ?`).all(analyzer, pack, pack, limit);
  const cached = db.prepare('SELECT caption, tags FROM assets WHERE kind = ? AND previewKey = ? AND analyzer = ? LIMIT 1');
  const summary = { analyzer, selected: candidates.length, analyzed: 0, unusable: 0, reused: 0, changedDuringRun: 0 };
  for (const asset of candidates) {
    const prior = cached.get(asset.kind, asset.previewKey, analyzer);
    const result = prior ? { caption: prior.caption, tags: JSON.parse(prior.tags) } : await describeMesh(asset, previewDir, { model, endpoint, protocol });
    if (!saveAnalysis(db, asset, analyzer, result)) summary.changedDuringRun++;
    else {
      if (prior) summary.reused++;
      if (result.caption) summary.analyzed++;
      else summary.unusable++;
    }
  }
  return summary;
}

async function describeMesh(asset, previewDir, { model, endpoint, protocol }) {
  const images = JSON.parse(asset.previews).map(file => ({
    bytes: readFileSync(join(previewDir, file), 'base64'),
    mime: imageMimeTypes[extname(file)],
  }));
  const openai = protocol === 'openai';
  const request = openai ? {
    model, stream: false, temperature: 0,
    response_format: { type: 'json_schema', json_schema: { name: 'mesh_caption', strict: true, schema } },
    messages: [{ role: 'user', content: [
      { type: 'text', text: `${prompt} Return JSON with a caption string and a tags array.` },
      ...images.map(({ mime, bytes }) => ({ type: 'image_url', image_url: { url: `data:${mime};base64,${bytes}` } })),
    ] }],
  } : {
    model, format: schema, stream: false, options: { temperature: 0 },
    messages: [{ role: 'user', content: prompt, images: images.map(image => image.bytes) }],
  };
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Vision endpoint returned HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`);
  const result = await response.json();
  const content = openai ? result.choices?.[0]?.message?.content : result.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error(`Vision endpoint returned no caption for ${asset.path}`);
  let label;
  try {
    label = JSON.parse(content);
  } catch (cause) {
    throw new Error(`Vision endpoint returned invalid caption JSON for ${asset.path}`, { cause });
  }
  const { caption, tags } = label ?? {};
  if (typeof caption !== 'string' || !Array.isArray(tags) || !tags.every(tag => typeof tag === 'string')) {
    throw new Error(`Vision endpoint did not return a caption and a list of tags for ${asset.path}`);
  }
  const clean = caption.trim();
  return { caption: clean, tags: clean ? [...new Set(tags.map(tag => tag.trim().toLowerCase()).filter(Boolean))] : [] };
}
