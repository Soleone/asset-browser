import { Line3, Matrix4, Quaternion, Vector3 } from "three";
import type { Place } from "@/gear/places";
import { type Body, type Frame, type Shape, frame, hit, quantile } from "@/gear/shape";

/** How far each bone turns at rest, around an axis in the model's space. */
export type Turns = Record<string, [axis: Vector3, degrees: number]>;
/** Where something can be attached to a character, on a bone. */
type Slot = Frame & {
  bone: string;
  /** Closes the hand, or opens the jaw, around a grip this thick. The grip's middle may move with it. */
  close?: (radius: number) => { turns: Turns; origin: Vector3 };
  /** How wide the head is, for a hat to fit. */
  width?: number;
};
export type Slots = Partial<Record<Place, Slot>>;

const UP = new Vector3(0, 1, 0);
const FINGERS = ["index", "middle", "ring", "pinky"];
const degrees = (value: number) => (value * Math.PI) / 180;
const along = (from: Vector3, way: Vector3, far: number) => from.clone().addScaledVector(way, far);
/** The axis of the world closest to a direction, level with the ground. */
const level = ({ x, z }: Vector3) =>
  Math.abs(x) > Math.abs(z)
    ? new Vector3(Math.sign(x), 0, 0)
    : new Vector3(0, 0, Math.sign(z) || 1);
const joint = (body: Body, bone: string) =>
  new Vector3().setFromMatrixPosition(body.bones.get(bone)!.rest);
const share = (body: Body, matches: (bone: string) => boolean) => {
  const bones = new Set([...body.bones.keys()].filter(matches));
  return body.weights.map((weights) => {
    let sum = 0;
    for (const [bone, weight] of weights) if (bones.has(bone)) sum += weight;
    return sum;
  });
};
/** The outermost skin that way, so a cape or a coat counts. */
const skin = (shape: Shape, from: Vector3, way: Vector3, far: number) =>
  hit(shape, along(from, way, far), way.clone().negate())?.point;

export function findSlots(body: Body): Slots {
  const person = ["pelvis", "head", "upperarm_l", "upperarm_r", "hand_l", "hand_r", "thigh_l"];
  return person.every((bone) => body.bones.has(bone)) ? personSlots(body) : creatureSlots(body);
}

function personSlots(body: Body): Slots {
  const at = (bone: string) => joint(body, bone);
  const left = level(at("upperarm_l").sub(at("upperarm_r")));
  const front = new Vector3().crossVectors(left, UP);
  const chestBone = ["spine_05", "spine_03", "spine_02"].find((bone) => body.bones.has(bone))!;
  const chest = at(chestBone);
  const shoulders = at("upperarm_l").add(at("upperarm_r")).multiplyScalar(0.5);
  const hip = at("pelvis");
  // Everything measured on the body follows its size: a person's shoulders are half a meter above the hips.
  const size = Math.max(0.2, shoulders.y - hip.y) / 0.5;
  const slots: Slots = {};
  const behind = [-0.1, 0, 0.1].flatMap((x) =>
    [-0.15, -0.05, 0, 0.05].flatMap((y) => {
      const from = along(chest, left, x * size).setY(Math.min(chest.y + y * size, shoulders.y));
      return skin(body, from, front.clone().negate(), 0.6 * size) ?? [];
    }),
  );
  if (behind.length) {
    const far = Math.min(...behind.map((point) => point.dot(front)));
    const origin = new Vector3(chest.x, (chest.y + shoulders.y) / 2, chest.z);
    origin.addScaledVector(front, far - origin.dot(front));
    slots.back = { bone: chestBone, ...frame(origin, UP, front.clone().negate()) };
  }
  const arms = share(body, (bone) =>
    /^(upperarm|lowerarm|hand|index|middle|ring|pinky|thumb)/.test(bone),
  );
  for (const side of ["l", "r"] as const) {
    const outward = side === "l" ? left : left.clone().negate();
    const belt = body.points.filter(
      (point, i) =>
        Math.abs(point.y - hip.y - 0.02 * size) < 0.04 * size &&
        arms[i] < 0.3 &&
        Math.abs(point.clone().sub(hip).dot(front)) < 0.08 * size,
    );
    if (belt.length) {
      const wide = Math.max(...belt.map((point) => point.clone().sub(hip).dot(outward)));
      const origin = along(hip, outward, wide).setY(hip.y + 0.02 * size);
      slots[`hip_${side}`] = { bone: "pelvis", ...frame(origin, UP, outward) };
    }
    const elbow = at(`lowerarm_${side}`);
    const wrist = at(`hand_${side}`);
    const down = wrist.clone().sub(elbow).normalize();
    const off = outward.clone().projectOnPlane(down).normalize();
    const middle = elbow.clone().lerp(wrist, 0.55);
    const origin = skin(body, middle, off, 0.25 * size) ?? along(middle, off, 0.05 * size);
    slots[`arm_${side}`] = { bone: `lowerarm_${side}`, ...frame(origin, down.negate(), off) };
    slots[`hand_${side}`] = handSlot(body, side, front);
  }
  slots.head = headSlot(body, "head", front, left, 0.14 * size);
  return slots;
}

