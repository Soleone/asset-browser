import { AnimationClip, QuaternionKeyframeTrack, VectorKeyframeTrack } from "three";
import { expect, test } from "vite-plus/test";
import { fitClip, inView, onTheSpot } from "@/viewers/fit-clip";

const file = (nodes: Record<string, number[]>) => ({
  parser: {
    json: { nodes: Object.entries(nodes).map(([name, translation]) => ({ name, translation })) },
  },
});
const bones = { spine_01: [0, 1, 0], upperarm_l: [1, 0, 0], thigh_l: [0, -1, 0] };
const position = (bone: string, ...values: number[]) =>
  new VectorKeyframeTrack(`${bone}.position`, [0, 1], values);
const clip = new AnimationClip("walk", 1, [
  position("root", 0, 0, 0, 0, 0, 2),
  position("pelvis", 0, 1, 0, 0, 0.5, 0),
  position("upperarm_l", 1, 0, 0, 1, 0, 0),
  position("weapon_l", 3, 0, 0, 3, 0, 0),
  position("head", 0, 0, 0, 0, 1, 0),
  new QuaternionKeyframeTrack("upperarm_l.quaternion", [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
]);

test("preview.lengths: a body keeps its lengths and its hips move by its own height", () => {
  const fitted = fitClip(
    clip,
    file({ pelvis: [0, 1, 0], ...bones }),
    file({ pelvis: [0, 2, 0], ...bones }),
  );
  // The arm's fixed offset goes. A bone the clip moves, a held weapon and the travel stay.
  expect(fitted.tracks.map(({ name }) => name)).toEqual([
    "root.position",
    "pelvis.position",
    "weapon_l.position",
    "head.position",
    "upperarm_l.quaternion",
  ]);
  expect([...fitted.tracks[1].values]).toEqual([0, 2, 0, 0, 1, 0]);
  expect([...clip.tracks[1].values]).toEqual([0, 1, 0, 0, 0.5, 0]);
});

test("preview.lengths: other skeletons play their clips unchanged", () => {
  expect(fitClip(clip, file({ pelvis: [0, 1, 0] }), file({ pelvis: [0, 2, 0], ...bones }))).toBe(
    clip,
  );
});

test("preview.loop: a loop plays on the spot, any other clip travels", () => {
  const turn = (...end: number[]) =>
    new AnimationClip("walk", 1, [
      position("root", 0, 0, 0, 0, 0, 2),
      new QuaternionKeyframeTrack("thigh_l.quaternion", [0, 1], [0, 0, 0, 1, ...end]),
    ]);
  const names = (clip: AnimationClip) => clip.tracks.map(({ name }) => name);
  expect(names(onTheSpot(turn(0, 0, 0, -1)))).toEqual(["thigh_l.quaternion"]);
  expect(names(onTheSpot(turn(1, 0, 0, 0)))).toEqual(["root.position", "thigh_l.quaternion"]);
});

test("preview.follow: a clip that travels stays in the picture and keeps its height", () => {
  const jump = new AnimationClip("jump", 1, [
    position("root", 1, 0, 0, 3, 0.5, 2),
    new QuaternionKeyframeTrack("thigh_l.quaternion", [0, 1], [0, 0, 0, 1, 1, 0, 0, 0]),
  ]);
  expect([...inView(jump).tracks[0].values]).toEqual([1, 0, 0, 1, 0.5, 0]);
  expect([...jump.tracks[0].values]).toEqual([1, 0, 0, 3, 0.5, 2]);
});
