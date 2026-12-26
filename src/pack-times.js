import { existsSync, readFileSync } from 'node:fs';
import { kinds } from './catalog.js';

const recent = 60;
// Fewer packs say too little about what each kind of asset takes.
const enough = 15;
export const contentsOf = row => ({ bytes: row.estimatedBytes || undefined, kinds: row.kinds ? JSON.parse(row.kinds) : undefined });
const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;

// How long an editor had each pack: seconds from its start to the end of the export, and exportSeconds from the end of
// the download. What a pack holds is kept in fab_queue, as of its last import.
export function initPackTimes(db) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'pack_times'").get()) return;
  db.exec('CREATE TABLE pack_times (id INTEGER PRIMARY KEY, pack TEXT NOT NULL, seconds REAL NOT NULL, exportSeconds REAL NOT NULL)');
  const log = `${db.location()}.queue.log`;
  if (existsSync(log)) for (const time of loggedTimes(db, readFileSync(log, 'utf8'))) logPackTime(db, time);
}

export function logPackTime(db, { pack, seconds, exportSeconds }) {
  db.prepare('INSERT INTO pack_times (pack, seconds, exportSeconds) VALUES (?, ?, ?)').run(pack, seconds, exportSeconds);
}

// The times of packs imported before they were kept, from the import's log. An export's line doesn't name its pack, so
// it goes by the number of assets among those that ended while the pack was worked on. One without any went on from an
// earlier try.
function loggedTimes(db, log) {
  const packs = new Map(db.prepare('SELECT id, title, kinds FROM fab_queue WHERE kinds IS NOT NULL').all()
    .map(({ id, title, kinds }) => [title, { id, assets: Object.values(JSON.parse(kinds)).reduce((sum, n) => sum + n, 0) }]));
  const exports = [];
  const began = new Map();
  const cataloged = new Map();
  const times = [];
  for (const line of log.split('\n')) {
    const text = line.replace(/^\S+ \S+: \d\d:\d\d /, '');
    const [, assets, exportSeconds] = /^exported (\d+) assets and \d+ previews in (\d+)s/.exec(text) ?? [];
    if (assets) exports.push({ assets: Number(assets), exportSeconds: Number(exportSeconds) });
    const [, starting] = /^staging (.*) \(-?\d+ packs left\)$/.exec(text) ?? [];
    if (starting) began.set(starting, exports.length);
    const [, step, title, minutes, rest] = /^(imported|staged) (.*) in (\d+)m(\d+)s/.exec(text) ?? [];
    const took = Number(minutes) * 60 + Number(rest);
    if (step === 'imported') cataloged.set(title, took);
    if (step !== 'staged' || !packs.has(title) || !cataloged.has(title)) continue;
    const { id, assets: held } = packs.get(title);
    const seconds = took - cataloged.get(title);
    const at = exports.findIndex((done, i) => i >= began.get(title) && done?.assets === held && done.exportSeconds <= seconds);
    if (at < 0) continue;
    times.push({ pack: id, seconds, exportSeconds: exports[at].exportSeconds });
    exports[at] = undefined;
  }
  return times;
}

// Estimates a pack's seconds or exportSeconds from the latest packs, by its size and its assets of each kind as far as
// they are known. A pack nothing is known about takes the average, and none is given before three.
export function packEstimates(db) {
  const known = db.prepare(`SELECT t.seconds, t.exportSeconds, q.estimatedBytes, q.kinds FROM pack_times t
    JOIN fab_queue q ON q.id = t.pack ORDER BY t.id DESC LIMIT ?`).all(recent).map(row => ({ ...row, ...contentsOf(row) }));
  const usual = time => known.length < 3 ? undefined : average(known.slice(0, 20).map(row => row[time]));
  const fits = new Map();
  function fitted(time, byKind) {
    const key = `${time} ${byKind}`;
    if (!fits.has(key)) {
      const packs = known.filter(row => row.bytes && row.kinds);
      const features = pack => [1, pack.bytes / 1e9, ...(byKind ? kinds.map(kind => pack.kinds[kind] ?? 0) : [])];
      fits.set(key, packs.length < enough ? null : fit(packs.map(features), packs.map(row => row[time]), features));
    }
    return fits.get(key);
  }
  return (time, contents) => contents.bytes && fitted(time, Boolean(contents.kinds))?.(contents) || usual(time);
}

// Least squares where no part can take less than no time. A big pack is off by more seconds than a small one, so each
// counts less the longer it should take, and the fit is scaled so all packs together take what they took.
function fit(rows, times, features) {
  const parts = rows[0].map(() => 0);
  const total = row => Math.max(30, row.reduce((sum, value, i) => sum + value * parts[i], 0));
  let expected = times.map(() => average(times));
  for (let round = 0; round < 4; round++) {
    const weights = expected.map(value => value ** -1.5);
    const product = (a, b) => rows.reduce((sum, row, i) => sum + weights[i] * a(row, i) * b(row, i), 0);
    const each = parts.map((_, a) => parts.map((_, b) => product(row => row[a], row => row[b])));
    const wanted = parts.map((_, a) => product(row => row[a], (_, i) => times[i]));
    for (let pass = 0; pass < 80; pass++) {
      for (const a of parts.keys()) {
        if (!each[a][a]) continue;
        const others = parts.reduce((sum, part, b) => b === a ? sum : sum + each[a][b] * part, 0);
        parts[a] = Math.max(0, (wanted[a] - others) / each[a][a]);
      }
    }
    expected = rows.map(total);
  }
  const scale = average(times) / average(expected);
  return pack => scale * total(features(pack));
}
