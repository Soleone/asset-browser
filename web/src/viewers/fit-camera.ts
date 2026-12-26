import { Vector3 } from "three";

export type ViewDirection = readonly [number, number, number];

export const DEFAULT_VIEW_DIRECTION: ViewDirection = [0, 0.35, 1];

/** Unit direction from target to camera, or null when the camera sits on its target. */
export function viewDirection(position: Vector3, target: Vector3): ViewDirection | null {
  const offset = position.clone().sub(target);
  if (offset.lengthSq() <= 1e-12) return null;
  offset.normalize();
  return [offset.x, offset.y, offset.z];
}

/** Unit vector to place the camera along when framing a model: keeps a saved angle unless reset. */
export function fitDirection(saved: ViewDirection | null, reset = false): Vector3 {
  const [x, y, z] = !reset && saved ? saved : DEFAULT_VIEW_DIRECTION;
  const vector = new Vector3(x, y, z);
  return vector.lengthSq() > 1e-12
    ? vector.normalize()
    : new Vector3(...DEFAULT_VIEW_DIRECTION).normalize();
}
