// Each import step makes something from an asset's input: a render from its exported model, a label from its picture,
// a search vector from its text. asset_steps records which input and producer each result came from, so every asset
// has an explicit state per step:
//   none     the step doesn't apply (the asset has no input for it)
//   missing  the step hasn't run on it
//   stale    it ran on another input, or an older version of the step, so it runs again
//   failed   it ran on this input and failed; redo runs it again
//   done
// A changed file or an improved step (a new version) redoes only that work.
// A sound's own audio (cues and other composites have none); its file name is the hash of the audio.
const audio = `(SELECT m.value ->> '$.file' FROM json_each(a.media) m WHERE m.value ->> '$.role' = 'audio')`;

export const steps = {
  // Materials have no file of their own and render from their textures, so only a new version renders them again.
  render: { version: 'render-v1', input: `CASE WHEN a.kind = 'material' THEN a.path ELSE (SELECT group_concat(m.value ->> '$.file', ':')
    FROM json_each(a.media) m WHERE m.value ->> '$.role' IN ('model', 'animation')) END` },
  // Any lane's label counts, so switching lanes doesn't label everything again.
  label: { input: "nullif(a.previewKey, '')" },
  // The embedder's id is the version, given where vectors are made.
  // What a generated asset was asked to be says as much as a caption.
  embed: { input: "digest(a.name, a.caption, a.tags || coalesce(a.source ->> '$.generated.prompt', ''))" },
  // A CLAP2 vector of the audio, to find sounds that sound alike.
  similar: { version: 'clap2-large-audioxl-s1B', input: audio },
  // An Audio Flamingo Next caption of the audio, which becomes the sound's caption.
  listen: { version: 'af-next-captioner-v1', input: audio },
};

const quote = value => `'${value.replaceAll("'", "''")}'`;

// The state of one step for the asset in the query's `a`.
export function stateOf(step, version = steps[step].version) {
  const { input } = steps[step];
  return `(SELECT CASE WHEN ${input} IS NULL THEN 'none' WHEN s.asset IS NULL THEN 'missing'
    WHEN s.input IS NOT ${input}${version ? ` OR s.producer IS NOT ${quote(version)}` : ''} THEN 'stale'
    WHEN s.error IS NOT NULL THEN 'failed' ELSE 'done' END
    FROM (SELECT 1) LEFT JOIN asset_steps s ON s.asset = a.id AND s.step = ${quote(step)})`;
}

export const pending = (step, version) => `${stateOf(step, version)} IN ('missing', 'stale')`;
// Orders the latest redone pack first, then every pack that wasn't redone.
export const redoneFirst = pack => `coalesce((SELECT at FROM redone_packs WHERE pack = ${pack}), 0) DESC`;
export const inputOf = step => `${steps[step].input} AS input`;

export function initSteps(db) {
  // Packs whose step the user redid, so they go first instead of waiting behind packs with fewer steps left.
  db.exec('CREATE TABLE IF NOT EXISTS redone_packs (pack TEXT PRIMARY KEY, at INTEGER NOT NULL)');
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'asset_steps'").get()) return;
  db.exec(`CREATE TABLE asset_steps (asset INTEGER NOT NULL, step TEXT NOT NULL, input TEXT NOT NULL, producer TEXT NOT NULL,
    error TEXT, PRIMARY KEY(asset, step));
  -- Catalogs from before steps: results already made count as done.
  INSERT INTO asset_steps SELECT id, 'label', previewKey, analyzer, NULL FROM assets WHERE analyzer IS NOT NULL AND previewKey <> '';
  INSERT INTO asset_steps SELECT id, 'embed', digest(name, caption, tags), embedder, NULL FROM assets WHERE embedder IS NOT NULL;
  INSERT INTO asset_steps SELECT a.id, 'render', ${steps.render.input}, '${steps.render.version}', NULL FROM assets a
    WHERE EXISTS (SELECT 1 FROM json_each(a.media) WHERE value ->> '$.role' = 'render') AND ${steps.render.input} IS NOT NULL;`);
}

// How many of each pack's assets are in each state, per step, from one pass over the catalog.
export function packStepCounts(db, embedder) {
  const names = Object.keys(steps);
  const counts = {};
  for (const row of db.prepare(`SELECT pack, ${names.map(step => `"${step}"`).join(', ')}, count(*) AS n FROM (SELECT a.pack,
    ${names.map(step => `${stateOf(step, step === 'embed' ? embedder : undefined)} AS "${step}"`).join(', ')} FROM assets a)
    GROUP BY ${names.map((_, i) => i + 1).concat(names.length + 1).join(', ')}`).all()) {
    const pack = counts[row.pack] ??= Object.fromEntries(names.map(step => [step, {}]));
    for (const step of names) pack[step][row[step]] = (pack[step][row[step]] ?? 0) + row.n;
  }
  return counts;
}

// Each asset of a pack whose step failed, with the error.
export function packFailures(db, pack, embedder) {
  return Object.keys(steps).flatMap(step => db.prepare(`SELECT a.path, a.name, s.error FROM assets a JOIN asset_steps s
    ON s.asset = a.id AND s.step = ? WHERE a.pack = ? AND ${stateOf(step, step === 'embed' ? embedder : undefined)} = 'failed'
    ORDER BY a.name LIMIT 200`).all(step, pack).map(row => ({ step, ...row })));
}

// Records a result, or an error, for the input it was made from.
export function record(db, step, { id, input }, producer, error = null) {
  db.prepare('INSERT OR REPLACE INTO asset_steps VALUES (?, ?, ?, ?, ?)').run(id, step, input, producer, error);
}

// Forgets a step's results, so it runs again on every asset, or a pack's.
export function redo(db, step, pack = null) {
  if (!(step in steps)) throw new Error(`Unknown step ${step}; steps are ${Object.keys(steps).join(', ')}`);
  return db.prepare('DELETE FROM asset_steps WHERE step = ? AND asset IN (SELECT id FROM assets WHERE ? IS NULL OR pack = ?)')
    .run(step, pack, pack).changes;
}
