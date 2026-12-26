import { ChevronLeft } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { type Asset, type Character, assetKey, favoriteMeshes, loadCharacters } from "@/api";
import { findCharacters } from "@/characters";
import { Clipped } from "@/Tip";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxCollection,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from "@/components/ui/combobox";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WideComboboxContent } from "@/components/variants/combobox";

export type Side = "model" | "animations";
type Row = { pack: string; path: string; name: string; previews: string[] };

const LISTED = 50;

/** Stands in for the filters while a character is open: the way back, who it is and what is shown of them. */
export function CharacterBar({
  character,
  side,
  packTitle,
  isGenerated,
  onBack,
  onCharacter,
  onSide,
}: {
  character: Asset;
  side: Side;
  packTitle: (pack: string) => string;
  isGenerated: (pack: string) => boolean;
  onBack: () => void;
  onCharacter: (character: Row) => void;
  onSide: (side: Side) => void;
}) {
  const [all, setAll] = useState<Character[]>([]);
  useEffect(() => {
    void loadCharacters().then(setAll, () => {});
  }, []);
  // Empty from the moment it is focused, so the next name can be typed at once.
  const [typed, setTyped] = useState<string | null>(null);
  const on = all.find((other) => assetKey(other) === assetKey(character))?.on;
  const groups = useMemo(() => {
    const isCurrent = (other: Character) => assetKey(other) === assetKey(character);
    const found = findCharacters(all, typed ?? "", {
      on,
      favorites: favoriteMeshes(),
      packTitle,
      isGenerated,
    }).slice(0, LISTED);
    const near = found
      .filter((other) => other.on === on)
      .sort((a, b) => (typed ? 0 : Number(isCurrent(b)) - Number(isCurrent(a))));
    const others = found.filter((other) => other.on !== on);
    return [
      { label: "Same skeleton, keeps the animation", items: near },
      { label: "Another skeleton, plays its own", items: others },
    ].filter(({ items }) => items.length);
    // Titles come with the catalog, which is there before the first character is.
    // eslint-disable-next-line react/exhaustive-deps
  }, [all, typed, on, character]);
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 max-md:order-last max-md:w-full max-md:flex-none">
      <Button variant="ghost" onClick={onBack}>
        <ChevronLeft data-icon="inline-start" />
        Results
      </Button>
      <Combobox
        items={groups}
        filter={null}
        value={character as Row}
        itemToStringLabel={({ name }: Row) => name}
        isItemEqualToValue={(a: Row, b: Row) => assetKey(a) === assetKey(b)}
        inputValue={typed ?? character.name}
        onInputValueChange={(next, { reason }) => reason === "input-change" && setTyped(next)}
        onValueChange={(next: Row | null) => {
          setTyped(null);
          if (next) onCharacter(next);
        }}
        autoHighlight={Boolean(typed)}
      >
        <ComboboxInput
          className="min-w-40 flex-1 sm:max-w-80"
          aria-label="Character"
          placeholder={character.name}
          onFocus={() => setTyped("")}
          onBlur={() => setTyped(null)}
          onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
        />
        <WideComboboxContent>
          <ComboboxEmpty>No character is called that.</ComboboxEmpty>
          <ComboboxList>
            {(group: (typeof groups)[number]) => (
              <ComboboxGroup key={group.label} items={group.items}>
                <ComboboxLabel>{group.label}</ComboboxLabel>
                <ComboboxCollection>
                  {(item: Row) => (
                    <ComboboxItem key={assetKey(item)} value={item}>
                      {item.previews[0] ? (
                        <img
                          src={item.previews[0]}
                          alt=""
                          loading="lazy"
                          className="size-9 shrink-0 rounded-md bg-muted object-contain"
                        />
                      ) : (
                        <span className="size-9 shrink-0 rounded-md bg-muted" />
                      )}
                      <span className="flex min-w-0 flex-col">
                        <Clipped text={item.name} />
                        <span className="truncate text-xs text-muted-foreground">
                          {packTitle(item.pack)}
                        </span>
                      </span>
                    </ComboboxItem>
                  )}
                </ComboboxCollection>
              </ComboboxGroup>
            )}
          </ComboboxList>
        </WideComboboxContent>
      </Combobox>
      <Tabs value={side} onValueChange={(next) => onSide(next as Side)}>
        <TabsList aria-label="What to show">
          <TabsTrigger value="model">Model</TabsTrigger>
          <TabsTrigger value="animations">Animations</TabsTrigger>
        </TabsList>
      </Tabs>
    </div>
  );
}
