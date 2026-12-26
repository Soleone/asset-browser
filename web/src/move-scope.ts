import type { MotionSet } from "@/api";
import { type Move, type Version, clipIndex, kindOf, plainestFirst, searchMoves } from "@/moves";
import { categoriesFor, slotLabel } from "@/slots";

/** Which animations the page lists. */
export type Scope =
  | { by: "all" }
  | { by: "kind"; name: string }
  | { by: "category"; name: string }
  /** Those you put into another category. */
  | { by: "corrected" }
  /** What could go into a slot of the set. */
  | { by: "slot"; name: string }
  /** The names of what looks like one, the closest first. */
  | { by: "similar"; to: string; names: string[] };

/** An animation as listed: with the version that fits a search best, or else its first. */
export type Listed = { move: Move; version: Version };
type Section = { title: string; listed: Listed[] };

const first = (move: Move): Listed => ({ move, version: move.versions[0] });

function byCategory(moves: Move[]): Section[] {
  const groups = Map.groupBy(moves, ({ category }) => category);
  // Headings over a card or two each would only push the rest out of sight.
  if (moves.length < groups.size * 3) return [{ title: "", listed: moves.map(first) }];
  return [...groups].map(([category, moves]) => ({
    title: groups.size > 1 ? category : "",
    listed: moves.map(first),
  }));
}

/** The animations of a scope in sections, without titles when there is just one or they have few each. A search looks at every animation. */
export function sectionsOf(moves: Move[], scope: Scope, query: string, set?: MotionSet): Section[] {
  if (query.trim()) return [{ title: "", listed: searchMoves(moves, query).found }];
  switch (scope.by) {
    case "all":
      return byCategory(moves);
    case "kind":
      return byCategory(moves.filter(({ category }) => kindOf(category) === scope.name));
    case "category":
      return byCategory(moves.filter(({ category }) => category === scope.name));
    case "corrected":
      return byCategory(moves.filter(({ was }) => was));
    case "similar":
      return [{ title: "", listed: movesNamed(moves, scope.names) }];
    case "slot": {
      const categories = categoriesFor(scope.name);
      const fitting = moves
        .filter(({ category }) => categories.includes(category))
        .sort(plainestFirst(categories[0]));
      // Clips of one pack were made to go together.
      const packs = new Set(set?.clips.map(({ pack }) => pack));
      const known = fitting.filter(({ versions }) => packs.has(versions[0].clip.pack));
      const others = fitting.filter((move) => !known.includes(move));
      return [
        { title: known.length ? "From packs already in the set" : "", listed: known.map(first) },
        { title: known.length ? "From other packs" : "", listed: others.map(first) },
      ].filter(({ listed }) => listed.length);
    }
  }
}

/** The animations with these clips, each once. */
export function movesNamed(moves: Move[], names: string[]): Listed[] {
  const find = clipIndex(moves);
  const found = new Map<Move, Listed>();
  for (const name of names) {
    const listed = find({ pack: "", path: name });
    if (listed && !found.has(listed.move)) found.set(listed.move, listed);
  }
  return [...found.values()];
}

export function scopeTitle(scope: Scope, query: string) {
  if (query.trim()) return `“${query.trim()}”`;
  switch (scope.by) {
    case "all":
      return "All animations";
    case "corrected":
      return "Corrected by you";
    case "similar":
      return `Like ${scope.to}`;
    case "slot":
      return `Choose for ${slotLabel(scope.name)}`;
    default:
      return scope.name;
  }
}
