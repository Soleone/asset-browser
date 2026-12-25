import { Vector3 } from 'three';
import { frame, hit, quantile } from './shape.js';

// Where things can be attached to a character: a frame on its skin or in its hand, and the bone it follows.
const UP = new Vector3(0, 1, 0);
const FINGERS = ['index', 'middle', 'ring', 'pinky'];
const along = (from, way, far) => from.clone().addScaledVector(way, far);
// The axis of the world closest to a direction, level with the ground.
const level = ({ x, z }) => (Math.abs(x) > Math.abs(z) ? new Vector3(Math.sign(x), 0, 0) : new Vector3(0, 0, Math.sign(z) || 1));
const joint = (body, bone) => new Vector3().setFromMatrixPosition(body.bones.get(bone).rest);
const share = (body, matches) => {
  const bones = new Set([...body.bones.keys()].filter(matches));
  return body.weights.map(weights => {
    let sum = 0;
    for (const [bone, weight] of weights) if (bones.has(bone)) sum += weight;
    return sum;
  });
};
// The outermost skin that way, so a cape or a coat counts.
const skin = (shape, from, way, far) => hit(shape, along(from, way, far), way.clone().negate())?.point;

export function findSlots(body) {
  const person = ['pelvis', 'head', 'upperarm_l', 'upperarm_r', 'hand_l', 'hand_r', 'thigh_l'];
  return person.every(bone => body.bones.has(bone)) ? personSlots(body) : creatureSlots(body);
}

