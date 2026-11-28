import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveAnalysis } from './catalog.js';

const prompt = `You are cataloging an isolated 3D mesh for a game artist. All supplied images are views of the same asset. Ignore editor backgrounds and labels. Describe the visible object in one short sentence with its shape and visible features. Give 3 to 10 short search tags, including common object names someone might type (e.g. "pot", "planter", "jar" when appropriate), visible shape and style. Do not invent parts, functional properties or text that is not visible. If there is no usable view of the mesh, return an empty caption and empty tags.`;
const schema = {
  type: 'object',
  properties: { caption: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } },
  required: ['caption', 'tags'],
};

export async function analyze(db, previewDir, { pack = null, model, endpoint, limit }) {
  const analyzer = `ollama:${model}:mesh-v1`;
  const candidates = db.prepare(`SELECT * FROM assets WHERE kind = 'static-mesh' AND previewKey <> ''
    AND analyzer IS NOT ? AND (? IS NULL OR pack = ?) ORDER BY pack, path LIMIT ?`).all(analyzer, pack, pack, limit);
  const cached = db.prepare('SELECT caption, tags FROM assets WHERE kind = ? AND previewKey = ? AND analyzer = ? LIMIT 1');
  const summary = { analyzer, selected: candidates.length, analyzed: 0, unusable: 0, reused: 0, changedDuringRun: 0 };
  for (const asset of candidates) {
    const prior = cached.get(asset.kind, asset.previewKey, analyzer);
    const result = prior ? { caption: prior.caption, tags: JSON.parse(prior.tags) } : await describeMesh(asset, previewDir, model, endpoint);
    if (!saveAnalysis(db, asset, analyzer, result)) summary.changedDuringRun++;
    else {
      if (prior) summary.reused++;
      if (result.caption) summary.analyzed++;
      else summary.unusable++;
    }
  }
  return summary;
}

async function describeMesh(asset, previewDir, model, endpoint) {
  const images = JSON.parse(asset.previews).map(file => readFileSync(join(previewDir, file), 'base64'));
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, format: schema, stream: false, options: { temperature: 0 }, messages: [{ role: 'user', content: prompt, images }] }),
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`);
  const result = await response.json();
  const { caption, tags } = JSON.parse(result.message?.content);
  if (typeof caption !== 'string' || !Array.isArray(tags) || !tags.every(tag => typeof tag === 'string')) {
    throw new Error('Ollama did not return a caption and a list of tags');
  }
  const clean = caption.trim();
  return { caption: clean, tags: clean ? [...new Set(tags.map(tag => tag.trim().toLowerCase()).filter(Boolean))] : [] };
}
