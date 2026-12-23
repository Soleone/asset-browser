import { AnimationClip, Bone, VectorKeyframeTrack } from "three";
import { expect, test } from "vite-plus/test";
import { FPS, bestSwitch, canAudition, plan, readMotion, remarks } from "@/audition";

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
/** Feet as z per frame, or as x for a sidestep, the body staying in place unless root says otherwise. */
const clip = (left: number[], right: number[], root?: number[], sideways = false) => {
  const track = (bone: string, z: number[]) =>
    new VectorKeyframeTrack(
      `${bone}.position`,
      z.map((_, i) => i / FPS),
      z.flatMap((value) => (sideways ? [value, 0, 0] : [0, 0, value])),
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
  expect(walk.velocity.z).toBeCloseTo(0.04 * FPS, 2);
  expect(walk.loops).toBe(true);
  expect(idle.velocity.length()).toBe(0);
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
  expect(stop.loops).toBe(false);
  expect(stop.drift.length()).toBe(0);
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

const sidestep = (pace: (i: number) => number) =>
  readMotion(
    legs(),
    clip(
      frames(30, pace),
      frames(30, (i) => pace(i + 15)),
      undefined,
      true,
    ),
  );

test("preview.audition: a sidestep moves the floor sideways and a step back moves it forward", () => {
  expect(plan([sidestep(pace)]).travel.x).toBeGreaterThan(1);
  expect(plan([sidestep(pace)]).travel.z).toBeCloseTo(0);
  const back = clip(
    frames(30, (i) => -pace(i)),
    frames(30, (i) => -pace(i + 15)),
  );
  expect(plan([readMotion(legs(), back)]).travel.z).toBeLessThan(-1);
});

test("preview.audition: a clip that is a single pose is held", () => {
  const pose = readMotion(legs(), clip([0], [0]));
  expect(plan([idle, pose]).cues.some((cue) => cue.step === 1 && !cue.next)).toBe(true);
});

test("preview.remarks: a wrong way, a loop that jumps, sides at two speeds and an action away from the idle are named", () => {
  const jumps = readMotion(
    legs(),
    clip(
      frames(20, (i) => i * 0.02),
      frames(20, () => 0),
    ),
  );
  const reach = readMotion(
    legs(),
    clip(
      frames(20, (i) => i * 0.03),
      frames(20, () => 0),
    ),
  );
  const hurried = readMotion(
    legs(),
    clip(
      frames(30, pace),
      frames(30, (i) => pace(i + 15)),
      frames(30, (i) => i * 0.08),
    ),
  );
  expect(
    remarks(
      new Map([
        ["Idle", idle],
        ["Walk back", jumps],
        ["Run back", walk],
        ["Walk left", sidestep(pace)],
        ["Walk right", sidestep((i) => -pace(i) / 2)],
        ["Stop", jumps],
        ["Crouch walk", hurried],
        ["Open door", reach],
        ["Land", reach],
        ["Jump", reach],
      ]),
    ),
  ).toEqual([
    "Walk back doesn't loop.",
    "Run back goes forward.",
    "Walk left goes 1.2 m/s, right 0.6.",
    "Crouch walk travels 2.4 m/s, its feet step 1.2.",
    "Open door ends 60 cm away from the idle.",
    "Land ends 60 cm away from the idle.",
  ]);
});