function headSlot(body: Body, bone: string, front: Vector3, left: Vector3, deep: number) {
  const on = share(body, (name) => name === bone);
  const skull = body.points.filter((_, i) => on[i] > 0.7);
  if (!skull.length) return undefined;
  const top = Math.max(...skull.map((point) => point.y));
  const range = (way: Vector3) => {
    const values = skull.filter(({ y }) => y > top - deep).map((point) => point.dot(way));
    return [quantile(values, 0.01), quantile(values, 0.99)];
  };
  const [[right, leftmost], [rear, face]] = [range(left), range(front)];
  const origin = new Vector3(0, top, 0)
    .addScaledVector(left, (right + leftmost) / 2)
    .addScaledVector(front, (rear + face) / 2);
  return { bone, ...frame(origin, UP, front), width: leftmost - right };
}

const FINGER_BONES = [
  ...FINGERS.flatMap((finger) => [1, 2, 3].map((i) => `${finger}_0${i}`)),
  ...[1, 2, 3].map((i) => `thumb_0${i}`),
];
const jointed = (body: Body, side: string) =>
  FINGER_BONES.every((name) => body.bones.has(`${name}_${side}`));

/**
 * Whether a hand has finger bones but moves as one piece, as a hand without separate fingers is made. Its skin then
 * gets to follow the finger bones it lies next to, so that it can close around something.
 */
export function giveFingers(body: Body, side: "l" | "r") {
  const hand = `hand_${side}`;
  if (!jointed(body, side) || body.weights.some((weights) => weights.has(`middle_02_${side}`)))
    return false;
  const at = (name: string) => joint(body, `${name}_${side}`);
  const parts: [bone: string, from: Vector3, to: Vector3][] = [];
  for (const finger of [...FINGERS, "thumb"]) {
    const [a, b, c] = [1, 2, 3].map((i) => at(`${finger}_0${i}`));
    const tip = c.clone().add(c.clone().sub(b).multiplyScalar(1.5));
    if (finger === "thumb") parts.push([hand, a, b]);
    else parts.push([hand, at("hand"), a], [`${finger}_01_${side}`, a, b]);
    parts.push([`${finger}_02_${side}`, b, c], [`${finger}_03_${side}`, c, tip]);
  }
  const line = new Line3();
  const closest = new Vector3();
  body.points.forEach((point, i) => {
    const own = body.weights[i].get(hand) ?? 0;
    if (own < 0.05) return;
    const near = new Map<string, number>();
    let sum = 0;
    for (const [bone, from, to] of parts) {
      const far = line.set(from, to).closestPointToPoint(point, true, closest).distanceTo(point);
      const share = 1 / (far + 0.003) ** 6;
      near.set(bone, (near.get(bone) ?? 0) + share);
      sum += share;
    }
    const weights = new Map(body.weights[i]);
    weights.delete(hand);
    for (const [bone, share] of near)
      if (share / sum > 0.02) weights.set(bone, (share / sum) * own);
    body.weights[i] = weights;
  });
  return true;
}

