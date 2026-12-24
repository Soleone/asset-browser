import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { briefStore } from '../src/briefs.js';
import { openCatalog } from '../src/catalog.js';
import { approvedDirection } from '../src/direction.js';
import { addProject } from '../src/fetch.js';

function store(t) {
  const root = mkdtempSync(join(tmpdir(), 'asset-browser-briefs-'));
  const db = openCatalog(join(root, 'catalog.sqlite'));
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  writeFileSync(join(root, 'Breakwater.uproject'), '{}');
  addProject(db, root);
  return briefStore(db, join(root, 'briefs'));
}
const persona = id => ({ id, revision: 1, name: id, general: 'Restrained', cues: {} });

test('generate.project, generate.direction: naming a project and a persona gives what the page would send', t => {
  const briefs = store(t);
  assert.equal(briefs.direct('Prop', 'a chest', { project: 'Breakwater' }), undefined);
  const picture = briefs.addPicture(Buffer.from('png'));
  const notes = { project: 'Breakwater', general: 'Coastal fortress', cues: { Motion: 'balancing against sea wind' } };
  const [{ brief }] = briefs.saveProject({ ...notes, style: 'Hand-painted', pictures: [picture] });
  assert.deepEqual(brief, { revision: 1, general: 'Coastal fortress', cues: notes.cues, style: 'Hand-painted', pictures: [picture] });
  assert.deepEqual(briefs.look('Breakwater'), { style: 'Hand-painted', examples: [briefs.picture(picture)] });
  briefs.savePersonas({ revision: 0, active: '', records: [persona('Veteran')] });
  const chest = briefs.direct('Prop', 'a chest', { project: 'Breakwater', persona: 'veteran' });
  assert.equal(approvedDirection('Prop', 'a chest', chest).effective, 'a chest\nGame: Coastal fortress\nCharacter: Restrained');
  assert.equal(approvedDirection('Motion', 'Walk forward.', briefs.direct('Motion', 'Walk forward.', { project: 'Breakwater' })).effective, 'Walk forward, balancing against sea wind');
  assert.equal(briefs.direct('Prop', 'a chest', {}), undefined);
  assert.throws(() => briefs.direct('Prop', 'a chest', { project: 'Relay' }), /Unknown project Relay/);

  briefs.saveProject(notes);
  assert.equal(existsSync(briefs.picture(picture)), false);
  assert.throws(() => briefs.saveProject({ ...notes, pictures: [picture] }), /example picture is gone/);
  assert.equal(existsSync(briefs.picture('../briefs')), false);
});

test('generate.personas: every page and the CLI share them, and an older page cannot undo a change', t => {
  const briefs = store(t);
  const saved = briefs.savePersonas({ revision: 0, active: 'Veteran', records: [persona('Veteran')] });
  assert.equal(saved.revision, 1);
  assert.deepEqual(briefs.personas(), saved);
  assert.throws(() => briefs.savePersonas({ ...saved, revision: 0 }), /changed somewhere else/);
  assert.throws(() => briefs.savePersonas({ ...saved, records: [persona('a'), { ...persona('b'), name: 'A' }] }), /different name/);
  assert.throws(() => briefs.direct('Prop', 'a chest', { persona: 'Rookie' }), /No persona named Rookie. There are: Veteran/);
});
