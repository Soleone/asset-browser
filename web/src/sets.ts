import { useEffect, useRef, useState } from "react";
import { type MotionSet, SHOWCASE, assetKey, loadMotionSets, saveMotionSet } from "@/api";
import { setNameFor } from "@/slots";

type AssetRef = { pack: string; path: string };
type SetChange = MotionSet & { was?: string };

export const uses = (set: MotionSet, character: AssetRef) =>
  set.characters.some((other) => assetKey(other) === assetKey(character));

/** The set a character uses: the one that lists it, or one that has its name and something it can play. */
export function setOf(
  sets: MotionSet[],
  character: AssetRef & { name: string },
  plays: (clip: AssetRef) => boolean,
) {
  const own = setNameFor(character.name).toLowerCase();
  return (
    sets.find((set) => uses(set, character)) ??
    sets.find(
      (set) => !set.characters.length && set.name.toLowerCase() === own && set.clips.some(plays),
    )
  );
}

/** The name, with a number when another set has it. */
export function freeName(name: string, sets: MotionSet[]) {
  const taken = (name: string) => sets.some((set) => set.name.toLowerCase() === name.toLowerCase());
  for (let i = 1; ; i++) {
    const next = i === 1 ? name : `${name} ${i}`;
    if (!taken(next)) return next;
  }
}

/** What to save so that the sets are as they were. */
export const changesBack = (before: MotionSet[], now: MotionSet[]): SetChange[] => [
  ...now
    .filter(({ name }) => !before.some((set) => set.name === name))
    .map(({ name }) => ({ name, clips: [], characters: [] })),
  ...before.filter(
    (set) => JSON.stringify(set) !== JSON.stringify(now.find(({ name }) => name === set.name)),
  ),
];

const read = () => loadMotionSets().then(({ sets }) => sets);

/** The saved sets. Changes go one after another, each from what the last one left. */
export function useMotionSets() {
  const [sets, setSets] = useState<MotionSet[]>([]);
  const last = useRef<Promise<MotionSet[]>>(undefined);
  useEffect(() => {
    if (SHOWCASE) return;
    last.current ??= read();
    void last.current.then(setSets, () => {});
  }, []);
  /** Resolves with the sets as they were before. */
  const change = async (edit: (sets: MotionSet[]) => SetChange[]) => {
    const done = (last.current ?? read()).then(async (before) => {
      let now = before;
      for (const set of edit(before)) now = (await saveMotionSet(set)).sets;
      return { before, now };
    });
    last.current = done.then(({ now }) => now, read);
    const { before, now } = await done;
    setSets(now);
    return before;
  };
  return { sets, change };
}
