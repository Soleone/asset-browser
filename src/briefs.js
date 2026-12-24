import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { media, motionSentence } from './direction.js';
import { findProject, projects, setProjectBrief } from './fetch.js';

// What new assets start from besides their description. A project's notes, style and example pictures are kept in the
// catalog; root has the files of the pictures and the personas, which every browser and the CLI share.
export const mostExamples = 3;
const uuid = /^[a-f0-9-]{36}$/;
const text = value => {
  if (typeof value !== 'string' || value.length > 2000) throw new Error('A note needs up to 2000 characters');
  return value;
};

function checkedPersona({ id, revision, name, general, cues }) {
  if (typeof id !== 'string' || !id || !Number.isSafeInteger(revision) || revision < 1 || !text(name).trim()) throw new Error('Invalid persona');
  return { id, revision, name: name.trim(), general: text(general ?? ''),
    cues: Object.fromEntries([...media].filter(medium => cues?.[medium]).map(medium => [medium, text(cues[medium])])) };
}

export function briefStore(db, root) {
  const file = join(root, 'personas.json');
  const picture = id => join(root, `${uuid.test(id) ? id : ''}.png`);
  const personas = () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { revision: 0, active: '', records: [] };

  function findPersona(name) {
    const { records } = personas();
    const found = records.find(({ id }) => id === name) ?? records.find(record => record.name.toLowerCase() === name.toLowerCase());
    if (!found) throw new Error(`No persona named ${name}. ${records.length ? `There are: ${records.map(record => record.name).join(', ')}` : 'Add one on the Generate page'}`);
    return found;
  }

  return {
    personas, picture,
    // Two pages can be open, so a change made from an older list is refused instead of undoing the newer one.
    savePersonas({ revision, active, records }) {
      if (revision !== personas().revision) throw new Error('The personas were changed somewhere else. Reload the page first');
      const checked = records.map(checkedPersona);
      if (new Set(checked.map(({ name }) => name.toLowerCase())).size !== checked.length) throw new Error('Choose a different name.');
      const saved = { revision: revision + 1, active: checked.some(({ id }) => id === active) ? active : '', records: checked };
      mkdirSync(root, { recursive: true });
      writeFileSync(`${file}.new`, JSON.stringify(saved, null, 2));
      renameSync(`${file}.new`, file);
      return saved;
    },
    saveProject({ pictures = [], ...brief }) {
      if (!Array.isArray(pictures) || pictures.length > mostExamples) throw new Error(`Choose up to ${mostExamples} example pictures`);
      if (pictures.some(id => !existsSync(picture(id)))) throw new Error('An example picture is gone. Add it again');
      setProjectBrief(db, { ...brief, pictures });
      const used = new Set(db.prepare('SELECT pictures FROM project_briefs').all().flatMap(row => JSON.parse(row.pictures)));
      if (existsSync(root)) for (const name of readdirSync(root)) if (name.endsWith('.png') && !used.has(name.slice(0, -4))) rmSync(join(root, name));
      return projects(db);
    },
    addPicture(bytes) {
      const id = randomUUID();
      mkdirSync(root, { recursive: true });
      writeFileSync(picture(id), bytes);
      return id;
    },
    projectBrief: name => findProject(db, name).brief,
    // How a project's pictures look: its style, if it has one, and its examples.
    look(name) {
      const { style, pictures = [] } = findProject(db, name).brief ?? {};
      return { style, examples: pictures.map(picture) };
    },
    // The direction the Generate page would send for this request, for callers that only name a project or a persona.
    direct(medium, raw, { project, persona }) {
      const layers = [project && { layer: 'Project', id: project, ...findProject(db, project).brief }, persona && { layer: 'Persona', ...findPersona(persona) }]
        .filter(layer => layer?.revision)
        .map(({ layer, id, revision, general, cues }) => ({ layer, id, revision, text: cues[medium]?.trim() || general.trim() }))
        .filter(({ text }) => text);
      if (!layers.length) return undefined;
      return { medium, raw, effective: medium === 'Motion' ? [motionSentence(raw), ...layers.map(({ text }) => text)].join(', ')
        : [raw.trim(), ...layers.map(({ layer, text }) => `${layer === 'Project' ? 'Game' : 'Character'}: ${text}`)].join('\n'),
        resolver: 'medium-note-2', overridden: false, layers: layers.map(({ layer, id, revision }) => ({ layer, id, revision })) };
    },
  };
}
