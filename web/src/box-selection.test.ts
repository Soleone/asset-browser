import { expect, test } from "vite-plus/test";
import { boxHits, dragBox } from "./box-selection";

const card = { left: 20, top: 40, right: 100, bottom: 80 };

test("browse.box: selects cards overlapped by the box in either drag direction", () => {
  const above = { x: 10, y: 30 };
  const inside = { x: 80, y: 50 };
  expect(boxHits(dragBox(above, inside)!, card)).toBe(true);
  expect(boxHits(dragBox(inside, above)!, card)).toBe(true);
  expect(boxHits(dragBox(above, { x: 20, y: 60 })!, card)).toBe(false);
});

test("browse.box: a click or a tiny mouse movement does not start a box", () => {
  expect(dragBox({ x: 10, y: 30 }, { x: 10, y: 30 })).toBeNull();
  expect(dragBox({ x: 10, y: 30 }, { x: 12, y: 31 })).toBeNull();
});
