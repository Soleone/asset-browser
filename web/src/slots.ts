import { type MotionSet, assetKey } from "@/api";
import {
  type Direction,
  type Move,
  type Version,
  DIRECTIONS,
  directionsOf,
  plainestFirst,
} from "@/moves";

type SetClip = MotionSet["clips"][number];
/** What a set holds for one thing a character does: a clip, or one for each direction it goes. */
export type Slot = { name: string; clips: SetClip[] };

/** What every set asks for, by the role it fills first. docs/motion.md names every role. */
const ASKED: Record<string, string[]> = {
  Idle: ["Idle"],
  Walk: ["Walk"],
  Run: ["Run"],
  "Crouch walk": ["Crouch"],
  Jump: ["Jump"],
  Attack: ["Attack"],
  Hit: ["Hit"],
  Death: ["Death"],
};
/** These go every way, so a set can take one direction at a time. */
const MOVING = ["Walk", "Run", "Crouch walk"];

/** The role for a direction of a slot, such as "Walk back" of Walk. */
const roleToward = (slot: string, direction: Direction) =>
  direction === "F" ? slot : `${slot.replace(/^Crouch walk$/, "Crouch")} ${DIRECTIONS[direction]}`;
const rolesOf = (slot: string) =>
  (Object.keys(DIRECTIONS) as Direction[]).map((direction) => roleToward(slot, direction));

/** Games know it as Crouch walk, but next to Crouch idle it is the crouch. */
export const slotLabel = (slot: string) => (slot === "Crouch walk" ? "Crouch" : slot);
export const categoriesFor = (slot: string) => ASKED[slot] ?? [slot];

/** The slots every set has, filled or not, then what else this one has. A creature is only asked for what it can do. */
export function slotsOf(clips: SetClip[], moves: Move[]): Slot[] {
  const asked = Object.keys(ASKED).filter(
    (slot) =>
      clips.some(({ role }) => rolesOf(slot).includes(role)) ||
      moves.some(({ category }) => categoriesFor(slot).includes(category)),
  );
  const extra = clips
    .map(({ role }) => role)
    .filter((role) => ![...MOVING, ...asked].some((slot) => rolesOf(slot).includes(role)));
  const bases = extra.filter(
    (role) => !extra.some((other) => other !== role && rolesOf(other).includes(role)),
  );
  return [...asked, ...bases].map((name) => ({
    name,
    clips: rolesOf(name).flatMap((role) => clips.find((clip) => clip.role === role) ?? []),
  }));
}

/** The clip that stands for a slot: forward, or else the first direction it has. */
export const mainClip = ({ name, clips }: Slot) =>
  clips.find(({ role }) => role === name) ?? clips.at(0);

/** The slot an animation goes into by itself, undefined when only you can tell. */
export function slotFor({ category, title }: Move) {
  if (category === "Crouch") return /idle/i.test(title) ? "Crouch idle" : "Crouch walk";
  if (category === "Fall" || category === "Land") return category;
  return Object.keys(ASKED).find((slot) => categoriesFor(slot).includes(category));
}

const entry = (role: string, { clip }: Version): SetClip => ({
  role,
  pack: clip.pack,
  path: clip.path,
});

/** What an animation puts into a slot. One that goes three ways or more goes in whole. */
function clipsOf(slot: string, move: Move, version: Version): SetClip[] {
  const directions = directionsOf(move, version);
  if (directions.size > 2) {
    const clips = [...directions].map(([direction, each]) =>
      entry(roleToward(slot, direction), each),
    );
    return directions.has("F") ? clips : [entry(slot, version), ...clips];
  }
  return [
    entry(
      version.direction && MOVING.includes(slot) ? roleToward(slot, version.direction) : slot,
      version,
    ),
  ];
}

/** Whether a slot has just what this animation would put there. */
export const holds = (slot: Slot, move: Move, version: Version) =>
  clipsOf(slot.name, move, version).every((added) =>
    slot.clips.some((clip) => clip.role === added.role && assetKey(clip) === assetKey(added)),
  );

export const emptySlot = (clips: SetClip[], slot: string) =>
  clips.filter(({ role }) => !rolesOf(slot).includes(role));

/** The set's clips with this animation in the slot. A single direction leaves the others as they are. */
export function assign(clips: SetClip[], slot: string, move: Move, version: Version) {
  const added = clipsOf(slot, move, version);
  const roles =
    added.length > 1 || !version.direction || !MOVING.includes(slot)
      ? rolesOf(slot)
      : [added[0].role];
  return [...clips.filter(({ role }) => !roles.includes(role)), ...added];
}

/** The set's clips with those of another in its empty slots, or in every slot the other fills. */
export function fillFrom(clips: SetClip[], from: SetClip[], replace: boolean) {
  const slots = slotsOf(from, []).filter((slot) => {
    const own = clips.filter(({ role }) => rolesOf(slot.name).includes(role));
    if (!own.length) return true;
    return (
      replace && JSON.stringify(own.map(assetKey)) !== JSON.stringify(slot.clips.map(assetKey))
    );
  });
  const kept = slots.reduce((rest, { name }) => emptySlot(rest, name), clips);
  return { clips: [...kept, ...slots.flatMap(({ clips }) => clips)], slots: slots.length };
}

/** One pack's own idle, walk and so on: the plainest it has of each. */
export function clipsFromPack(moves: Move[], pack: string): SetClip[] {
  return Object.keys(ASKED).flatMap((slot) => {
    const [best] = moves
      .filter(
        (move) =>
          categoriesFor(slot).includes(move.category) && move.versions[0].clip.pack === pack,
      )
      .sort(plainestFirst(categoriesFor(slot)[0]));
    return best ? clipsOf(slot, best, best.versions[0]) : [];
  });
}

/** A name for a character's first set, from a mesh's file name: SK_Town_Guard_01 and town-guard-a-human_1 are Town guard. */
export function setNameFor(character: string) {
  const words = character
    .replace(/^(SKM?|S)_/i, "")
    .replace(/_\d+$/, "")
    .split(/-(?:an?|one|the)-/)[0]
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.slice(0, 1).toUpperCase() + words.slice(1);
}
