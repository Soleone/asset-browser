import { BoxGeometry, CylinderGeometry, type BufferGeometry, Matrix4, Vector3 } from "three";
import { expect, test } from "vite-plus/test";
import { findHandle } from "@/gear/handle";
import { UNTOUCHED } from "@/gear/places";
import { type Body, type Shape, matrixOf } from "@/gear/shape";
import { findSlots, giveFingers } from "@/gear/slots";
import { Hanger, mount } from "@/gear/wear";

function shapeOf(...parts: BufferGeometry[]): Shape {
  const shape: Shape = { points: [], triangles: [] };
  for (const { attributes, index } of parts) {
    const start = shape.points.length;
    for (let i = 0; i < attributes.position.count; i++)
      shape.points.push(new Vector3().fromBufferAttribute(attributes.position, i));
    for (let i = 0; i < index!.count; i += 3)
      shape.triangles.push(
        [0, 1, 2].map((k) => start + index!.getX(i + k)) as [number, number, number],
      );
  }
  return shape;
}
const sword = (thick: number) =>
  shapeOf(
    new CylinderGeometry(thick / 2, thick / 2, 0.2, 24, 20).translate(0, 0.1, 0),
    new BoxGeometry(0.2, 0.03, 0.03).translate(0, 0.21, 0),
    new BoxGeometry(0.06, 0.7, 0.01, 4, 40, 1).translate(0, 0.57, 0),
  );

/** A person of boxes, one for each bone, with separate or no fingers. */
function person(fingers: boolean): Body {
  const joints: Record<string, [number, number, number]> = {
    pelvis: [0, 0.95, 0],
    spine_05: [0, 1.3, 0],
    head: [0, 1.6, 0],
  };
  for (const [side, x] of [
    ["l", 1],
    ["r", -1],
  ] as const) {
    joints[`upperarm_${side}`] = [x * 0.2, 1.45, 0];
    joints[`lowerarm_${side}`] = [x * 0.45, 1.45, 0];
    joints[`hand_${side}`] = [x * 0.7, 1.45, 0];
    joints[`thigh_${side}`] = [x * 0.1, 0.9, 0];
    ["index", "middle", "ring", "pinky"].forEach((finger, f) =>
      [1, 2, 3].forEach((i) => {
        joints[`${finger}_0${i}_${side}`] = [x * (0.77 + i * 0.03), 1.45, 0.03 - f * 0.02];
      }),
    );
    [1, 2, 3].forEach((i) => {
      joints[`thumb_0${i}_${side}`] = [x * (0.7 + i * 0.025), 1.44 - i * 0.012, 0.05];
    });
  }
  const body: Body = { points: [], triangles: [], bones: new Map(), weights: [] };
  for (const [bone, at] of Object.entries(joints)) {
    body.bones.set(bone, { rest: new Matrix4().makeTranslation(...at), parent: null });
    const finger = /_0\d_/.test(bone);
    const size = finger ? 0.016 : /spine|pelvis/.test(bone) ? 0.3 : 0.18;
    const part = shapeOf(new BoxGeometry(size, size, size, 4, 4, 4).translate(...at));
    const start = body.points.length;
    body.points.push(...part.points);
    body.triangles.push(
      ...part.triangles.map(
        ([a, b, c]) => [a + start, b + start, c + start] as [number, number, number],
      ),
    );
    const moves = finger && !fingers ? `hand_${bone.slice(-1)}` : bone;
    body.weights.push(...part.points.map(() => new Map([[moves, 1]])));
  }
  return body;
}

