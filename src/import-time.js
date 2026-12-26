const paceAfter = 20_000;

// Notes how far a pack's step is when its detail counts, like "120 of 500 files". A new step or another total starts over.
export function countProgress(pack, step, detail, now) {
  const [, finished, total] = /^(\d+) of (\d+)/.exec(detail ?? '')?.map(Number) ?? [];
  if (!total) { pack.counted = undefined; return; }
  if (pack.step !== step || pack.counted?.total !== total) pack.counted = { first: finished, since: now, total };
  Object.assign(pack.counted, { finished, at: now });
}

// The milliseconds a counting step still needs at its own pace since it was first seen, as an export can go on from
// where an earlier one stopped. Unknown until it has a pace, and once it takes longer than that.
export function stepLeft({ counted }, now) {
  if (!counted) return undefined;
  const { first, since, finished, at, total } = counted;
  if (finished === first || at - since < paceAfter) return undefined;
  const left = (at - since) / (finished - first) * (total - finished) - (now - at);
  return left > 0 ? left : undefined;
}

// The milliseconds the editors need for the packs that wait and those they have, each started at one of the times given.
export function packsLeft({ waiting, started, editors, usual }, now) {
  if (usual === undefined) return null;
  const work = waiting * usual + started.reduce((sum, at) => sum + Math.max(0, usual - (now - at)), 0);
  return work ? work / Math.min(editors, waiting + started.length) : null;
}
