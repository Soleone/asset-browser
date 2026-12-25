import { judgeGlow, judgeMesh, judgePictures } from './checks.js';
import { wanted } from './drafts.js';
import { meshModels } from './generation-models.js';

// How often a design is tried before it is left for the user: rounds of pictures, meshes from one picture, meshes in all.
const most = { rounds: 3, meshesPerPicture: 2, meshes: 4 };
// How strongly things glow until someone changes it.
export const glowStrength = 3;

const picked = (draft, step) => draft.takes[step].find(take => take.id === draft.pick[step]);

// Takes one design from its description to a game mesh that passed its check, and into the pack if there is one. The
// draft is on the server; find, post, run and draw work on it from there or from the CLI. What to do next follows from
// its takes and their reviews alone, so an interrupted run goes on where it was. item.approved is a picture the user
// chose, which is neither checked nor replaced. With item.pictureOnly it ends at a picture that passed.
export async function buildUntilGood(item, kind, { find, post, run, draw, picture, decide, pack }) {
  // Every mesh has main colors of its own, so which of them glow is chosen again after each build.
  const build = async (draft, step) => {
    if (item.glows) await post({ action: 'set', id: draft.id, glow: { strength: glowStrength } });
    await run(draft, { action: 'run', step, auto: true });
  };
  const review = (draft, take, ok, reason, colors) => post({ action: 'review', id: draft.id, take: take.id, ok, reason: reason.slice(0, 2000), colors });
  for (;;) {
    const draft = await find(item.draft);
    if (!draft || draft.error?.step === 'image') { await draw(item); continue; }
    // A picture drawn from another wording is still of this design.
    if (draft.prompt !== item.prompt) {
      await post({ action: 'set', id: draft.id, prompt: item.prompt });
      draft.prompt = item.prompt;
    }
    const [image, mesh, finish] = ['image', 'mesh', 'finish'].map(step => picked(draft, step));
    if (draft.error?.step === 'finish') {
      // what the worker logged follows below the reason
      await review(draft, mesh, false, draft.error.message.split('\n')[0]);
      continue;
    }
    const { glow } = draft.settings;
    if (finish && !finish.review && glow && !glow.colors && finish.palette) {
      const colors = await judgeGlow(decide('glow'), { kind, prompt: wanted(draft) }, await picture(draft, image), await picture(draft, finish), finish.palette);
      await post({ action: 'set', id: draft.id, glow: colors.length ? { strength: glow.strength, colors } : null });
      continue;
    }
    if (finish && !finish.review && (glow?.colors ?? []).join() !== (finish.glow?.colors ?? []).join()) { await run(draft, { action: 'run', step: 'finish' }); continue; }
    if (finish && !finish.review) {
      const { usable, reason, colors } = await judgeMesh(decide('mesh'), { kind, prompt: wanted(draft) }, await picture(draft, image), await picture(draft, finish));
      console.error(`${usable ? 'Passed' : 'Rejected'}: ${reason}`);
      await review(draft, finish, usable, reason, colors);
      continue;
    }
    if (finish?.review.ok) {
      const saved = draft.saved.find(({ take }) => take === finish.id);
      if (saved || !pack) return saved;
      await run(draft, { action: 'save', pack });
      continue;
    }
    if (item.pictureOnly && image?.review?.ok) return;
    const rejected = finish?.review ?? mesh?.review;
    if ((image?.review?.ok || (image && image.id === item.approved)) && !rejected) { await build(draft); continue; }
    // One build can try a few meshes and go on with the best, so only those that went on count. What the user wants fixed
    // starts a new attempt.
    const cutoutOf = new Map(draft.takes.cutout.map(({ id, from }) => [id, from]));
    const failed = draft.takes.mesh.filter(take => take.review || draft.takes.finish.some(({ from, review }) => from === take.id && review && !review.fix));
    const failedFrom = take => failed.filter(({ from }) => cutoutOf.get(from) === take.id).length;
    if (failed.length >= most.meshes) throw new Error(`No mesh passed the check. The last one: ${rejected?.reason}`);
    if (rejected && failedFrom(image) < most.meshesPerPicture) {
      // Most of what is wrong with a prop is on the side the picture doesn't show, such as a second lock, and comes back
      // with every seed. So the next mesh is shown the back as well.
      const { back, meshModel } = draft.settings;
      const turned = kind === 'prop' && !back && !draft.skinOf && meshModels[meshModel].back;
      if (turned) await post({ action: 'set', id: draft.id, back: true });
      await build(draft, turned ? 'cutout' : 'mesh');
      continue;
    }
    if (item.approved) throw new Error(`No mesh of this picture passed the check. The last one: ${rejected?.reason}`);
    const fresh = draft.takes.image.filter(take => !take.review);
    if (fresh.length) {
      const { verdicts, pick, redraw, glows } = await judgePictures(decide('picture'), { kind, prompt: wanted(draft), build: draft.settings.build }, await Promise.all(fresh.map(take => picture(draft, take))));
      item.redraw = redraw;
      if (glows && draft.settings.glow === undefined) item.glows = true;
      // The best one is picked first, so an interruption between the reviews doesn't lose the choice.
      if (pick >= 0) await post({ action: 'pick', id: draft.id, step: 'image', take: fresh[pick].id });
      for (const [i, { usable, reason }] of verdicts.entries()) await review(draft, fresh[i], usable, reason);
      continue;
    }
    const untried = draft.takes.image.find(take => take.review.ok && !failedFrom(take));
    if (untried) { await post({ action: 'pick', id: draft.id, step: 'image', take: untried.id }); continue; }
    if (item.rounds >= most.rounds) throw new Error(rejected ? `No mesh passed the check. The last one: ${rejected.reason}` : `No picture passed the check. The last one: ${draft.takes.image.at(-1)?.review.reason}`);
    await draw(item);
  }
}
