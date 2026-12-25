import { FlipVertical2, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  type Asset,
  type Outfit,
  type Worn,
  assetKey,
  loadOutfits,
  saveOutfit,
  searchAssets,
} from "@/api";
import { FilterSelect } from "@/FilterSelect";
import { PLACES, type Place, UNTOUCHED } from "@/gear/places";
import { Thumb } from "@/Thumb";
import { Clipped, IconButton } from "@/Tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";

const NONE = "";
const sliders = [
  { key: "slide", label: "Slide", min: -40, max: 40, unit: " cm" },
  { key: "turn", label: "Turn", min: -180, max: 180, unit: "°" },
  { key: "size", label: "Size", min: 40, max: 200, unit: "%" },
] as const;

/** Chooses what a character holds and wears, moves it, and keeps it as an outfit any character can put on. */
export function GearPanel({
  places,
  worn,
  onChange,
}: {
  /** Where it can hold or wear something, null until its shape has been read. */
  places: Place[] | null;
  worn: Worn[];
  onChange: (worn: Worn[]) => void;
}) {
  const [selected, setSelected] = useState<Place | null>(null);
  if (!places) return <p className="text-muted-foreground">Finding hands, back and head…</p>;
  if (!places.length)
    return (
      <p className="text-muted-foreground">
        This model has no bones the app knows, so nothing can be attached to it.
      </p>
    );
  const put = (place: Place, item: Worn | null) => {
    onChange([...worn.filter((other) => other.place !== place), ...(item ? [item] : [])]);
    setSelected(item ? place : null);
  };
  const current = worn.find(({ place }) => place === selected);
  const adjust = (change: Partial<Worn["adjust"]>) =>
    current &&
    onChange(
      worn.map((item) =>
        item === current ? { ...item, adjust: { ...item.adjust, ...change } } : item,
      ),
    );
  return (
    <section aria-label="Gear" className="flex min-w-0 flex-col gap-3 rounded-lg border p-3">
      <ul className="flex flex-col gap-1">
        {(Object.keys(PLACES) as Place[])
          .filter((place) => places.includes(place))
          .map((place) => {
            const item = worn.find((item) => item.place === place);
            return (
              <li
                key={place}
                className="grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-1"
              >
                <span className="text-muted-foreground">{PLACES[place].name}</span>
                {item ? (
                  <Button
                    size="sm"
                    variant={selected === place ? "secondary" : "ghost"}
                    aria-pressed={selected === place}
                    onClick={() => setSelected(selected === place ? null : place)}
                  >
                    <Clipped text={item.name} />
                  </Button>
                ) : (
                  <ItemPicker
                    place={place}
                    onPick={(asset) =>
                      put(place, {
                        place,
                        pack: asset.pack,
                        path: asset.path,
                        name: asset.name,
                        adjust: UNTOUCHED,
                      })
                    }
                  />
                )}
                {item && (
                  <IconButton
                    label={`Take off ${item.name}`}
                    size="icon-sm"
                    onClick={() => put(place, null)}
                  >
                    <X />
                  </IconButton>
                )}
              </li>
            );
          })}
      </ul>
      {current && (
        // The panel steps through assets with the arrow keys.
        <div
          className="flex flex-col gap-3 border-t pt-3"
          onKeyDown={(event) => event.stopPropagation()}
        >
          {sliders.map(({ key, label, min, max, unit }) => (
            <div
              key={key}
              className="grid grid-cols-[3rem_minmax(0,1fr)_3.5rem] items-center gap-2"
            >
              <span id={`gear-${key}`}>{label}</span>
              <Slider
                aria-labelledby={`gear-${key}`}
                min={min}
                max={max}
                value={[current.adjust[key]]}
                onValueChange={(value) => adjust({ [key]: [value].flat()[0] })}
              />
              <span className="text-right text-muted-foreground tabular-nums">
                {current.adjust[key]}
                {unit}
              </span>
            </div>
          ))}
          <div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => adjust({ flip: !current.adjust.flip })}
            >
              <FlipVertical2 data-icon="inline-start" />
              Other way up
            </Button>
          </div>
        </div>
      )}
      <Outfits
        places={places}
        worn={worn}
        onOpen={(worn) => {
          onChange(worn);
          setSelected(null);
        }}
      />
    </section>
  );
}

