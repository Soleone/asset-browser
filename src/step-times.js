const kept = 1000;
const recent = 20;

// How long the steps of generation jobs and imports took on this machine. Steps with the same name are comparable, like
// "image flux3" or "mesh trellis2 standard".
export function stepTimes(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS step_times (id INTEGER PRIMARY KEY, step TEXT NOT NULL, seconds REAL NOT NULL);
    CREATE INDEX IF NOT EXISTS step_times_step ON step_times (step, id)`);
  const latest = step => db.prepare('SELECT seconds FROM step_times WHERE step = ? ORDER BY id DESC LIMIT ?').all(step, recent)
    .map(({ seconds }) => seconds);
  // The middle of the latest ones, since one stuck run would distort an average and old runs say little after an update.
  function usual(step) {
    const times = latest(step).sort((a, b) => a - b);
    return times[Math.floor(times.length / 2)];
  }
  return {
    usual,
    // For adding up many things of very different sizes, such as packs: a few big ones take most of the time, which the
    // middle leaves out. Unknown before there are three.
    average(step) {
      const times = latest(step);
      return times.length < 3 ? undefined : times.reduce((sum, seconds) => sum + seconds, 0) / times.length;
    },
    log(step, seconds) {
      db.prepare('INSERT INTO step_times (step, seconds) VALUES (?, ?)').run(step, seconds);
      db.prepare('DELETE FROM step_times WHERE step = ? AND id <= (SELECT id FROM step_times WHERE step = ? ORDER BY id DESC LIMIT 1 OFFSET ?)')
        .run(step, step, kept);
    },
    loads: () => Object.fromEntries(db.prepare("SELECT DISTINCT step FROM step_times WHERE step LIKE 'load %'").all()
      .map(({ step }) => [step.slice(5), usual(step)])),
  };
}
