import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const model = 'hf:ggml-org/embeddinggemma-300M-GGUF/embeddinggemma-300M-Q8_0.gguf';
// EmbeddingGemma is trained so its leading dimensions work alone; 256 keeps brute-force search over a big library cheap.
const dims = 256;

function gemmaEmbedder() {
  let context;
  let busy = Promise.resolve();
  const vector = async text => {
    context ??= (async () => {
      const { getLlama, resolveModelFile, LlamaLogLevel } = await import('node-llama-cpp');
      const desktop = process.env.ASSET_BROWSER_DESKTOP === '1';
      const llama = await getLlama({ logLevel: LlamaLogLevel.error, ...(desktop && { gpu: false, build: 'never' }) });
      const loaded = await llama.loadModel({ modelPath: await resolveModelFile(model, { cli: false }) });
      return loaded.createEmbeddingContext();
    })();
    const full = (await (await context).getEmbeddingFor(text)).vector.slice(0, dims);
    const norm = Math.hypot(...full);
    return Float32Array.from(full, value => value / norm);
  };
  // One context evaluates one input at a time; queue callers from parallel vision lanes.
  const serial = texts => {
    const run = busy.then(async () => {
      const vectors = [];
      for (const text of texts) vectors.push(await vector(text));
      return vectors;
    });
    busy = run.catch(() => {});
    return run;
  };
  return {
    id: `embeddinggemma-300m-q8:${dims}`,
    // Tuned on the trial packs: unrelated labels score about 0.3, close synonyms 0.4 and up.
    minScore: 0.4,
    // EmbeddingGemma's retrieval prompts: queries and documents are embedded differently.
    embedQuery: async text => (await serial([`task: search result | query: ${text}`]))[0],
    embedDocuments: documents => serial(documents.map(({ title, text }) => `title: ${title} | text: ${text}`)),
  };
}

let embedder;

// The model loads on the first embedding, so commands that never embed stay fast.
// ASSET_BROWSER_EMBEDDER names a module whose default export replaces the model (tests use a fake).
export async function loadEmbedder() {
  const override = process.env.ASSET_BROWSER_EMBEDDER;
  embedder ??= override ? (await import(pathToFileURL(resolve(override)).href)).default : gemmaEmbedder();
  return embedder;
}