function ItemPicker({ place, onPick }: { place: Place; onPick: (asset: Asset) => void }) {
  const words = PLACES[place].words;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(words[0]);
  const [found, setFound] = useState<Asset[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || !query.trim()) return;
    const stop = new AbortController();
    const wait = setTimeout(() => {
      searchAssets(
        {
          q: query,
          kind: "static-mesh",
          pack: "",
          skeleton: "",
          composites: "",
          in: "name,tags",
          tag: "",
          ids: "",
          labeled: "",
          offset: 0,
        },
        stop.signal,
      ).then(
        ({ results }) => {
          setError("");
          setFound(
            results
              .filter(({ media }) => media.some(({ role }) => role === "model"))
              // What you made is what you most likely came to try on.
              .toSorted(
                (a, b) =>
                  Number(Boolean(b.metadata.generated)) - Number(Boolean(a.metadata.generated)),
              ),
          );
        },
        (failed: Error) => stop.signal.aborted || setError(failed.message),
      );
    }, 200);
    return () => {
      clearTimeout(wait);
      stop.abort();
    };
  }, [open, query]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="sm" variant="outline" />}>Choose…</PopoverTrigger>
      <PopoverContent align="end">
        <Input
          type="search"
          value={query}
          aria-label={`Find something for ${PLACES[place].name.toLowerCase()}`}
          placeholder="Find an item…"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => event.stopPropagation()}
        />
        <div className="flex flex-wrap gap-1">
          {words.map((word) => (
            <Button
              key={word}
              size="xs"
              variant={query === word ? "secondary" : "ghost"}
              aria-pressed={query === word}
              onClick={() => setQuery(word)}
            >
              {word}
            </Button>
          ))}
        </div>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {found && !found.length && <p className="text-muted-foreground">Nothing found</p>}
        <ul className="grid max-h-72 grid-cols-3 gap-1.5 overflow-y-auto">
          {found?.map((asset) => (
            <li key={assetKey(asset)} className="min-w-0">
              <button
                type="button"
                className="w-full overflow-hidden rounded-md ring-1 ring-transparent outline-none hover:ring-ring focus-visible:ring-3 focus-visible:ring-ring"
                onClick={() => {
                  setOpen(false);
                  onPick(asset);
                }}
              >
                <Thumb asset={asset} />
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function Outfits({
  places,
  worn,
  onOpen,
}: {
  places: Place[];
  worn: Worn[];
  onOpen: (worn: Worn[]) => void;
}) {
  const [outfits, setOutfits] = useState<Outfit[]>([]);
  const [draft, setDraft] = useState("");
  const [opened, setOpened] = useState(NONE);
  const [error, setError] = useState("");
  useEffect(() => {
    loadOutfits().then(
      ({ outfits }) => setOutfits(outfits),
      (failed: Error) => setError(failed.message),
    );
  }, []);
  const name = draft.trim();
  const same = outfits.find((outfit) => outfit.name === name);
  const unchanged = same && JSON.stringify(inOrder(same.worn)) === JSON.stringify(inOrder(worn));
  const current = outfits.find((outfit) => outfit.name === opened);
  const fits = ({ place, gone }: Worn) => !gone && places.includes(place);
  const left = current?.worn.filter((item) => !fits(item)) ?? [];
  const run = async (outfit: Outfit, then: string) => {
    setError("");
    try {
      setOutfits((await saveOutfit(outfit)).outfits);
      setOpened(then);
    } catch (failed) {
      setError((failed as Error).message);
    }
  };
  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      {outfits.length > 0 && (
        <FilterSelect
          label="Saved outfits"
          value={opened}
          onChange={(next) => {
            const outfit = outfits.find((outfit) => outfit.name === next);
            setOpened(next);
            setDraft(next);
            if (outfit) onOpen(outfit.worn.filter(fits));
          }}
          items={[
            { value: NONE, label: "Saved outfits" },
            ...outfits.map((outfit) => ({ value: outfit.name, label: outfit.name })),
          ]}
        />
      )}
      <form
        className="flex min-w-0 gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          void run({ name, worn }, name);
        }}
      >
        <Input
          value={draft}
          maxLength={100}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => event.stopPropagation()}
          placeholder="Name this outfit"
          aria-label="Outfit name"
          autoComplete="off"
        />
        <Button
          type="submit"
          variant="outline"
          disabled={!name || !worn.length || Boolean(unchanged)}
        >
          {!same ? "Save" : unchanged ? "Saved" : "Replace"}
        </Button>
        {current && (
          // It stays on and the name stays typed, so saving again brings it back.
          <IconButton
            type="button"
            label="Delete outfit"
            onClick={() => void run({ ...current, worn: [] }, NONE)}
          >
            <Trash2 />
          </IconButton>
        )}
      </form>
      {left.length > 0 && (
        <p role="status" className="text-muted-foreground">
          Left out {left.map(({ name }) => name).join(", ")}: this character has no place for it, or
          its pack is gone.
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

const inOrder = (worn: Worn[]) =>
  worn
    .toSorted((a, b) => a.place.localeCompare(b.place))
    .map(({ place, pack, path, adjust: { slide, turn, size, flip } }) =>
      [place, pack, path, slide, turn, size, flip].join("|"),
    );
