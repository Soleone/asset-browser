import { expect, test } from "vite-plus/test";
import { assetKey } from "./api";
import { referenceText, selectRange, toggleReference } from "./browse-selection";

const crate = { pack: "Market", path: "/Game/Crate.Crate" };
const torch = { pack: "Market", path: "/Game/Torch.Torch" };
const otherCrate = { ...crate, pack: "Dungeon" };

test("browse.selection: selects an inclusive range in either direction in result order", () => {
  const results = [crate, torch, otherCrate];
  expect(selectRange(results, assetKey(crate), otherCrate)).toEqual(results);
  expect(selectRange(results, assetKey(otherCrate), crate)).toEqual(results);
  expect(selectRange([torch, otherCrate], assetKey(crate), otherCrate)).toEqual([otherCrate]);
});

test("browse.selection: toggles by pack and path, even when paths match", () => {
  expect(toggleReference([crate], otherCrate)).toEqual([crate, otherCrate]);
  expect(toggleReference([crate, otherCrate], { ...crate })).toEqual([otherCrate]);
});

test("browse.reference: writes each path and pack key on its own line", () => {
  expect(referenceText([crate, otherCrate])).toBe(
    "/Game/Crate.Crate (pack: Market)\n/Game/Crate.Crate (pack: Dungeon)",
  );
});
