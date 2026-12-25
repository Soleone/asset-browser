import {
  type Bone,
  BufferAttribute,
  Matrix4,
  type Object3D,
  Quaternion,
  type SkinnedMesh,
  Vector3,
} from "three";
import { type Handle, findHandle } from "@/gear/handle";
import {
  type Body,
  type Frame,
  type ModelFile,
  frame,
  matrixOf,
  meshesOf,
  readBody,
  readShape,
} from "@/gear/shape";
import type { Adjust, Place } from "@/gear/places";
import { type Slots, type Turns, findSlots, giveFingers } from "@/gear/slots";

type Side = "l" | "r";
/** Kept per file, since every item on a character asks. mitts: the hands whose skin only follows the fingers here. */
const bodies = new WeakMap<ModelFile, { body: Body; slots: Slots; mitts: Side[] }>();
export function bodyOf(file: ModelFile) {
  let known = bodies.get(file);
  if (!known) {
    const body = readBody(file);
    const mitts = (["l", "r"] as const).filter((side) => giveFingers(body, side));
    bodies.set(file, (known = { body, slots: findSlots(body), mitts }));
  }
  return known;
}
const handles = new WeakMap<ModelFile, Map<string, Handle>>();
export function handleOf(file: ModelFile, place: Place, name: string) {
  let known = handles.get(file);
  if (!known) handles.set(file, (known = new Map()));
  let handle = known.get(place);
  if (!handle) known.set(place, (handle = findHandle(readShape(file), place, name)));
  return handle;
}

const closes = (place: Place) => place.startsWith("hand") || place === "mouth";

/** Something long worn on the back or the belt hangs along it, blade down, flat against the body. */
function sheathed({ origin, up, out }: Frame, place: Place, { center, ...handle }: Handle): Frame {
  const across = new Vector3().crossVectors(out, up);
  const [tilt, lift] =
    place === "back" ? [0.55, center.clone().sub(handle.origin).dot(handle.up)] : [0.25, 0.02];
  const along = up.clone().negate().addScaledVector(across, tilt).normalize();
  const from = origin.clone().addScaledVector(out, 0.03).addScaledVector(along, -lift);
  return frame(from, along, new Vector3().crossVectors(along, out));
}

/** Where an item sits on a bone, which holds in any pose. */
export type Mount = {
  bone: string;
  /** From the bone to the item's handle, before anyone adjusts it. */
  offset: Matrix4;
  /** What fits the item to this body: a hat to its head. */
  fit: number;
  /** The bones that close around it. */
  turns: Turns;
};

export function mount(
  { body, slots }: ReturnType<typeof bodyOf>,
  place: Place,
  handle: Handle,
  { size }: Adjust,
  handFree: boolean,
): Mount | null {
  const slot = slots[place];
  if (!slot) return null;
  const { rest } = body.bones.get(slot.bone)!;
  const held = closes(place) && handle.kind !== "flat";
  const closed = held ? slot.close?.((handle.radius ?? 0.006) * (size / 100)) : undefined;
  // The arm behind a shield grips its strap, unless the hand has something else.
  const strap = place.startsWith("arm") && handFree;
  const hand = strap ? slots[place === "arm_l" ? "hand_l" : "hand_r"]?.close?.(0.015) : undefined;
  const at: Frame =
    handle.kind === "hold" && !closes(place)
      ? sheathed(slot, place, handle)
      : { ...slot, origin: closed?.origin ?? slot.origin };
  const wide = handle.inside && slot.width ? (slot.width * 1.06) / handle.inside.wide : 1;
  return {
    bone: slot.bone,
    offset: rest.clone().invert().multiply(matrixOf(at)),
    fit: Math.min(2, Math.max(0.5, wide)),
    turns: closed?.turns ?? hand?.turns ?? {},
  };
}

/** Lets the skin of mitts follow their fingers while they hold something: outside of that, clips would tear them. */
export function openMitts(
  file: ModelFile,
  { body, mitts }: ReturnType<typeof bodyOf>,
  held: Side[],
) {
  const sides = held.filter((side) => mitts.includes(side));
  if (!sides.length) return;
  const undo: (() => void)[] = [];
  let start = 0;
  for (const mesh of meshesOf(file.scene) as SkinnedMesh[]) {
    if (!mesh.isSkinnedMesh) continue;
    const { geometry, skeleton } = mesh;
    const { skinIndex, skinWeight } = geometry.attributes;
    const index = new Uint16Array(skinIndex.count * 4);
    const weight = new Float32Array(skinIndex.count * 4);
    const bones = new Map(skeleton.bones.map(({ name }, i) => [name, i]));
    for (let i = 0; i < skinIndex.count; i++) {
      const weights = body.weights[start + i];
      const moved = sides.some((side) =>
        [...weights.keys()].some(
          (bone) =>
            /^(hand|index|middle|ring|pinky|thumb)_/.test(bone) && bone.endsWith(`_${side}`),
        ),
      );
      const strongest = [...weights].toSorted((a, b) => b[1] - a[1]).slice(0, 4);
      const sum = strongest.reduce((total, [, share]) => total + share, 0);
      for (let k = 0; k < 4; k++) {
        const [bone, share] = strongest[k] ?? [];
        index[i * 4 + k] = moved ? (bones.get(bone ?? "") ?? 0) : skinIndex.getComponent(i, k);
        weight[i * 4 + k] = moved ? (share ?? 0) / sum : skinWeight.getComponent(i, k);
      }
    }
    start += skinIndex.count;
    geometry.setAttribute("skinIndex", new BufferAttribute(index, 4));
    geometry.setAttribute("skinWeight", new BufferAttribute(weight, 4));
    undo.push(() => {
      geometry.setAttribute("skinIndex", skinIndex);
      geometry.setAttribute("skinWeight", skinWeight);
    });
  }
  return () => undo.forEach((step) => step());
}