function personSlots(body) {
  const at = bone => joint(body, bone);
  const left = level(at('upperarm_l').sub(at('upperarm_r')));
  const front = new Vector3().crossVectors(left, UP);
  const chestBone = ['spine_05', 'spine_03', 'spine_02'].find(bone => body.bones.has(bone));
  const chest = at(chestBone);
  const shoulders = at('upperarm_l').add(at('upperarm_r')).multiplyScalar(0.5);
  const hip = at('pelvis');
  // Everything measured on the body follows its size: a person's shoulders are half a meter above the hips.
  const size = Math.max(0.2, shoulders.y - hip.y) / 0.5;
  const slots = {};
  const behind = [-0.1, 0, 0.1].flatMap(x =>
    [-0.15, -0.05, 0, 0.05].flatMap(y => {
      const from = along(chest, left, x * size).setY(Math.min(chest.y + y * size, shoulders.y));
      return skin(body, from, front.clone().negate(), 0.6 * size) ?? [];
    }),
  );
  if (behind.length) {
    const far = Math.min(...behind.map(point => point.dot(front)));
    const origin = new Vector3(chest.x, (chest.y + shoulders.y) / 2, chest.z);
    origin.addScaledVector(front, far - origin.dot(front));
    slots.back = { bone: chestBone, ...frame(origin, UP, front.clone().negate()) };
  }
  const arms = share(body, bone => /^(upperarm|lowerarm|hand|index|middle|ring|pinky|thumb)/.test(bone));
  for (const side of ['l', 'r']) {
    const outward = side === 'l' ? left : left.clone().negate();
    const belt = body.points.filter(
      (point, i) =>
        Math.abs(point.y - hip.y - 0.02 * size) < 0.04 * size && arms[i] < 0.3 && Math.abs(point.clone().sub(hip).dot(front)) < 0.08 * size,
    );
    if (belt.length) {
      const wide = Math.max(...belt.map(point => point.clone().sub(hip).dot(outward)));
      const origin = along(hip, outward, wide).setY(hip.y + 0.02 * size);
      slots[`hip_${side}`] = { bone: 'pelvis', ...frame(origin, UP, outward) };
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
  slots.head = headSlot(body, 'head', front, left, 0.14 * size);
  return slots;
}

function headSlot(body, bone, front, left, deep) {
  const on = share(body, name => name === bone);
  const skull = body.points.filter((_, i) => on[i] > 0.7);
  if (!skull.length) return undefined;
  const top = Math.max(...skull.map(point => point.y));
  const range = way => {
    const values = skull.filter(({ y }) => y > top - deep).map(point => point.dot(way));
    return [quantile(values, 0.01), quantile(values, 0.99)];
  };
  const [[right, leftmost], [rear, face]] = [range(left), range(front)];
  const origin = new Vector3(0, top, 0).addScaledVector(left, (right + leftmost) / 2).addScaledVector(front, (rear + face) / 2);
  return { bone, ...frame(origin, UP, front), width: leftmost - right };
}

// Inside the hand, where a grip runs: up towards the thumb, out past the knuckles.
function handSlot(body, side, front) {
  const bone = `hand_${side}`;
  const at = name => joint(body, `${name}_${side}`);
  if (![...FINGERS.map(finger => `${finger}_01`), 'middle_02', 'thumb_03'].every(name => body.bones.has(`${name}_${side}`))) {
    const wrist = at('hand');
    const down = wrist.clone().sub(at('lowerarm')).normalize();
    return { bone, ...frame(along(wrist, down, 0.08), front.clone().projectOnPlane(down), down) };
  }
  const [index, middle, ring, pinky] = FINGERS.map(finger => at(`${finger}_01`));
  const up = index.clone().sub(pinky).normalize();
  const reach = at('middle_02').sub(middle).projectOnPlane(up).normalize();
  const palm = new Vector3().crossVectors(up, reach);
  const knuckles = middle.clone().add(ring).multiplyScalar(0.5);
  if (at('thumb_03').sub(knuckles).dot(palm) < 0) palm.negate();
  return { bone, ...frame(along(along(knuckles, palm, 0.03), reach, -0.01), up, reach) };
}

// Creatures have the same few parts under many names, so only the word for the part is looked up.
function creatureSlots(body) {
  const depth = bone => {
    const { parent } = body.bones.get(bone);
    return parent && body.bones.has(parent) ? 1 + depth(parent) : 0;
  };
  const words = bone =>
    bone
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z]+/);
  const named = word =>
    [...body.bones.keys()]
      .filter(bone => {
        const own = words(bone);
        return own.includes(word) && !own.some(w => ['end', 'nub', 'tip', 'tail'].includes(w));
      })
      .toSorted((a, b) => depth(a) - depth(b));
  const spine = named('spine');
  const trunk = spine[Math.floor(spine.length / 2)] ?? [...named('body'), ...named('chest'), ...named('pelvis'), ...named('hips')][0];
  if (!trunk || !body.points.length) return {};
  const at = bone => joint(body, bone);
  const middle = at(trunk);
  const [head] = named('head');
  const front = head ? level(at(head).sub(middle)) : new Vector3(0, 0, 1);
  const left = new Vector3().crossVectors(UP, front);
  const extent = way => {
    const values = body.points.map(point => point.dot(way));
    return quantile(values, 1) - quantile(values, 0);
  };
  const far = Math.max(extent(front), extent(left), extent(UP));
  const slots = {};
  // Along the slope of the back, resting on its highest part.
  const ridge = [-3, -2, -1, 0, 1, 2, 3].flatMap(step => {
    const point = skin(body, along(middle, front, (step * 0.14 * far) / 3), UP, far);
    return point ? [[point.clone().sub(middle).dot(front), point.y]] : [];
  });
  if (ridge.length > 1) {
    const mean = [0, 1].map(k => ridge.reduce((sum, p) => sum + p[k], 0) / ridge.length);
    const slope =
      ridge.reduce((sum, [x, y]) => sum + (x - mean[0]) * (y - mean[1]), 0) / ridge.reduce((sum, [x]) => sum + (x - mean[0]) ** 2, 0);
    const forward = along(front, UP, slope).normalize();
    const off = along(UP, front, -slope).normalize();
    const highest = Math.max(...ridge.map(([x, y]) => x * off.dot(front) + y * off.y));
    const origin = middle.clone().setY(0);
    origin.addScaledVector(off, highest);
    slots.back = { bone: trunk, ...frame(origin, forward, off) };
  }
  for (const [place, way] of [
    ['side_l', left],
    ['side_r', left.clone().negate()],
  ]) {
    const origin = skin(body, middle, way, far);
    if (origin) slots[place] = { bone: trunk, ...frame(origin, UP, way) };
  }
  if (!head) return slots;
  const owned = bone =>
    body.points.filter((_, i) => {
      const own = body.weights[i].get(bone) ?? 0;
      return own > 0 && own >= Math.max(...body.weights[i].values());
    });
  const skull = owned(head);
  if (!skull.length) return slots;
  const size = way => {
    const values = skull.map(point => point.dot(way));
    return [quantile(values, 0), quantile(values, 1)];
  };
  const [[rear, nose], [right, leftmost]] = [size(front), size(left)];
  // Behind the middle, where the ears are, rather than on the snout.
  const crown = along(at(head), front, rear + 0.35 * (nose - rear) - at(head).dot(front));
  const top = skin(body, crown, UP, far);
  if (top) slots.head = { bone: head, ...frame(top, UP, front), width: leftmost - right };
  const necks = named('neck').filter(bone => depth(bone) < depth(head));
  const [neck] = necks;
  if (neck) {
    const rise = at(head).sub(at(neck)).normalize();
    const down = new Vector3().crossVectors(rise, left);
    if (down.y > 0) down.negate();
    const throat = hit(body, at(neck).lerp(at(head), 0.6), down);
    if (throat) slots.neck = { bone: neck, ...frame(throat.point, UP, front) };
  }
  // Across the jaws, and what hangs there hangs down.
  const [jaw] = named('jaw');
  const lower = jaw ? owned(jaw) : [];
  if (jaw && lower.length > 10) {
    const hinge = at(jaw);
    const ahead = point => point.clone().sub(hinge).dot(front);
    const length = Math.max(...lower.map(ahead));
    const bite = length * 0.62;
    const under = lower.filter(point => Math.abs(ahead(point) - bite) < 0.06 * length + 0.004);
    const teeth = under.length
      ? quantile(
          under.map(({ y }) => y),
          0.9,
        )
      : hinge.y;
    slots.mouth = { bone: head, ...frame(along(hinge, front, bite).setY(teeth - 0.018), left, UP.clone().negate()) };
  }
  if (!slots.mouth) {
    // A jaw without a bone doesn't open, but something can still lie across the snout.
    const ahead = skull.map(point => point.dot(front));
    const at = nose - 0.25 * (nose - rear);
    const across = skull.filter((_, i) => Math.abs(ahead[i] - at) < 0.05 * (nose - rear));
    if (across.length > 10) {
      const height = quantile(
        across.map(({ y }) => y),
        0.5,
      );
      const origin = along(middle, front, at - middle.dot(front)).setY(height);
      slots.mouth = { bone: head, ...frame(origin, left, UP.clone().negate()) };
    }
  }
  return slots;
}