function handSlot(body: Body, side: "l" | "r", front: Vector3): Slot {
  const bone = `hand_${side}`;
  const at = (name: string) => joint(body, `${name}_${side}`);
  if (!jointed(body, side)) {
    // Without finger bones the item goes where the palm is, and nothing closes.
    const wrist = at("hand");
    const down = wrist.clone().sub(at("lowerarm")).normalize();
    return { bone, ...frame(along(wrist, down, 0.08), front.clone().projectOnPlane(down), down) };
  }
  const fingers = FINGERS.map((finger) => [1, 2, 3].map((i) => at(`${finger}_0${i}`)));
  const [index, middleFinger, ring, pinky] = fingers;
  const up = index[0].clone().sub(pinky[0]).normalize();
  const reach = middleFinger[1].clone().sub(middleFinger[0]).projectOnPlane(up).normalize();
  const palm = new Vector3().crossVectors(up, reach);
  const knuckles = middleFinger[0].clone().add(ring[0]).multiplyScalar(0.5);
  if (at("thumb_03").sub(knuckles).dot(palm) < 0) palm.negate();
  // The axis the fingers curl around, from the way they point towards the palm.
  const axis = new Vector3().crossVectors(reach, palm);
  const near = body.points.map((point) => point.distanceTo(knuckles) < 0.16);
  const hand: Shape = {
    points: body.points,
    triangles: body.triangles.filter(([a, b, c]) => near[a] || near[b] || near[c]),
  };
  const thumb = share(body, (name) => name.startsWith("thumb") && name.endsWith(side));
  const parts = FINGERS.map((finger) =>
    [1, 2, 3].map((i) => share(body, (name) => name === `${finger}_0${i}_${side}`)),
  );
  const whole = share(
    body,
    (name) =>
      name === bone || (name.endsWith(`_${side}`) && FINGERS.some((f) => name.startsWith(f))),
  );
  const chosen = body.points.flatMap((point, i) => {
    if (!near[i] || whole[i] < 0.6 || thumb[i] > 0.2) return [];
    // Only what lies between the index and the little finger, where the handle runs.
    const off = point.clone().sub(knuckles);
    if (Math.abs(off.dot(up)) > 0.035) return [];
    const curls = parts.map((bones) => bones.map((weights) => weights[i]));
    const bent = curls.flat().reduce((sum, weight) => sum + weight, 0);
    return bent > 0.5 ? [{ point, curls }] : [];
  });
  // Enough of them to tell how much room there is.
  const every = Math.max(1, Math.floor(chosen.length / 350));
  const sampled = chosen.filter((_, i) => i % every === 0);
  const closed = new Map<number, { turns: Turns; origin: Vector3 }>();
  const close = (radius: number) => {
    const key = Math.round(Math.max(0.008, Math.min(radius, 0.022)) * 500) / 500;
    const known = closed.get(key);
    if (known) return known;
    const found = curl(hand, { fingers, sampled, knuckles, up, reach, palm, axis }, key);
    const turns: Turns = {};
    FINGERS.forEach((finger) =>
      found.angles.forEach((angle, i) => {
        turns[`${finger}_0${i + 1}_${side}`] = [axis, angle];
      }),
    );
    // The thumb lies over the handle from the other side.
    const joints = [1, 2, 3].map((i) => at(`thumb_0${i}`));
    joints.push(joints[2].clone().add(joints[2].clone().sub(joints[1]).multiplyScalar(0.8)));
    const aims = [
      new Vector3()
        .addScaledVector(palm, 0.75)
        .addScaledVector(reach, 0.6)
        .addScaledVector(up, 0.25),
      new Vector3()
        .addScaledVector(reach, 0.95)
        .addScaledVector(up, -0.1)
        .addScaledVector(palm, -0.25),
    ];
    aims.forEach((aim, i) => {
      const from = joints[i + 2]
        .clone()
        .sub(joints[i + 1])
        .normalize();
      const angle = Math.min(from.angleTo(aim), degrees(60));
      const around = new Vector3().crossVectors(from, aim).normalize();
      for (let j = i + 2; j < 4; j++)
        joints[j]
          .sub(joints[i + 1])
          .applyAxisAngle(around, angle)
          .add(joints[i + 1]);
      turns[`thumb_0${i + 2}_${side}`] = [around, (angle * 180) / Math.PI];
    });
    const made = { turns, origin: found.origin };
    closed.set(key, made);
    return made;
  };
  const { origin } = sampled.length
    ? close(0.018)
    : { origin: along(along(knuckles, palm, 0.03), reach, -0.01) };
  return { bone, ...frame(origin, up, reach), ...(sampled.length && { close }) };
}

type Hand = {
  fingers: Vector3[][];
  sampled: { point: Vector3; curls: number[][] }[];
  knuckles: Vector3;
  up: Vector3;
  reach: Vector3;
  palm: Vector3;
  axis: Vector3;
};