test("preview.gear: a sword is held by its grip, blade up, and a grip too thick is slimmed", () => {
  const handle = findHandle(sword(0.03), "hand_r", "SM_Sword");
  expect(handle.kind).toBe("hold");
  expect(handle.origin.y).toBeGreaterThan(0.05);
  expect(handle.origin.y).toBeLessThan(0.16);
  expect(handle.up.y).toBeGreaterThan(0.99);
  expect(Math.abs(handle.out.x)).toBeGreaterThan(0.99);
  expect(handle.slim).toBeUndefined();
  const thick = findHandle(sword(0.08), "hand_r", "SM_Sword");
  const point = new Vector3(0.04, 0.1, 0);
  thick.slim!(point);
  expect(point.x).toBeCloseTo(0.02, 2);
});

test("preview.gear: the same item is worn by its place, and what hangs is hung by its top", () => {
  const box = shapeOf(new BoxGeometry(0.3, 0.4, 0.15, 6, 6, 6));
  expect(findHandle(box, "back", "SM_Crate").kind).toBe("pack");
  expect(findHandle(box, "arm_l", "SM_Crate").kind).toBe("flat");
  const lantern = findHandle(box, "hand_l", "iron-lantern-hanging_1");
  expect(lantern.kind).toBe("hang");
  expect(lantern.origin.y).toBeCloseTo(0.194, 2);
});

test("preview.gear: a person has hands, arms, hips, back and head, and hands without fingers close too", () => {
  for (const fingers of [true, false]) {
    const body = person(fingers);
    expect(giveFingers(body, "r")).toBe(!fingers);
    const slots = findSlots(body);
    expect(Object.keys(slots).toSorted()).toEqual([
      "arm_l",
      "arm_r",
      "back",
      "hand_l",
      "hand_r",
      "head",
      "hip_l",
      "hip_r",
    ]);
    expect(slots.back!.out.z).toBeCloseTo(-1);
    expect(slots.hip_l!.out.x).toBeCloseTo(1);
    const { turns } = slots.hand_r!.close!(0.015);
    expect(turns.index_01_r[1]).toBeGreaterThan(0);
  }
});

test("preview.gear: what isn't held by hands or jaws has no place on a model without bones", () => {
  expect(findSlots({ points: [], triangles: [], bones: new Map(), weights: [] })).toEqual({});
});

test("preview.gear: a lantern hangs straight down and swings when the hand moves", () => {
  const body = person(true);
  const slots = findSlots(body);
  const handle = findHandle(shapeOf(new BoxGeometry(0.1, 0.3, 0.1, 4, 8, 4)), "hand_r", "Lantern");
  const on = mount({ body, slots, mitts: [] }, "hand_r", handle, UNTOUCHED, false)!;
  const hanger = new Hanger(handle, "hand_r");
  const lean = (bone: Matrix4) =>
    Math.abs(new Vector3(0, 0, 1).transformDirection(hanger.move(bone, on, UNTOUCHED, 1 / 30)).y);
  const hand = body.bones.get("hand_r")!.rest;
  expect(lean(hand)).toBeCloseTo(1);
  expect(lean(new Matrix4().makeTranslation(0.1, 0, 0).multiply(hand))).toBeLessThan(0.99);
});

test("preview.gear-adjust: sliding moves an item along its handle and size keeps it in place", () => {
  const body = person(true);
  const handle = findHandle(sword(0.03), "hand_r", "Sword");
  const at = (adjust: typeof UNTOUCHED) => {
    const on = mount({ body, slots: findSlots(body), mitts: [] }, "hand_r", handle, adjust, false)!;
    return new Hanger(handle, "hand_r").move(body.bones.get("hand_r")!.rest, on, adjust, 0);
  };
  const origin = (m: Matrix4) => new Vector3().setFromMatrixPosition(m);
  const still = origin(at(UNTOUCHED));
  const { up } = findSlots(body).hand_r!;
  const slid = origin(at({ ...UNTOUCHED, slide: 10 })).sub(still);
  expect(slid.dot(up)).toBeCloseTo(0.1);
  expect(origin(at({ ...UNTOUCHED, turn: 90 })).distanceTo(still)).toBeCloseTo(0);
  expect(matrixOf(handle).determinant()).toBeCloseTo(1);
});
