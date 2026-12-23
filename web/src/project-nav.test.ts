import { expect, test } from "vite-plus/test";
import { fitSidebar } from "./project-nav";

const group = (id: string) => ({ id, label: id, name: id, assets: 1 });
const groups = [
  ...Array.from({ length: 14 }, (_, i) => group(`area.${i}`)),
  group("area.0/pier"),
  ...["enemy", "item", "weapon", "thing", "rest.elsewhere", "rest.unused"].map(group),
];
const ids = (found: { id: string }[]) => found.map(({ id }) => id);

test("browse.sidebar-fit: a tall window shows every place, without its parts", () => {
  const { shown, folded, foldInventory } = fitSidebar(groups, 1000, "");
  expect(ids(shown)).toEqual(ids(groups.slice(0, 14)));
  expect(folded).toEqual([]);
  expect(foldInventory).toBe(false);
});

test("browse.sidebar-fit: places that don't fit are folded, but never the current one", () => {
  const { shown, folded } = fitSidebar(groups, 550, "area.13");
  expect(ids(shown)).toContain("area.13");
  expect(ids(folded)).not.toContain("area.13");
  expect(shown.length + folded.length).toBe(14);
});

test("browse.sidebar-fit: a very short window also folds the inventory", () => {
  expect(fitSidebar(groups, 420, "").foldInventory).toBe(true);
});
