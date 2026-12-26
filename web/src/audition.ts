import {
  AnimationMixer,
  type AnimationClip,
  type Bone,
  LoopOnce,
  type Object3D,
  Quaternion,
  Vector3,
} from "three";
import { isAction, shouldLoop } from "@/clips";

/** Plays clips one after another on a character, switching where the feet slide least. Ground is x and z, facing +z. */
export const FPS = 30;
const BLEND = 6;
const HOLD = 1.5 * FPS;
/** Frames tried on each side of a switch, spread over the clip. */
const TRIES = 40;
/** How far a loop's last pose may be from its first, in meters. Some leave out the frame that repeats. */
const LOOP = 0.08;
/** How far a hand, foot or the head may move within one switch without looking thrown, in meters. */
const FAR = 0.4;
/** Roles that begin or end standing, as every action does both. */
const FROM_IDLE = ["Jump", "Hit", "Death"];
const TO_IDLE = ["Stop", "Land", "Hit"];
const LEGS = ["l", "r"].map((side) => ["thigh", "calf", "foot", "ball"].map((b) => `${b}_${side}`));

type Joint = { at: Vector3; turn: Quaternion };
type Frame = { root: Vector3; pelvis: Joint; legs: Joint[][] };
/**
 * drift: how the feet say the body moves, in m/s, when a loop stays in place. velocity: how it moves either way.
 * steps: how a loop's feet say it moves, also when it travels.
 * ends: where head, hands and toes are in the first and last frame.
 */
export type Motion = {
  frames: Frame[];
  loops: boolean;
  drift: Vector3;
  velocity: Vector3;
  steps: Vector3;
  ends: Vector3[][];
};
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
  // A clip that is a single pose is held.
  const count = Math.max(2, Math.round(clip.duration * FPS) + 1);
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
  const loops = apart(ends[0], ends[1]) < LOOP;
  const distance = ground(frames.at(-1)!.root, frames[0].root);
  const steps = loops ? feetDrift(frames) : new Vector3();
  const drift = distance <= 0.05 ? steps : new Vector3();
  const travel = frames.at(-1)!.root.clone().sub(frames[0].root).setY(0);
  const velocity = travel.multiplyScalar(FPS / (count - 1)).add(drift);
  return { frames, loops, drift, velocity, steps, ends };
}

/** How far the mark that differs most is from its place in the other pose, in meters. */
const apart = (a: Vector3[], b: Vector3[]) =>
  Math.max(0, ...a.map((mark, i) => mark.distanceTo(b[i])));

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

// A planted foot goes one way as fast as the body goes the other, so each step of a foot is a guess. In a run both feet
// are off the ground much of the time, so only the steadiest third of the frames counts.
function feetDrift(frames: Frame[]) {
  const places = frames.map((frame) => feet(frame, frame, 0));
  const moves = places
    .slice(1)
    .map((now, i) => now.map((foot, side) => places[i][side].clone().sub(foot).setY(0)));
  let best = { drift: new Vector3(), slip: Infinity };
  for (const guess of [new Vector3(), ...moves.flat()]) {
    const steady = moves
      .map((feet) => feet.reduce((a, b) => (a.distanceTo(guess) <= b.distanceTo(guess) ? a : b)))
      .sort((a, b) => a.distanceTo(guess) - b.distanceTo(guess))
      .slice(0, Math.floor(moves.length / 3) + 1);
    const slip = steady.at(-1)!.distanceTo(guess);
    if (slip >= best.slip) continue;
    const drift = steady
      .reduce((sum, move) => sum.add(move), new Vector3())
      .multiplyScalar(FPS / steady.length);
    best = { drift, slip };
  }
  return best.drift;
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
  return new Vector3(x - root.x, 0, z - root.z).addScaledVector(motion.drift, 1 / FPS);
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

const HEADINGS = {
  forward: new Vector3(0, 0, 1),
  back: new Vector3(0, 0, -1),
  left: new Vector3(1, 0, 0),
  right: new Vector3(-1, 0, 0),
};
type Heading = keyof typeof HEADINGS;

/** Which way a clip goes when that isn't what its role says. Packs do name clips after the wrong side. */
function wrongWay(role: string, { velocity }: Motion) {
  // Between two of the ways below, so neither would be right.
  if (/ (forward|back) (left|right)$/.test(role)) return undefined;
  const side = role.match(/ (back|left|right)$/)?.[1] as Heading | undefined;
  const wanted = side ?? (/walk$|^run$/i.test(role) ? "forward" : undefined);
  if (!wanted || velocity.length() < 0.2) return undefined;
  const ways = Object.keys(HEADINGS) as Heading[];
  const goes = ways.reduce((a, b) =>
    velocity.dot(HEADINGS[a]) >= velocity.dot(HEADINGS[b]) ? a : b,
  );
  return goes === wanted ? undefined : goes;
}

const differ = (a: number, b: number) => Math.abs(a - b) > 0.15 * Math.max(a, b);

/** What will show in a game: wrong ways, loops that jump or skate, sides at two speeds, actions far from the idle. */
export function remarks(motions: Map<string, Motion>) {
  const idle = motions.get("Idle");
  return [...motions].flatMap(([role, motion]) => {
    if (shouldLoop(role) && !motion.loops) return [`${role} doesn't loop.`];
    const goes = wrongWay(role, motion);
    if (goes) return [`${role} goes ${goes}.`];
    const stepped = motion.steps.length();
    if (
      shouldLoop(role) &&
      motion.velocity.length() > 0.2 &&
      differ(motion.velocity.length(), stepped)
    )
      return [
        `${role} travels ${motion.velocity.length().toFixed(1)} m/s, its feet step ${stepped.toFixed(1)}.`,
      ];
    const other = role.endsWith(" left") && motions.get(role.replace("left", "right"));
    const [speed, across] = [motion, other || motion].map(({ velocity }) => velocity.length());
    if (differ(speed, across))
      return [`${role} goes ${speed.toFixed(1)} m/s, right ${across.toFixed(1)}.`];
    if (!idle) return [];
    return (["starts", "ends"] as const).flatMap((when, i) => {
      if (!isAction(role) && ![FROM_IDLE, TO_IDLE][i].includes(role)) return [];
      const gap = apart(motion.ends[i], idle.ends[0]);
      return gap > FAR ? [`${role} ${when} ${Math.round(gap * 100)} cm away from the idle.`] : [];
    });
  });
}