/** The local turn of a bone that closes a hand, whatever its parents do. */
export function closedBones(body: Body, turns: Turns) {
  const turnOf = (matrix: Matrix4) => {
    const turn = new Quaternion();
    matrix.decompose(new Vector3(), turn, new Vector3());
    return turn;
  };
  return Object.entries(turns).map(([name, [axis, angle]]) => {
    const { rest, parent } = body.bones.get(name)!;
    const above = parent ? turnOf(body.bones.get(parent)!.rest).invert() : new Quaternion();
    const by = new Quaternion().setFromAxisAngle(axis, (angle * Math.PI) / 180);
    return { name, to: above.multiply(by).multiply(turnOf(rest)) };
  });
}

export function boneNamed(scene: Object3D, name: string) {
  let found: Bone | undefined;
  scene.traverse((object) => {
    if ((object as Bone).isBone && object.name === name) found ??= object as Bone;
  });
  return found;
}

/** How far below the shoulder straps a bag turns around. */
const STRAPS = 0.16;

/** Follows its bone, and swings when it hangs. Works in the space of the whole scene, where down is down. */
export class Hanger {
  private at: Vector3 | null = null;
  private was = new Vector3();
  private pivot = new Vector3();
  private readonly handle: Handle;
  private readonly place: Place;
  private readonly center: Vector3;

  constructor(handle: Handle, place: Place) {
    this.handle = handle;
    this.place = place;
    this.center = handle.center.clone().applyMatrix4(matrixOf(handle).invert());
  }

  /** The item's matrix this frame, from its handle's frame to the scene. */
  move(bone: Matrix4, { offset, fit }: Mount, adjust: Adjust, seconds: number) {
    const size = (adjust.size / 100) * fit;
    const own = new Matrix4()
      .makeTranslation(0, 0, adjust.slide / 100)
      .multiply(new Matrix4().makeRotationZ((adjust.turn * Math.PI) / 180))
      .multiply(new Matrix4().makeRotationY(adjust.flip ? Math.PI : 0));
    const held = bone.clone().multiply(offset).multiply(own);
    const pivot = new Vector3();
    const turn = new Quaternion();
    held.decompose(pivot, turn, new Vector3());
    const scale = new Vector3(size, size, size);
    const hangs = this.handle.kind === "hang";
    const worn = this.handle.kind === "pack";
    if (!hangs && !worn) return held.compose(pivot, turn, scale);
    const out = new Vector3(0, 1, 0).applyQuaternion(turn);
    if (hangs) {
      // Upright, whichever way the hand or the belt turns.
      out.setY(0);
      if (out.lengthSq() < 1e-6) out.set(0, 0, 1);
      out.normalize();
      const upright = frame(new Vector3(), new Vector3(0, 1, 0), out);
      turn
        .setFromRotationMatrix(matrixOf(upright))
        .multiply(
          new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), (adjust.turn * Math.PI) / 180),
        );
    } else pivot.add(new Vector3(0, 0, STRAPS).applyQuaternion(turn));
    const rest = this.center.clone().multiplyScalar(size);
    if (worn) rest.z -= STRAPS;
    rest.applyQuaternion(turn);
    const length = Math.max(rest.length(), 0.03);
    this.swing(pivot, rest, length, hangs, out, seconds);
    turn.premultiply(
      new Quaternion().setFromUnitVectors(
        rest.clone().normalize(),
        this.at!.clone().sub(pivot).normalize(),
      ),
    );
    if (worn) pivot.sub(new Vector3(0, 0, STRAPS).applyQuaternion(turn));
    return held.compose(pivot, turn, scale);
  }

  private swing(
    pivot: Vector3,
    rest: Vector3,
    length: number,
    hangs: boolean,
    out: Vector3,
    seconds: number,
  ) {
    // A jump, as at the start of a clip that travels, would throw it.
    if (!this.at || this.pivot.distanceTo(pivot) > 0.4) {
      this.at = pivot.clone().add(rest);
      this.was.copy(this.at);
      this.pivot.copy(pivot);
      return;
    }
    const steps = Math.max(1, Math.round(seconds * 240));
    const h = seconds / steps;
    const from = this.pivot.clone();
    const drag = hangs ? 1 - 1.6 * h : 1 - 9 * h;
    for (let i = 1; i <= steps && h; i++) {
      const by = from.clone().lerp(pivot, i / steps);
      const speed = this.at.clone().sub(this.was).multiplyScalar(drag);
      this.was.copy(this.at);
      this.at.add(speed);
      this.at.y -= 9.8 * h * h * (hangs ? 1 : 0.35);
      if (!hangs) this.at.addScaledVector(by.clone().add(rest).sub(this.at), 260 * h * h);
      const arm = this.at.clone().sub(by);
      if (/^(hip|side)/.test(this.place)) {
        // The leg is in the way.
        const into = arm.dot(out) - 0.01;
        if (into < 0) arm.addScaledVector(out, -into);
      }
      this.at.copy(by).add(arm.setLength(length));
    }
    this.pivot.copy(pivot);
  }
}
