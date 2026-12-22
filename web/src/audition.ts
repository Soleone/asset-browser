import {
  AnimationMixer,
  type AnimationClip,
  type Bone,
  LoopOnce,
  type Object3D,
  Quaternion,
  Vector3,
} from "three";

/** Plays clips one after another on a character, switching where the feet slide least. Ground is x and z, facing +z. */
export const FPS = 30;
const BLEND = 6;
const HOLD = 1.5 * FPS;
/** Frames tried on each side of a switch, spread over the clip. */
const TRIES = 40;
const LEGS = ["l", "r"].map((side) => ["thigh", "calf", "foot", "ball"].map((b) => `${b}_${side}`));

type Joint = { at: Vector3; turn: Quaternion };
type Frame = { root: Vector3; pelvis: Joint; legs: Joint[][] };
/** speed: how fast the feet say the body moves, in m/s, when the clip itself stays in place. */
export type Motion = { frames: Frame[]; loops: boolean; speed: number };
/** slide: how far the steadier foot slips during the switch, in meters. */
export type Switch = { exit: number; enter: number; slide: number };
/** One moment of the whole sequence: a frame of one step's clip, and of the next one's while they blend. */
export type Cue = {
  step: number;
  frame: number;
  next?: { step: number; frame: number; weight: number };
  root: Vector3;
};

export const canAudition = (body: Object3D) =>
  ["root", "pelvis", ...LEGS.flat()].every((name) => body.getObjectByName(name));

/** Reads a clip as it plays on this body, which is left as it was. */
export function readMotion(body: Object3D, clip: AnimationClip): Motion {
  const joint = (name: string) => body.getObjectByName(name) as Bone;
  const pose = (name: string): Joint => ({
    at: joint(name).position.clone(),
    turn: joint(name).quaternion.clone(),
  });
  const marks = ["head", "hand_l", "hand_r", "ball_l", "ball_r"].flatMap(
    (name) => body.getObjectByName(name) ?? [],
  );
  const mixer = new AnimationMixer(body);
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
  action.clampWhenFinished = true;
  const count = Math.round(clip.duration * FPS) + 1;
  const frames: Frame[] = [];
  const ends: Vector3[][] = [];
  for (let i = 0; i < count; i++) {
    mixer.setTime(Math.min(i / FPS, clip.duration));
    frames.push({
      root: joint("root").position.clone(),
      pelvis: pose("pelvis"),
      legs: LEGS.map((leg) => leg.map(pose)),
    });
    if (i === 0 || i === count - 1) {
      body.updateMatrixWorld(true);
      const root = joint("root").getWorldPosition(new Vector3());
      ends.push(marks.map((mark) => mark.getWorldPosition(new Vector3()).sub(root)));
    }
  }
  mixer.stopAllAction();
  const loops = ends[0].every((mark, i) => mark.distanceTo(ends.at(-1)![i]) < 0.05);
  const travels = ground(frames.at(-1)!.root, frames[0].root) > 0.05;
  return { frames, loops, speed: travels ? 0 : groundSpeed(frames) };
}

const ground = (a: Vector3, b: Vector3) => Math.hypot(a.x - b.x, a.z - b.z);

/** Both feet under the root, with the pose blended from one frame toward another. */
function feet(from: Frame, to: Frame, weight: number) {
  const blend = (a: Joint, b: Joint): Joint => ({
    at: a.at.clone().lerp(b.at, weight),
    turn: a.turn.clone().slerp(b.turn, weight),
  });
  return from.legs.map((leg, side) => {
    const { at, turn } = blend(from.pelvis, to.pelvis);
    leg.forEach((bone, i) => {
      const next = blend(bone, to.legs[side][i]);
      at.add(next.at.applyQuaternion(turn));
      turn.multiply(next.turn);
    });
    return at;
  });
}

// A planted foot goes back as fast as the body goes forward. In a run both feet are off the ground much of the time, so
// only the steadiest third of the frames counts.
function groundSpeed(frames: Frame[]) {
  const places = frames.map((frame) => feet(frame, frame, 0));
  let best = { speed: 0, slip: Infinity };
  for (let speed = 0; speed <= 8; speed += 0.02) {
    const slips = places
      .slice(1)
      .map((now, i) =>
        Math.min(
          ...now.map((foot, side) =>
            Math.hypot(foot.x - places[i][side].x, foot.z - places[i][side].z + speed / FPS),
          ),
        ),
      )
      .sort((a, b) => a - b);
    const slip = slips[Math.floor(slips.length / 3)];
    if (slip < best.slip) best = { speed, slip };
  }
  return best.speed;
}

