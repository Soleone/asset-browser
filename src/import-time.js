const paceAfter = 20_000;
// What the worker calls the step that takes most of an export.
const assetsStep = 'exporting assets';

// Notes how far a pack's step is when its detail counts, like "120 of 500 files". A new step or another total starts over.
function countProgress(pack, step, detail, now) {
  const [, finished, total] = /^(\d+) of (\d+)/.exec(detail ?? '')?.map(Number) ?? [];
  if (!total) { pack.counted = undefined; return; }
  if (pack.step !== step || pack.counted?.total !== total) pack.counted = { first: finished, since: now, total };
  Object.assign(pack.counted, { finished, at: now });
}

// Takes in a pack's new step, with what it says about the time left.
export function followPack(pack, step, detail, now) {
  countProgress(pack, step, detail, now);
  if (step === 'downloaded') Object.assign(pack, { downloadedAt: now, contents: { ...pack.contents, bytes: parseFloat(detail) * 1e9 } });
  if (step === assetsStep) pack.assetsDone = false;
  else if (pack.step === assetsStep) pack.assetsDone = true;
  if (pack.step !== step) pack.phaseStarted = now;
  Object.assign(pack, { step, detail });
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

// The milliseconds an editor still needs for its pack: at the assets' own pace once they have one, before that by what
// was downloaded, and first by what is known of the pack. What follows the assets takes seconds.
export function packLeft(pack, estimate, now) {
  if (pack.assetsDone) return 0;
  const pace = pack.step === assetsStep && stepLeft(pack, now);
  if (pace) return pace;
  const [time, since] = pack.downloadedAt ? ['exportSeconds', pack.downloadedAt] : ['seconds', pack.started];
  const usual = estimate(time, pack.contents);
  return usual && Math.max(0, usual * 1000 - (now - since));
}

// The milliseconds the editors need for packs that each take one of these, at least the longest as only one editor
// works on a pack. Unknown when that of any pack is.
export function packsLeft(packs, editors) {
  if (packs.includes(undefined)) return null;
  return Math.max(0, ...packs, packs.reduce((sum, left) => sum + left, 0) / editors) || null;
}
