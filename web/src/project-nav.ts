import type { ProjectGroup } from "@/api";

const ROW = 28;
const HEADING = 36;
// The padding, Everything, the project's name with its margin, and Whole project.
const TOP = 16 + ROW + 40 + ROW;

export type Section = "places" | "inventory" | "rest";
const sectionOf = ({ id }: ProjectGroup): Section =>
  id.startsWith("area.") ? "places" : id.startsWith("rest.") ? "rest" : "inventory";

/** A project's groups without the parts within them. */
export const wholeGroups = (groups: ProjectGroup[], section: Section) =>
  groups.filter((group) => !group.id.includes("/") && sectionOf(group) === section);

export const partsOf = (groups: ProjectGroup[], whole: string) =>
  groups.filter(({ id }) => whole && id.startsWith(`${whole}/`));

/**
 * What the sidebar shows in its height without scrolling. Places that don't fit are folded, except the current one.
 * The inventory folds only when hardly any place would fit beside it.
 */
export function fitSidebar(groups: ProjectGroup[], height: number, current: string) {
  const places = wholeGroups(groups, "places");
  const inventory = wholeGroups(groups, "inventory");
  const headings = [places, inventory].filter((section) => section.length).length * HEADING;
  const rows = (inventoryRows: number) =>
    Math.floor(
      (height - TOP - headings) / ROW - wholeGroups(groups, "rest").length - inventoryRows,
    );
  const foldInventory = inventory.length > 1 && rows(inventory.length) < Math.min(4, places.length);
  const room = Math.max(2, rows(foldInventory ? 1 : inventory.length));
  if (places.length <= room) return { shown: places, folded: [], foldInventory };
  // One row goes to the menu of folded places.
  const first = places.slice(0, room - 1);
  const chosen = places.find(({ id }) => id === current);
  const shown = !chosen || first.includes(chosen) ? first : [...first.slice(0, -1), chosen];
  return { shown, folded: places.filter((place) => !shown.includes(place)), foldInventory };
}