const last = ({ frames }: Motion) => frames.length - 1;
/** A frame within the clip: a loop starts over, anything else stays at its end. */
const within = (motion: Motion, frame: number) =>
  motion.loops ? frame % last(motion) : Math.min(frame, last(motion));
const ease = (i: number) => (i / BLEND) ** 2 * (3 - (2 * i) / BLEND);

function step(motion: Motion, frame: number) {
  const at = within(motion, frame);
  if (at === last(motion)) return new Vector3();
  const { x, z } = motion.frames[at + 1].root;
  const { root } = motion.frames[at];
  return new Vector3(x - root.x, 0, z - root.z + motion.speed / FPS);
}

function slide(a: Motion, exit: number, b: Motion, enter: number) {
  const root = new Vector3();
  let before: Vector3[] | undefined;
  let total = 0;
  for (let i = 0; i <= BLEND; i++) {
    const from = a.frames[within(a, exit + i)];
    const now = feet(from, b.frames[within(b, enter + i)], ease(i)).map((foot) => foot.add(root));
    if (before) total += Math.min(...now.map((foot, side) => ground(foot, before![side])));
    before = now;
    root.add(step(a, exit + i).lerp(step(b, enter + i), ease(i)));
  }
  return total;
}

const spread = (from: number, to: number) => {
  const every = Math.max(1, Math.ceil((to - from) / TRIES));
  return Array.from({ length: Math.floor((to - from) / every) + 1 }, (_, i) => from + i * every);
};

/** A loop can be left and entered anywhere. Anything else plays from its first third to its end. */
export function bestSwitch(a: Motion, b: Motion): Switch {
  const exits = a.loops
    ? spread(0, last(a) - 1)
    : spread(Math.max(0, last(a) - 2 * BLEND), Math.max(0, last(a) - BLEND));
  const enters = b.loops ? spread(0, last(b) - 1) : spread(0, Math.floor(last(b) / 3));
  let best: Switch = { exit: exits[0], enter: enters[0], slide: Infinity };
  for (const exit of exits)
    for (const enter of enters) {
      const found = slide(a, exit, b, enter);
      if (found < best.slide) best = { exit, enter, slide: found };
    }
  return best;
}

/** The steps in order and back to the first. switches[i] leads from step i to the one after it. */
export function plan(steps: Motion[]) {
  const cues: Cue[] = [];
  const root = new Vector3();
  const add = (cue: Omit<Cue, "root">, moved: Vector3) => {
    cues.push({ ...cue, root: root.clone() });
    root.add(moved);
  };
  if (steps.length === 1) {
    for (let frame = 0; frame < last(steps[0]); frame++)
      add({ step: 0, frame }, step(steps[0], frame));
    return { cues, switches: [], travel: root };
  }
  const found = new Map<string, Switch>();
  const ids = new Map(steps.map((motion, i) => [motion, i]));
  const switches = steps.map((motion, i) => {
    const next = steps[(i + 1) % steps.length];
    const key = `${ids.get(motion)}:${ids.get(next)}`;
    if (!found.has(key)) found.set(key, bestSwitch(motion, next));
    return found.get(key)!;
  });
  steps.forEach((motion, i) => {
    const start = switches.at(i - 1)!.enter + BLEND;
    let { exit } = switches[i];
    if (motion.loops) while (exit < start + HOLD) exit += last(motion);
    for (let frame = start; frame < exit; frame++)
      add({ step: i, frame: within(motion, frame) }, step(motion, frame));
    const next = (i + 1) % steps.length;
    for (let k = 0; k < BLEND; k++) {
      const enter = switches[i].enter + k;
      add(
        {
          step: i,
          frame: within(motion, exit + k),
          next: { step: next, frame: within(steps[next], enter), weight: ease(k) },
        },
        step(motion, exit + k).lerp(step(steps[next], enter), ease(k)),
      );
    }
  });
  return { cues, switches, travel: root };
}
