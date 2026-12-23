import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { motionSentence } from './direction.js';

// The Project and Persona briefs new assets start from, kept beside the catalog so that every browser and the CLI share
// them. A project also has the style its pictures are drawn in, and example pictures of how its assets look.
export const mostExamples = 3;
const uuid = /^[a-f0-9-]{36}$/;
const media = ['Prop', 'Character', 'Sound', 'Motion'];
const text = (name, value, most) => {
  if (typeof value !== 'string' || value.length > most) throw new Error(`${name} needs up to ${most} characters`);
  return value;
};

function checkedBrief(layer, { id, revision, name, general, cues, style, pictures }) {
  if (typeof id !== 'string' || !id || !Number.isSafeInteger(revision) || revision < 1 || !text('A name', name, 100).trim()) throw new Error('Invalid brief');
  return { id, revision, name: name.trim(), general: text('A note', general ?? '', 2000),
    cues: Object.fromEntries(media.filter(medium => cues?.[medium]).map(medium => [medium, text('A note', cues[medium], 2000)])),
    ...(layer === 'Project' && style?.trim() && { style: text('A style', style, 500).trim() }),
    ...(layer === 'Project' && pictures?.length && { pictures: checkedPictures(pictures) }) };
}

function checkedPictures(pictures) {
  if (!Array.isArray(pictures) || pictures.length > mostExamples || !pictures.every(id => uuid.test(id))) throw new Error(`Choose up to ${mostExamples} example pictures`);
  return pictures;
}

function checkedGroup(layer, { active, records }) {
  const checked = records.map(record => checkedBrief(layer, record));
  if (new Set(checked.map(({ name }) => name.toLowerCase())).size !== checked.length) throw new Error('Choose a different name.');
  return { active: checked.some(({ id }) => id === active) ? active : '', records: checked };
}

export function briefStore(root) {
  const file = join(root, 'briefs.json');
  const picture = id => join(root, `${uuid.test(id) ? id : ''}.png`);
  const list = () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8'))
    : { revision: 0, Project: { active: '', records: [] }, Persona: { active: '', records: [] } };

  function find(layer, name) {
    const { records } = list()[layer];
    const found = records.find(({ id }) => id === name) ?? records.find(record => record.name.toLowerCase() === name.toLowerCase());
    if (!found) throw new Error(`No ${layer.toLowerCase()} named ${name}. ${records.length ? `There are: ${records.map(record => record.name).join(', ')}` : 'Add one on the Generate page'}`);
    return found;
  }

  return {
    list, picture,
    // Two pages can be open, so a change made from an older list is refused instead of undoing the newer one.
    save({ revision, Project, Persona }) {
      if (revision !== list().revision) throw new Error('The briefs were changed somewhere else. Reload the page first');
      const library = { revision: revision + 1, Project: checkedGroup('Project', Project), Persona: checkedGroup('Persona', Persona) };
      const used = new Set(library.Project.records.flatMap(({ pictures = [] }) => pictures));
      if ([...used].some(id => !existsSync(picture(id)))) throw new Error('An example picture is gone. Add it again');
      mkdirSync(root, { recursive: true });
      writeFileSync(`${file}.new`, JSON.stringify(library, null, 2));
      renameSync(`${file}.new`, file);
      for (const name of readdirSync(root)) if (name.endsWith('.png') && !used.has(name.slice(0, -4))) rmSync(join(root, name));
      return library;
    },
    addPicture(bytes) {
      const id = randomUUID();
      mkdirSync(root, { recursive: true });
      writeFileSync(picture(id), bytes);
      return id;
    },
    // How a project's pictures look: its style, if it has one, and its examples.
    look(name) {
      const { style, pictures = [] } = find('Project', name);
      return { style, examples: pictures.map(picture) };
    },
    // The direction the Generate page would send for this request, for callers that only name the briefs.
    direct(medium, raw, { project, persona }) {
      const layers = [['Project', project], ['Persona', persona]].filter(([, name]) => name)
        .map(([layer, name]) => ({ layer, ...find(layer, name) }))
        .map(({ layer, id, revision, general, cues }) => ({ layer, id, revision, text: cues[medium]?.trim() || general.trim() }))
        .filter(({ text }) => text);
      if (!layers.length) return undefined;
      const cues = layers.map(({ text }) => text);
      return { medium, raw, effective: medium === 'Motion' ? [motionSentence(raw), ...cues].join(', ') : [raw.trim(), ...cues].join('\n'),
        resolver: 'medium-note-1', overridden: false, layers: layers.map(({ layer, id, revision }) => ({ layer, id, revision })) };
    },
  };
}
