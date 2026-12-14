import type { Linked } from "@/api";

// Animation packs name clips by their action, so a word in the name is enough to sort them.
const ACTIONS = [
  "Idle",
  "Walk",
  "Run",
  "Attack",
  "Jump",
  "Hit",
  "Death",
  "Crouch",
  "Turn",
  "Climb",
];

export const nameHas = (item: Linked, query: string) =>
  item.name.toLowerCase().includes(query.toLowerCase());

// Many packs ship the same Epic mannequin clips. The server lists the asset's own pack first, so its copy stays.
// shortcut: same name means same clip, until packs turn up that change a mannequin clip but keep its name.
export function uniqueNames<T extends Linked>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => !seen.has(item.name) && Boolean(seen.add(item.name)));
}

export const actionCounts = (items: Linked[]) =>
  ACTIONS.map(
    (action) => [action, items.filter((item) => nameHas(item, action)).length] as const,
  ).filter(([, count]) => count > 0);
