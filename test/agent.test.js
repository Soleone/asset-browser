import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { catalogTools } from '../src/agent.js';
import { addPicks, openCatalog, picks, saveAssets, search } from '../src/catalog.js';
import { customPacks } from '../src/custom-packs.js';
import { setPackPreference } from '../src/pack-management.js';
import { serve } from '../src/server.js';
import embedder from './fake-embedder.mjs';

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'supplydrop-agent-'));
  const file = join(directory, 'catalog.sqlite');
  const db = openCatalog(file);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const add = (pack, path, name, kind) => saveAssets(db, pack, [{ path, name, kind, source: '{"Materials":"Oak"}', previews: '[]', previewKey: '', media: [] }]);
  add('crypt', '/Game/SM_Oak_Door.SM_Oak_Door', 'SM_Oak_Door', 'static-mesh');
  add('C:\\sounds', 'steps/oak (1).wav', 'oak (1).wav', 'sound');
  return { db, file, previews: `${file}.previews` };
}

const idle = { list: () => ({ jobs: [], setup: null }) };
const making = (db, file) => ({ packs: customPacks(db, file), sounds: idle, meshes: { ...idle, drafts: () => ({ drafts: [], motions: [] }) } });

test('agent.tools: links lead back to the asset', async t => {
  const { db, file, previews } = fixture(t);
  const selection = { current: [{ pack: 'crypt', path: '/Game/SM_Oak_Door.SM_Oak_Door' }] };
  const tools = Object.fromEntries(catalogTools(db, previews, embedder, selection, making(db, file)).map(tool => [tool.name, tool.run]));
  assert.deepEqual(Object.keys(tools), ['search_assets', 'get_selection', 'get_asset', 'list_packs', 'get_list', 'tag_assets', 'change_list', 'show_in_grid', 'propose_generation', 'get_generations']);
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

test('agent.organize: changes report only what changed, and the page hears about them', t => {
  const { db, file, previews } = fixture(t);
  const tools = Object.fromEntries(catalogTools(db, previews, embedder, { current: [] }, making(db, file)).map(tool => [tool.name, tool.run]));
  const events = [];
  const options = { notify: event => events.push(event) };
  const door = '[SM_Oak_Door](asset:crypt/%2FGame%2FSM_Oak_Door.SM_Oak_Door)';
  const sound = '[oak (1).wav](asset:C%3A%5Csounds/steps%2Foak%20%281%29.wav)';

  tools.tag_assets({ links: [door], add: ['Sci Fi'] }, options);
  assert.deepEqual(tools.tag_assets({ links: [door, sound], add: ['sci-fi'] }, options),
    { changed: [{ link: sound, before: [], after: ['sci-fi'] }] });
  assert.deepEqual(events.at(-1).tags.map(({ tag, assets }) => [tag, assets]), [['sci-fi', 2]]);
  assert.deepEqual(events.at(-1).results.map(asset => asset.userTags), [['sci-fi'], ['sci-fi']]);

  assert.deepEqual(tools.change_list({ list: ' crypt ', add: [door, sound] }, options), { list: 'crypt', created: true, added: [door, sound], removed: [] });
  assert.deepEqual(tools.change_list({ list: 'crypt', add: [door], remove: [sound] }, options), { list: 'crypt', created: false, added: [], removed: [sound] });
  assert.deepEqual(events.at(-1), { type: 'list', list: 'crypt' });
  const heard = events.length;
  assert.throws(() => tools.change_list({ list: 'crypt', remove: [door], add: ['[x](asset:crypt/gone)'] }, options), /gone/);
  assert.deepEqual(picks(db, 'crypt', previews).map(asset => asset.name), ['SM_Oak_Door'], 'a wrong link changes nothing');
  assert.equal(events.length, heard);
});

test('agent.show: the grid gets exactly the chosen assets, also from a hidden pack', async t => {
  const { db, file, previews } = fixture(t);
  const show = catalogTools(db, previews, embedder, { current: [] }, making(db, file)).find(tool => tool.name === 'show_in_grid').run;
  const events = [];
  const options = { notify: event => events.push(event) };
  setPackPreference(db, { pack: 'crypt', key: 'hidden', value: true });
  show({ links: ['asset:crypt/%2FGame%2FSM_Oak_Door.SM_Oak_Door'] }, options);
  const ids = events[0].query.ids.split(',').map(Number);
  const { results } = await search(db, '', { ids, limit: 10, offset: 0 }, previews, embedder);
  assert.deepEqual(results.map(asset => asset.name), ['SM_Oak_Door']);
  assert.throws(() => show({ list: 'nope' }, options), /No list nope/);
  assert.throws(() => show({ links: [] }, options), /empty/);
  assert.equal(events.length, 1);
});

test('agent.generate: a proposal is checked, and starts nothing', t => {
  const { db, file, previews } = fixture(t);
  const parts = making(db, file);
  const tools = Object.fromEntries(catalogTools(db, previews, embedder, { current: [] }, parts).map(tool => [tool.name, tool.run]));
  const propose = (...items) => tools.propose_generation({ items });
  const { pack } = parts.packs.create('Crypt');
  assert.deepEqual(tools.list_packs().customPacks, [{ pack, title: 'Crypt' }]);

  // `making` has no way to start anything here, so a proposal that tried would throw.
  assert.match(propose({ type: 'prop', prompt: 'A coffin', size: 2 }, { type: 'motion', prompt: 'A person kneels', seconds: 3 },
    { type: 'sound', prompt: 'Dripping water', seconds: 4, pack }), /until they press Start/);
  assert.match(propose({ type: 'creature', prompt: 'A cave bear', build: 'bear' }), /until they press Start/);
  assert.throws(() => propose({ type: 'creature', prompt: 'A cave bear' }), /needs a build/);
  assert.throws(() => propose(), /1 to 8/);
  assert.throws(() => propose({ type: 'prop', prompt: ' ' }), /Enter a prompt/);
  assert.throws(() => propose({ type: 'prop', prompt: 'A coffin', size: 900 }), /longest side/);
  assert.throws(() => propose({ type: 'motion', prompt: 'A person kneels. They stand up.', seconds: 3 }), /single sentence/);
  assert.throws(() => propose({ type: 'sound', prompt: 'Dripping water', pack }), /Duration/);
  assert.throws(() => propose({ type: 'sound', prompt: 'Dripping water', seconds: 4, pack: 'crypt' }), /customPacks/);
});

test('agent.generations: says what runs, what waits for the user and what is saved', t => {
  const { db, file, previews } = fixture(t);
  const pick = { image: null, cutout: null, mesh: null, finish: null };
  const draft = (id, more) => ({ id, kind: 'prop', prompt: id, pick, saved: [], ...more });
  const running = { state: 'running', progress: 'Drawing with OpenAI', prompt: 'drawing', draft: 'drawing' };
  const parts = { ...making(db, file), meshes: { list: () => ({ jobs: [running] }), drafts: () => ({ motions: [], drafts: [
    draft('drawing'), draft('drawn', { pick: { ...pick, image: 'a' } }), draft('failed', { error: { message: 'No memory' } }),
    draft('kept', { pick: { ...pick, finish: 'b' }, saved: [{ pack: 'crypt', path: 'coffin_1.glb' }] })] }) } };
  const { queue, assets } = catalogTools(db, previews, embedder, { current: [] }, parts).find(tool => tool.name === 'get_generations').run();
  assert.deepEqual(queue, [{ prompt: 'drawing', state: 'running', progress: 'Drawing with OpenAI' }]);
  assert.deepEqual(assets.map(asset => asset.working ?? asset.waitingFor ?? asset.error ?? asset.saved[0]),
    ['Drawing with OpenAI', 'the user to look at the pictures and pick one', 'No memory', '[coffin_1.glb](asset:crypt/coffin_1.glb)']);
});

test('agent.tools: other websites and other programs can\'t reach the agent or its tools', async t => {
  const { db, file, previews } = fixture(t);
  const server = await serve(db, previews, 0, null, null, null, { file });
  t.after(async () => { server.stopAgent(); await server.stopGeneration(); server.close(); });
  const post = (action, type) => fetch(`http://127.0.0.1:${server.address().port}/api/agent/${action}`, { method: 'POST', headers: { 'Content-Type': type }, body: '{}' });
  assert.equal((await post('prompt', 'text/plain')).status, 415);
  assert.equal((await post('tools', 'application/json')).status, 401);
});