/** Bends the fingers until the space inside them is as wide as the handle, and finds where that space is. */
function curl(hand: Shape, grip: Hand, radius: number) {
  const { fingers, sampled, knuckles, up, reach, palm, axis } = grip;
  const places: [number, number][] = [];
  for (let x = -0.03; x <= 0.04; x += 0.0025) {
    const hits = [-0.02, 0, 0.02].flatMap((t) => {
      const from = along(along(knuckles, reach, Math.min(x, 0)), up, t);
      const found = hit(hand, from, palm);
      return found && found.distance < 0.06 ? [found.distance] : [];
    });
    const surface = hits.length ? quantile(hits, 0.5) : 0.015;
    for (let y = surface + radius; y < surface + radius + 0.035; y += 0.0025) places.push([x, y]);
  }
  let best = { angles: [60, 69, 48], x: 0, y: 0.03, room: 0 };
  const moved = new Vector3();
  const sum = new Vector3();
  const turn = new Quaternion();
  for (let bend = 9; bend < 100; bend += 3) {
    const angles = [Math.min(bend, 80), Math.min(bend * 1.15, 100), Math.min(bend * 0.8, 70)];
    const moves = fingers.map((joints) => {
      const m = new Matrix4();
      return joints.map((at, i) => {
        turn.setFromAxisAngle(axis, degrees(angles[i]));
        m.multiply(new Matrix4().makeTranslation(at))
          .multiply(new Matrix4().makeRotationFromQuaternion(turn))
          .multiply(new Matrix4().makeTranslation(at.clone().negate()));
        return m.clone();
      });
    });
    const flat = sampled.map(({ point, curls }) => {
      let bent = 0;
      sum.set(0, 0, 0);
      curls.forEach((bones, f) =>
        bones.forEach((weight, i) => {
          if (!weight) return;
          bent += weight;
          sum.addScaledVector(moved.copy(point).applyMatrix4(moves[f][i]), weight);
        }),
      );
      sum.addScaledVector(point, Math.max(0, 1 - bent)).sub(knuckles);
      return [sum.dot(reach), sum.dot(palm)];
    });
    let widest = { x: 0, y: 0, room: 0 };
    // The closest one in a hundred is left out, so that a stray point doesn't count as a finger in the way.
    const stray = Math.floor(flat.length / 100);
    for (const [x, y] of places) {
      const nearest = Array<number>(stray + 1).fill(Infinity);
      let ways = 0;
      for (const [px, py] of flat) {
        const far = Math.hypot(px - x, py - y);
        if (far < nearest[stray]) {
          let k = stray;
          for (; k > 0 && nearest[k - 1] > far; k--) nearest[k] = nearest[k - 1];
          nearest[k] = far;
        }
        // The fingers go around it when they are on its far side too, and come back towards the wrist below it.
        if (far < 3 * radius)
          ways |= 1 << (Math.floor((Math.atan2(py - y, px - x) * 9) / Math.PI) + 9);
      }
      let around = 0;
      for (let way = ways; way; way &= way - 1) around++;
      if (around < 8) continue;
      const room = nearest[stray];
      if (room > widest.room) widest = { x, y, room };
    }
    if (widest.room && Math.abs(widest.room - radius) < Math.abs(best.room - radius))
      best = { angles, ...widest };
  }
  return { angles: best.angles, origin: along(along(knuckles, reach, best.x), palm, best.y) };
}

