import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { catalogTools } from '../src/agent.js';
import { addPicks, openCatalog, saveAssets } from '../src/catalog.js';
import { serve } from '../src/server.js';
import embedder from './fake-embedder.mjs';

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'asset-browser-agent-'));
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const add = (pack, path, name, kind) => saveAssets(db, pack, [{ path, name, kind, source: '{"Materials":"Oak"}', previews: '[]', previewKey: '', media: [] }]);
  add('crypt', '/Game/SM_Oak_Door.SM_Oak_Door', 'SM_Oak_Door', 'static-mesh');
  add('C:\\sounds', 'steps/oak (1).wav', 'oak (1).wav', 'sound');
  return { db, file, previews: `${file}.previews` };
}

test('agent.tools: every tool only reads, and links lead back to the asset', async t => {
  const { db, previews } = fixture(t);
  const selection = { current: [{ pack: 'crypt', path: '/Game/SM_Oak_Door.SM_Oak_Door' }] };
  const tools = Object.fromEntries(catalogTools(db, previews, embedder, selection).map(tool => [tool.name, tool.run]));
  assert.deepEqual(Object.keys(tools), ['search_assets', 'get_selection', 'get_asset', 'list_packs', 'get_list']);
  const options = { signal: new AbortController().signal };

  const { assets, nextOffset } = await tools.search_assets({ query: 'oak' }, options);
  assert.equal(nextOffset, null);
  assert.deepEqual(assets.map(asset => asset.kind).sort(), ['sound', 'static-mesh']);
  const sound = assets.find(asset => asset.kind === 'sound');
  assert.equal(sound.link, '[oak (1).wav](asset:C%3A%5Csounds/steps%2Foak%20%281%29.wav)');
  assert.match(tools.get_asset({ link: sound.link }), /Materials: Oak/);
  assert.throws(() => tools.get_asset({ link: 'SM_Oak_Door' }), /Expected an asset: link/);
  assert.equal((await tools.search_assets({ query: 'oak', kind: 'sound' }, options)).assets.length, 1);

  assert.deepEqual(tools.get_selection().map(asset => asset.kind), ['static-mesh']);
  addPicks(db, 'dungeon', ['/Game/SM_Oak_Door.SM_Oak_Door']);
  assert.deepEqual(tools.get_list({ list: 'dungeon' }).map(asset => asset.pack), ['crypt']);
  assert.deepEqual(tools.list_packs().lists.map(({ list, assets }) => [list, assets]), [['dungeon', 1]]);
});

test('agent.tools: other websites and other programs can\'t reach the agent or its tools', async t => {
  const { db, file, previews } = fixture(t);
  const server = await serve(db, previews, 0, null, null, null, { file });
  t.after(async () => { server.stopAgent(); await server.stopGeneration(); server.close(); });
  const post = (action, type) => fetch(`http://127.0.0.1:${server.address().port}/api/agent/${action}`, { method: 'POST', headers: { 'Content-Type': type }, body: '{}' });
  assert.equal((await post('prompt', 'text/plain')).status, 415);
  assert.equal((await post('tools', 'application/json')).status, 401);
});
