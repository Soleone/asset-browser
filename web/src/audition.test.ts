import { AnimationClip, Bone, VectorKeyframeTrack } from "three";
import { expect, test } from "vite-plus/test";
import { FPS, bestSwitch, canAudition, plan, readMotion } from "@/audition";
import { inOrder } from "@/clips";

function legs() {
  const named = (name: string, parent?: Bone) => {
    const bone = new Bone();
    bone.name = name;
    parent?.add(bone);
    return bone;
  };
  const root = named("root");
  const pelvis = named("pelvis", root);
  for (const side of ["l", "r"])
    ["thigh", "calf", "foot", "ball"].reduce(
      (above, bone) => named(`${bone}_${side}`, above),
      pelvis,
    );
  return root;
}
/** Feet as z per frame, the body staying in place unless root says otherwise. */
const clip = (left: number[], right: number[], root?: number[]) => {
  const track = (bone: string, z: number[]) =>
    new VectorKeyframeTrack(
      `${bone}.position`,
      z.map((_, i) => i / FPS),
      z.flatMap((value) => [0, 0, value]),
    );
  return new AnimationClip("clip", (left.length - 1) / FPS, [
    track("ball_l", left),
    track("ball_r", right),
    ...(root ? [track("root", root)] : []),
  ]);
};
const frames = (count: number, z: (i: number) => number) =>
  Array.from({ length: count + 1 }, (_, i) => z(i));
// One foot goes back 4 cm a frame for 15 frames while the other swings forward, then they trade.
const pace = (i: number) => {
  const at = i % 30;
  return at <= 15 ? 0.3 - 0.04 * at : -0.3 + 0.04 * (at - 15);
};
const walk = readMotion(
  legs(),
  clip(
    frames(30, pace),
    frames(30, (i) => pace(i + 15)),
  ),
);
const idle = readMotion(
  legs(),
  clip(
    frames(20, () => 0),
    frames(20, () => 0),
  ),
);

test("preview.audition: a walk in place says how fast it goes, standing says zero", () => {
  expect(walk.speed).toBeCloseTo(0.04 * FPS, 2);
  expect(walk.loops).toBe(true);
  expect(idle.speed).toBe(0);
});

test("preview.audition: clips switch where their feet agree", () => {
  const late = readMotion(
    legs(),
    clip(
      frames(30, (i) => pace(i + 8)),
      frames(30, (i) => pace(i + 23)),
    ),
  );
  const { exit, enter, slide } = bestSwitch(walk, late);
  expect(slide).toBeLessThan(0.001);
  expect((enter + 8 - exit + 60) % 30).toBe(0);
});

test("preview.audition: a clip that doesn't loop plays from its start to its end once", () => {
  const stop = readMotion(
    legs(),
    clip(
      frames(60, (i) => (i < 30 ? pace(i) : 0)),
      frames(60, () => 0.2),
      frames(60, (i) => Math.min(i, 30) * 0.04),
    ),
  );
  expect(stop).toMatchObject({ loops: false, speed: 0 });
  const { cues, travel } = plan([walk, stop]);
  const played = cues.filter((cue) => cue.step === 1 && !cue.next).map((cue) => cue.frame);
  expect(played).toEqual(Array.from(played, (_, i) => played[0] + i));
  expect(played[0]).toBeLessThanOrEqual(26);
  expect(played.at(-1)).toBeGreaterThan(45);
  expect(travel.z).toBeGreaterThan(1);
});

test("preview.audition: only a body with both legs can play", () => {
  expect(canAudition(legs())).toBe(true);
  expect(canAudition(new Bone())).toBe(false);
});

test("preview.audition: roles without a clip are left out and none plays twice in a row", () => {
  const roles = (chosen: Parameters<typeof inOrder>[0]) => inOrder(chosen).map(({ role }) => role);
  expect(roles({ Idle: "i", Walk: "w", Run: "r", Stop: "s" })).toEqual([
    "Idle",
    "Walk",
    "Run",
    "Walk",
    "Stop",
  ]);
  expect(roles({ Idle: "i", Walk: "w" })).toEqual(["Idle", "Walk"]);
  expect(roles({ Walk: "w", Run: "r" })).toEqual(["Run", "Walk"]);
  expect(roles({ Walk: "w" })).toEqual(["Walk"]);
  expect(roles({})).toEqual([]);
});
