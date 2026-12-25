import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openCatalog } from '../src/catalog.js';
import { customPacks } from '../src/custom-packs.js';
import { meshJobs } from '../src/mesh-generate.js';
import sharp from 'sharp';

// A test that forgets to choose the local painter must fail, not draw or ask on someone's plan.
process.env.SUPPLYDROP_CODEX = '/no-codex-in-tests';
process.env.SUPPLYDROP_CLAUDE = '/no-claude-in-tests';
process.env.SUPPLYDROP_MESH_WORKER = fileURLToPath(new URL('./fake-mesh-worker.mjs', import.meta.url));

// The mesh service outlives its jobs, so each test ends the one it started.
export function startJobs(t, db, previews, packs) {
  const meshes = meshJobs(db, previews, packs, {});
  t.after(() => meshes.shutdown());
  return meshes;
}

export function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'supplydrop-mesh-'));
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const packs = customPacks(db, file);
  const pack = packs.create('Dungeon Props');
  return { db, directory, previews: `${file}.previews`, packs, pack, meshes: startJobs(t, db, `${file}.previews`, packs) };
}

// Works on a master, or makes an asset in one go and saves it. Resolves to the job.
export const run = async (meshes, { action, ...input }) => {
  const job = action ? meshes.master({ action, ...input })
    : await meshes.draft({ action: 'new', imageModel: 'flux2', takes: 1, ...(input.kind === 'prop' && { size: 1 }), auto: true, ...input })
      .then(({ id }) => meshes.list().jobs.find(job => job.draft === id));
  await meshes.wait();
  return job;
};

// Draws one picture, then is at its usage limit.
export async function fakeCodex(t, directory) {
  const home = join(directory, 'codex-home');
  const png = join(directory, 'drawn.png');
  writeFileSync(png, await sharp({ create: { width: 64, height: 64, channels: 3, background: '#888' } }).png().toBuffer());
  const codex = join(directory, 'codex');
  writeFileSync(codex, `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(join(directory, 'asked.json'))}, JSON.stringify({ args: process.argv, images: fs.readdirSync('.').map(name => fs.readFileSync(name, 'base64')) }));
fs.mkdirSync(${JSON.stringify(join(home, 'generated_images'))}, { recursive: true });
try { fs.mkdirSync(${JSON.stringify(join(home, 'generated_images', 't1'))}); }
catch { console.error("You've hit your usage limit. Try again in 2 hours."); process.exit(1); }
fs.copyFileSync(${JSON.stringify(png)}, ${JSON.stringify(join(home, 'generated_images', 't1', 'a.png'))});
console.log(JSON.stringify({ type: 'thread.started', thread_id: 't1' }));`, { mode: 0o755 });
  const env = { SUPPLYDROP_CODEX: process.env.SUPPLYDROP_CODEX, CODEX_HOME: process.env.CODEX_HOME };
  t.after(() => Object.entries(env).forEach(([name, value]) => value === undefined ? delete process.env[name] : process.env[name] = value));
  Object.assign(process.env, { SUPPLYDROP_CODEX: codex, CODEX_HOME: home });
}

export const lid = { action: 'new', kind: 'prop', prompt: 'Chest Lid', size: 1, pivot: 'lid', imageModel: 'flux2', takes: 1, check: true };

// Codex answering questions: answers(n) is the JSON for the nth question, or an error message.
export function seeingCodex(t, directory, answers) {
  const codex = join(directory, 'seeing-codex');
  writeFileSync(join(directory, 'answers.json'), JSON.stringify(answers));
  writeFileSync(codex, `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }
const file = ${JSON.stringify(join(directory, 'answers.json'))};
const [answer, ...rest] = JSON.parse(fs.readFileSync(file));
fs.writeFileSync(file, JSON.stringify(rest));
if (!answer) { console.error('No answer left'); process.exit(1); }
fs.writeFileSync('answer.json', JSON.stringify(answer));`, { mode: 0o755 });
  const before = process.env.SUPPLYDROP_CODEX;
  t.after(() => { process.env.SUPPLYDROP_CODEX = before; });
  process.env.SUPPLYDROP_CODEX = codex;
}
export const mesh = (usable, colors = '') => ({ usable, reason: usable ? 'fine' : 'a hole', colors });
