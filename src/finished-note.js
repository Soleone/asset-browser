const name = prompt => prompt.split(':')[0].slice(0, 60);
const outcome = ({ state, pack }) => state === 'failed' ? 'failed' : pack ? 'saved' : 'ready';
const words = { saved: 'saved to a pack', ready: 'ready to look at', failed: 'failed' };

/** What to tell someone who looked away while these jobs ran. */
export function finishedNote(jobs) {
  if (jobs.length === 1) {
    const says = words[outcome(jobs[0])];
    return { title: name(jobs[0].prompt), body: `${says[0].toUpperCase()}${says.slice(1)}.` };
  }
  const counts = Object.entries(words).map(([kind, says]) => [jobs.filter(job => outcome(job) === kind).length, says]).filter(([count]) => count);
  return { title: `${jobs.length} generation jobs are done`, body: `${counts.map(([count, says]) => `${count} ${says}`).join(', ')}.` };
}
