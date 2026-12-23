import { type FittingAsset, type Linked, type MotionSet, assetKey, generatedMotion } from "@/api";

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

export type Clip = Omit<FittingAsset, "previews">;

export const rigName = (rig: "ue5" | "ue4") => (rig === "ue5" ? "UE5 mannequin" : "UE4 mannequin");

export const nameHas = (item: { name: string }, query: string) =>
  item.name.toLowerCase().includes(query.toLowerCase());

// Many packs ship the same Epic mannequin clips. The server lists the asset's own pack first, so its copy stays.
// shortcut: same name means same clip, until packs turn up that change a mannequin clip but keep its name.
export function uniqueNames<T extends Linked>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => !seen.has(item.name) && Boolean(seen.add(item.name)));
}

export const actionCounts = (items: { name: string }[]) =>
  ACTIONS.map(
    (action) => [action, items.filter((item) => nameHas(item, action)).length] as const,
  ).filter(([, count]) => count > 0);

/** What a character needs, by group. Saved sets, docs/motion.md and games use these names, so renaming one breaks them. */
export const GROUPS = {
  Basics: ["Idle", "Walk", "Run", "Stop"],
  Directions: ["Walk back", "Walk left", "Walk right", "Run back", "Run left", "Run right"],
  Crouch: ["Crouch idle", "Crouch walk", "Crouch back", "Crouch left", "Crouch right"],
  Air: ["Jump", "Fall", "Land"],
  Reactions: ["Hit", "Death"],
  /** Named by whoever makes the set, such as Open door. */
  Actions: [],
} satisfies Record<string, string[]>;
export type Group = keyof typeof GROUPS;
/** A clip's file for each role. An action stays listed while it has none. */
export type Chosen = Record<string, string | undefined>;

const STANDARD: string[] = Object.values(GROUPS).flat();
const ONCE = ["Stop", "Jump", "Land", "Hit", "Death"];
const same = (a: string) => (b: string) => a.toLowerCase() === b.toLowerCase();

export const shouldLoop = (role: string) => STANDARD.includes(role) && !ONCE.includes(role);
export const isAction = (role: string) => !STANDARD.includes(role);
/** Whether a set can have an action of this name next to the roles it has. */
export const isFree = (name: string, chosen: Chosen) =>
  ![...STANDARD, ...Object.keys(chosen)].some(same(name));
export const rolesIn = (group: Group, chosen: Chosen): string[] =>
  group === "Actions" ? Object.keys(chosen).filter(isAction) : GROUPS[group];

// How packs write the words of a role. A word that isn't here is looked for as it is.
const WORDS: Record<string, RegExp> = {
  run: /run|jog/,
  back: /(?<!knock)back|bwd/,
  left: /left|_lt_/,
  right: /right|_rt_/,
  death: /death|die/,
};
const TELLING = ["crouch", "back", "left", "right"];
const says = (text: string, word: string) =>
  WORDS[word]?.test(text.toLowerCase()) ?? text.toLowerCase().includes(word);

function fits(role: string, text: string) {
  const words = role.toLowerCase().split(/\s+/);
  if (!isAction(role) && TELLING.some((word) => !words.includes(word) && says(text, word)))
    return false;
  // Packs also call it Crouch_Fwd, but a crouched run is another speed.
  if (role === "Crouch walk") return says(text, "crouch") && /walk|fwd/i.test(text);
  if (/^Crouch (back|left|right)$/.test(role) && says(text, "run")) return false;
  return words.every((word) => says(text, word));
}

/** Clips for a role, the likeliest first: those made for the character's own mannequin, by name, then by what a generated one was asked to be. */
export function clipsFor(role: string, clips: Clip[]) {
  const named = clips
    .filter((clip) => fits(role, clip.name))
    .sort(
      (a, b) =>
        Number(a.close) - Number(b.close) ||
        a.name.length - b.name.length ||
        a.name.localeCompare(b.name),
    );
  const asked = clips.filter(
    (clip) => !named.includes(clip) && fits(role, generatedMotion(clip)?.prompt ?? ""),
  );
  const matching = [...named, ...asked];
  return { matching, others: clips.filter((clip) => !matching.includes(clip)) };
}

export type Candidates = { role: string; found: Clip[] }[];
/** Clips with the pack that covers most of the roles first, since those were made to go together. */
export function byCoverage(roles: Candidates): Candidates {
  const covers = new Map<string, number>();
  for (const { found } of roles)
    for (const pack of new Set(found.map(({ pack }) => pack)))
      covers.set(pack, (covers.get(pack) ?? 0) + 1);
  return roles.map(({ role, found }) => ({
    role,
    found: found.toSorted((a, b) => covers.get(b.pack)! - covers.get(a.pack)!),
  }));
}

/** The clips worth loading to see how they move: a few by name from each pack. */
export const candidates = (roles: string[], clips: Clip[]) =>
  byCoverage(roles.map((role) => ({ role, found: clipsFor(role, clips).matching }))).map(
    ({ role, found }) => ({
      role,
      found: found
        .filter(({ pack }, i) => found.slice(0, i).filter((clip) => clip.pack === pack).length < 3)
        .slice(0, 12),
    }),
  );

export const clipUrl = (clip: Clip) => clip.media.find(({ role }) => role === "animation")!.file;

/** What a set plays on a character with these clips, and the roles whose clip it can't have. */
export function openSet(set: MotionSet, clips: Clip[]) {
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
    ) as Chosen,
    missing: found.filter(({ clip }) => !clip).map(({ role }) => role),
  };
}

const ORDER: Partial<Record<Group, string[]>> = {
  // Speeding up, slowing down and coming to a stop.
  Basics: ["Idle", "Walk", "Run", "Walk", "Stop"],
  Crouch: ["Idle", ...GROUPS.Crouch, "Crouch idle"],
  Air: ["Idle", ...GROUPS.Air],
};

/** How a group plays. A role without a clip is left out, and none plays twice in a row. */
export function inOrder(group: Group, chosen: Chosen) {
  const roles = rolesIn(group, chosen);
  if (!roles.some((role) => chosen[role])) return [];
  const order = ORDER[group] ?? roles.flatMap((role) => (chosen[role] ? ["Idle", role] : []));
  const steps = order.flatMap((role) => {
    const url = chosen[role];
    return url ? [{ role, url }] : [];
  });
  const changes = steps.filter(({ url }, i) => url !== steps.at(i - 1)!.url);
  return changes.length ? changes : steps.slice(0, 1);
}
