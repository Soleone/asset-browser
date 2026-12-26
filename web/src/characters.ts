import { type Character, assetKey } from "@/api";

/**
 * The characters every word fits, those with it in their name before those with it in their pack. Of the rest, first
 * those that play the same animations, then the ones you marked, then the ones made here.
 */
export function findCharacters(
  characters: Character[],
  query: string,
  {
    on,
    favorites,
    packTitle,
    isGenerated,
  }: {
    on: string | undefined;
    favorites: string[];
    packTitle: (pack: string) => string;
    isGenerated: (pack: string) => boolean;
  },
) {
  const spaced = (text: string) => ` ${text.replace(/[_-]+/g, " ")}`.toLowerCase();
  const words = spaced(query).split(/\s+/).filter(Boolean);
  const found = characters.flatMap((character) => {
    const name = spaced(character.name);
    const pack = spaced(packTitle(character.pack));
    const points = words.map((word) =>
      name.includes(` ${word}`) ? 3 : name.includes(word) ? 2 : pack.includes(word) ? 1 : 0,
    );
    if (points.includes(0)) return [];
    const score = points.reduce<number>((sum, point) => sum + point, 0);
    const first =
      Number(favorites.includes(assetKey(character))) * 2 + Number(isGenerated(character.pack));
    return [{ character, score, near: Number(character.on === on), first }];
  });
  return found
    .sort((a, b) => b.score - a.score || b.near - a.near || b.first - a.first)
    .map(({ character }) => character);
}
