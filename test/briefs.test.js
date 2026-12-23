import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { briefStore } from '../src/briefs.js';
import { approvedDirection } from '../src/direction.js';

const brief = (id, more) => ({ id, revision: 1, name: id, general: '', cues: {}, ...more });

function store(t) {
  const root = mkdtempSync(join(tmpdir(), 'asset-browser-briefs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return briefStore(root);
}

test('generate.briefs: every page and the CLI share them, and an older page cannot undo a change', t => {
  const briefs = store(t);
  const picture = briefs.addPicture(Buffer.from('png'));
  const Project = { active: 'Breakwater', records: [brief('Breakwater', { style: 'Hand-painted', pictures: [picture], general: 'Coastal fortress', cues: { Motion: 'balancing against sea wind' } })] };
  const Persona = { active: '', records: [brief('Veteran', { general: 'Restrained' })] };
  const saved = briefs.save({ revision: 0, Project, Persona });
  assert.equal(saved.revision, 1);
  assert.deepEqual(briefs.list(), saved);
  assert.throws(() => briefs.save({ revision: 0, Project, Persona }), /changed somewhere else/);
  assert.deepEqual(briefs.look('breakwater'), { style: 'Hand-painted', examples: [briefs.picture(picture)] });

  // The same direction as the page makes, which the server accepts.
  const chest = briefs.direct('Prop', 'a chest', { project: 'Breakwater', persona: 'Veteran' });
  assert.equal(approvedDirection('Prop', 'a chest', chest).effective, 'a chest\nCoastal fortress\nRestrained');
  assert.equal(approvedDirection('Motion', 'Walk forward.', briefs.direct('Motion', 'Walk forward.', { project: 'breakwater' })).effective, 'Walk forward, balancing against sea wind');
  assert.equal(briefs.direct('Prop', 'a chest', {}), undefined);
  assert.throws(() => briefs.direct('Prop', 'a chest', { project: 'Relay' }), /No project named Relay. There are: Breakwater/);

  briefs.save({ ...saved, Project: { active: '', records: [] } });
  assert.equal(existsSync(briefs.picture(picture)), false);
  assert.throws(() => briefs.save({ revision: 2, Project, Persona }), /example picture is gone/);
  assert.throws(() => briefs.save({ revision: 2, Project: { active: '', records: [brief('a'), { ...brief('b'), name: 'A' }] }, Persona }), /different name/);
  assert.equal(existsSync(briefs.picture('../briefs')), false);
});
