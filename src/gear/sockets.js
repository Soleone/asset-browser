import { Matrix4, Vector3 } from 'three';
import { findSlots } from './body.js';
import { findHandle } from './handle.js';
import { frame, matrixOf, readModel } from './shape.js';

// What an asset is worn as goes by its name: a plank is as long and thin as a spear.
const gear = [
  [/\b(shield|buckler)/, ['arm', 'back']],
  [/\b(helmet|helm|hat|crown|hood|cap|mask)\b/, ['head']],
  [/\b(backpack|rucksack|quiver)/, ['back']],
  [/\b(lantern|keys?|pouch|purse|bucket|censer)\b/, ['hand', 'hip']],
  [/\b(sword|longsword|greatsword|shortsword|dagger|knife|axe|mace|club|hammer|warhammer|spear|halberd|staff|wand|torch|bow|crossbow|scythe|sickle|pitchfork|shovel|pickaxe)\b/, ['hand', 'hip', 'back']],
];
// How wide a person's head is.
const HEAD = 0.17;

// The sockets that let any item go on any character in Unreal : one where each thing goes on a body, and one per way to
// wear it on an item. In centimeters on Unreal's axes, as its importer places the mesh.
export async function socketsOf(file, kind, name) {
  const places = kind === 'skeletal-mesh' ? [] : gear.find(([words]) => words.test(name.toLowerCase().replace(/[_-]+/g, ' ')))?.[1] ?? [];
  if (kind !== 'skeletal-mesh' && !places.length) return [];
  const model = await readModel(file);
  if (kind === 'skeletal-mesh') {
    return Object.entries(findSlots(model)).filter(([, slot]) => slot)
      .map(([place, slot]) => ({ bone: slot.bone, ...socket(place, slot, slot.width && slot.width * 1.06) }));
  }
  return places.map(place => {
    const handle = findHandle(model, place, name);
    const { kind, wide } = handle;
    return socket(place, kind === 'hold' && place !== 'hand' ? sheathed(handle, place) : kind === 'hang' && place === 'hand' ? hanging(handle) : handle, wide);
  });
}

// Something long worn on the back or the belt hangs along it, head down, flat against the body.
function sheathed({ origin, up, out, center }, place) {
  const [tilt, lift] = place === 'back' ? [0.55, center.clone().sub(origin).dot(up)] : [0, 0.02];
  // Where the handle lies on the body, whose own up is z and out is y.
  const y = new Vector3(0, 1, 0);
  const down = new Vector3(tilt, 0, -1).normalize();
  const on = frame(y.clone().multiplyScalar(0.03).addScaledVector(down, -lift), down, new Vector3().crossVectors(down, y));
  const at = matrixOf({ origin, up, out }).multiply(matrixOf(on).invert());
  const axis = k => new Vector3().setFromMatrixColumn(at, k);
  return frame(new Vector3().setFromMatrixPosition(at), axis(2), axis(1));
}

// A ring lies across the fingers, and what hangs on it hangs past the knuckles: down, when the arm does.
const hanging = ({ origin, up, out }) => frame(origin, new Vector3().crossVectors(up, out), up.clone().negate());

// width fits a hat to its head: both have a socket as large as they are wide.
function socket(place, { origin, up, out }, width = HEAD) {
  const unreal = ({ x, y, z }, size) => [x, z, y].map(n => n * size);
  return { name: `Gear_${place}`, at: unreal(origin, 100), up: unreal(up, 1), out: unreal(out, 1), scale: width / HEAD };
}
