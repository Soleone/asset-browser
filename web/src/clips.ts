import { type Asset, type Linked, type MotionSet, assetKey, generatedMotion } from "@/api";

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

/** The parts of getting around, in the order they are chosen. */
export const ROLES = ["Idle", "Walk", "Run", "Stop"] as const;
export type Role = (typeof ROLES)[number];

/** Clips for a role, the likeliest first: by name, then by what a generated one was asked to be. */
export function clipsFor(role: Role, clips: Asset[]) {
  const named = clips
    .filter((clip) => nameHas(clip, role))
    .sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name));
  const asked = clips.filter(
    (clip) =>
      !named.includes(clip) &&
      generatedMotion(clip)?.prompt.toLowerCase().includes(role.toLowerCase()),
  );
  const matching = [...named, ...asked];
  return { matching, others: clips.filter((clip) => !matching.includes(clip)) };
}

export const clipUrl = (clip: Asset) => clip.media.find(({ role }) => role === "animation")!.file;

/** What a set plays on a character with these clips, and the roles whose clip it can't have. */
export function openSet(set: MotionSet, clips: Asset[]) {
  const found = set.clips.map(({ role, pack, path }) => ({
    role,
    clip:
      clips.find((clip) => assetKey(clip) === assetKey({ pack, path })) ??
      // The list holds one copy of a clip that many packs ship, maybe another pack's.
      clips.find((clip) => clip.path.split("/").at(-1) === path.split("/").at(-1)),
  }));
  return {
    chosen: Object.fromEntries(
      found.flatMap(({ role, clip }) => (clip ? [[role, clipUrl(clip)]] : [])),
    ) as Partial<Record<Role, string>>,
    missing: found.filter(({ clip }) => !clip).map(({ role }) => role),
  };
}

/** Speeding up, slowing down and coming to a stop. A role without a clip is left out, never played twice in a row. */
export function inOrder(chosen: Partial<Record<Role, string>>) {
  const steps = (["Idle", "Walk", "Run", "Walk", "Stop"] as const).flatMap((role) => {
    const url = chosen[role];
    return url ? [{ role, url }] : [];
  });
  const changes = steps.filter(({ url }, i) => url !== steps.at(i - 1)!.url);
  return changes.length ? changes : steps.slice(0, 1);
}
