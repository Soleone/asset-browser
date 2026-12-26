import { Vector3 } from "three";
import { expect, test } from "vite-plus/test";
import { DEFAULT_VIEW_DIRECTION, fitDirection, viewDirection } from "@/viewers/fit-camera";

test("preview.step: keeps the camera direction selected on the previous model", () => {
  const saved = viewDirection(new Vector3(-3, 2, -4), new Vector3(1, 2, 0));
  expect(saved).not.toBeNull();
  const dir = fitDirection(saved);
  expect(dir.x).toBeCloseTo(-Math.SQRT1_2);
  expect(dir.y).toBeCloseTo(0);
  expect(dir.z).toBeCloseTo(-Math.SQRT1_2);
});

test("preview.step: falls back to the default perspective when none is saved or camera sits on target", () => {
  const fallback = new Vector3(...DEFAULT_VIEW_DIRECTION).normalize();
  expect(viewDirection(new Vector3(1, 2, 3), new Vector3(1, 2, 3))).toBeNull();
  expect(fitDirection(null).distanceTo(fallback)).toBeCloseTo(0);
});

test("preview.zoom: framing again resets the camera back to the default perspective", () => {
  const fallback = new Vector3(...DEFAULT_VIEW_DIRECTION).normalize();
  const saved = viewDirection(new Vector3(0, 5, 0), new Vector3(0, 0, 0));
  expect(fitDirection(saved, true).distanceTo(fallback)).toBeCloseTo(0);
});