/** Creatures have the same few parts under many names, so only the word for the part is looked up. */
function creatureSlots(body: Body): Slots {
  const depth = (bone: string): number => {
    const { parent } = body.bones.get(bone)!;
    return parent && body.bones.has(parent) ? 1 + depth(parent) : 0;
  };
  const words = (bone: string) =>
    bone
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z]+/);
  const named = (word: string) =>
    [...body.bones.keys()]
      .filter((bone) => {
        const own = words(bone);
        return own.includes(word) && !own.some((w) => ["end", "nub", "tip", "tail"].includes(w));
      })
      .toSorted((a, b) => depth(a) - depth(b));
  const spine = named("spine");
  const trunk =
    spine[Math.floor(spine.length / 2)] ??
    [...named("body"), ...named("chest"), ...named("pelvis"), ...named("hips")][0];
  if (!trunk || !body.points.length) return {};
  const at = (bone: string) => joint(body, bone);
  const middle = at(trunk);
  const [head] = named("head");
  const front = head ? level(at(head).sub(middle)) : new Vector3(0, 0, 1);
  const left = new Vector3().crossVectors(UP, front);
  const extent = (way: Vector3) => {
    const values = body.points.map((point) => point.dot(way));
    return quantile(values, 1) - quantile(values, 0);
  };
  const far = Math.max(extent(front), extent(left), extent(UP));
  const slots: Slots = {};
  // Along the slope of the back, resting on its highest part.
  const ridge = [-3, -2, -1, 0, 1, 2, 3].flatMap((step) => {
    const point = skin(body, along(middle, front, (step * 0.14 * far) / 3), UP, far);
    return point ? [[point.clone().sub(middle).dot(front), point.y]] : [];
  });
  if (ridge.length > 1) {
    const mean = [0, 1].map((k) => ridge.reduce((sum, p) => sum + p[k], 0) / ridge.length);
    const slope =
      ridge.reduce((sum, [x, y]) => sum + (x - mean[0]) * (y - mean[1]), 0) /
      ridge.reduce((sum, [x]) => sum + (x - mean[0]) ** 2, 0);
    const forward = along(front, UP, slope).normalize();
    const off = along(UP, front, -slope).normalize();
    const highest = Math.max(...ridge.map(([x, y]) => x * off.dot(front) + y * off.y));
    const origin = middle.clone().setY(0);
    origin.addScaledVector(off, highest);
    slots.back = { bone: trunk, ...frame(origin, forward, off) };
  }
  for (const [place, way] of [
    ["side_l", left],
    ["side_r", left.clone().negate()],
  ] as const) {
    const origin = skin(body, middle, way, far);
    if (origin) slots[place] = { bone: trunk, ...frame(origin, UP, way) };
  }
  if (!head) return slots;
  const owned = (bone: string) =>
    body.points.filter((_, i) => {
      const own = body.weights[i].get(bone) ?? 0;
      return own > 0 && own >= Math.max(...body.weights[i].values());
    });
  const skull = owned(head);
  if (!skull.length) return slots;
  const size = (way: Vector3) => {
    const values = skull.map((point) => point.dot(way));
    return [quantile(values, 0), quantile(values, 1)];
  };
  const [[rear, nose], [right, leftmost]] = [size(front), size(left)];
  // Behind the middle, where the ears are, rather than on the snout.
  const crown = along(at(head), front, rear + 0.35 * (nose - rear) - at(head).dot(front));
  const top = skin(body, crown, UP, far);
  if (top) slots.head = { bone: head, ...frame(top, UP, front), width: leftmost - right };
  const necks = named("neck").filter((bone) => depth(bone) < depth(head));
  const [neck] = necks;
  if (neck) {
    const rise = at(head).sub(at(neck)).normalize();
    const down = new Vector3().crossVectors(rise, left);
    if (down.y > 0) down.negate();
    const throat = hit(body, at(neck).lerp(at(head), 0.6), down);
    if (throat) slots.neck = { bone: neck, ...frame(throat.point, UP, front) };
  }
  const [jaw] = named("jaw");
  const lower = jaw ? owned(jaw) : [];
  if (jaw && lower.length > 10) {
    const hinge = at(jaw);
    const ahead = (point: Vector3) => point.clone().sub(hinge).dot(front);
    const length = Math.max(...lower.map(ahead));
    const bite = length * 0.62;
    const under = lower.filter((point) => Math.abs(ahead(point) - bite) < 0.06 * length + 0.004);
    const teeth = under.length
      ? quantile(
          under.map(({ y }) => y),
          0.9,
        )
      : hinge.y;
    const place = (radius: number) => along(hinge, front, bite).setY(teeth - radius);
    slots.mouth = {
      bone: head,
      ...frame(place(0.018), left, front),
      close: (radius) => ({
        origin: place(radius),
        // Down and open: around the axis to its left, the way the nose would nod.
        turns: { [jaw]: [left, (Math.atan2(2 * radius, Math.max(bite, 0.01)) * 180) / Math.PI] },
      }),
    };
  }
  if (!slots.mouth) {
    // A jaw without a bone doesn't open, but something can still lie across the snout.
    const ahead = skull.map((point) => point.dot(front));
    const at = nose - 0.25 * (nose - rear);
    const across = skull.filter((_, i) => Math.abs(ahead[i] - at) < 0.05 * (nose - rear));
    if (across.length > 10) {
      const height = quantile(
        across.map(({ y }) => y),
        0.5,
      );
      const origin = along(middle, front, at - middle.dot(front)).setY(height);
      slots.mouth = { bone: head, ...frame(origin, left, front) };
    }
  }
  return slots;
}
