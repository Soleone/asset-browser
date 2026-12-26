import { expect, test } from "vite-plus/test";
import type { MotionSet } from "@/api";
import { findCharacters } from "@/characters";
import { changesBack, freeName, setOf } from "@/sets";

const guard = { pack: "own", path: "guard.glb", name: "town-guard_1" };
const set = (name: string, characters: MotionSet["characters"] = []): MotionSet => ({
  name,
  characters,
  clips: [{ role: "Idle", pack: "a", path: "Idle" }],
});

test("animations.sets: a character has the set that lists it, else an old one with its name it can play", () => {
  const named = set("Town guard");
  const other = set("Night watch", [guard]);
  expect(setOf([named, other], guard, () => true)).toBe(other);
  expect(setOf([named], guard, () => true)).toBe(named);
  expect(setOf([named], guard, () => false)).toBeUndefined();
  expect(setOf([set("Town guard", [{ pack: "x", path: "y" }])], guard, () => true)).toBe(undefined);
  expect(freeName("Town guard", [named, set("town guard 2")])).toBe("Town guard 3");
});

test("animations.undo: sets go back to how they were, also after a rename", () => {
  const before = [set("Town guard", [guard]), set("Wounded")];
  const now = [set("Night watch", [guard]), set("Wounded")];
  expect(changesBack(before, now)).toEqual([
    { name: "Night watch", clips: [], characters: [] },
    before[0],
  ]);
  expect(changesBack(before, before)).toEqual([]);
});

test("animations.switch: every word counts, names before packs, then those with the same animations", () => {
  const character = (pack: string, name: string, on: string) => ({
    pack,
    name,
    on,
    path: name,
    previews: [],
  });
  const all = [
    character("Beasts", "SK_Wolf", "wolf"),
    character("Kit", "town-guard_1", "mannequin"),
    character("Guards", "SK_Knight", "mannequin"),
  ];
  const find = (query: string) =>
    findCharacters(all, query, {
      on: "mannequin",
      favorites: [],
      packTitle: (pack) => pack,
      isGenerated: (pack) => pack === "Kit",
    }).map(({ name }) => name);
  expect(find("")).toEqual(["town-guard_1", "SK_Knight", "SK_Wolf"]);
  expect(find("guard")).toEqual(["town-guard_1", "SK_Knight"]);
  expect(find("kni guards")).toEqual(["SK_Knight"]);
});
