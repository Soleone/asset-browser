import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { type FittingAsset, type Fitting, assetKey } from "@/api";
import { nameHas, rigName } from "@/clips";
import { Thumb } from "@/Thumb";
import { Tip } from "@/Tip";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";

/** Every character an animation can play on, as pictures to switch between while it plays. */
export function CharacterStrip({
  fitting: { rig, fits },
  favorites,
  current,
  onChange,
}: {
  fitting: Fitting;
  /** Asset keys of the characters listed first. */
  favorites: string[];
  /** The one it plays on, which may be a copy or a part that isn't listed. */
  current: { pack: string; path: string; name: string } | null;
  onChange: (mesh: string) => void;
}) {
  const [query, setQuery] = useState("");
  const chosen = useRef<HTMLButtonElement>(null);
  const isFavorite = (fit: FittingAsset) => favorites.includes(assetKey(fit));
  const listed = [...fits.filter(isFavorite), ...fits.filter((fit) => !isFavorite(fit))].filter(
    (fit) => nameHas(fit, query),
  );
  // Packs ship the same mannequin, so a copy from another pack counts as the listed one.
  const playing =
    current &&
    (fits.find((fit) => assetKey(fit) === assetKey(current)) ??
      fits.find((fit) => fit.name.toLowerCase() === current.name.toLowerCase()));
  const at = playing ? assetKey(playing) : "";
  useEffect(() => {
    chosen.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [at]);
  const step = (event: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!by) return;
    // The dialog steps through assets with the arrow keys.
    event.stopPropagation();
    event.preventDefault();
    const next = listed[listed.findIndex((fit) => assetKey(fit) === at) + by];
    if (!next) return;
    onChange(assetKey(next));
    const button = event.currentTarget.children[listed.indexOf(next)];
    (button as HTMLElement).focus();
  };
  return (
    <section aria-label="Characters" className="flex min-w-0 flex-col gap-2 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate">{current ? `On ${current.name}` : "Pick a character"}</p>
          <p className="truncate text-xs text-muted-foreground">
            {rig && `${rigName(rig)} · `}
            {fits.length} {fits.length === 1 ? "character" : "characters"}
          </p>
        </div>
        {playing?.close && rig && (
          <Tip
            label={`Made for the ${rigName(rig)}, which differs a little in the spine, hands and feet. Check the grip on weapons.`}
          >
            <Badge variant="outline">Close match</Badge>
          </Tip>
        )}
        {fits.length > 8 && (
          <div className="w-40 shrink-0">
            <Input
              type="search"
              aria-label="Find characters"
              placeholder="Find characters…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => event.stopPropagation()}
            />
          </div>
        )}
      </div>
      {listed.length === 0 && <p className="text-muted-foreground">No matching characters</p>}
      <div
        role="group"
        aria-label="Play on"
        className="flex gap-1.5 overflow-x-auto p-1 [scrollbar-width:thin]"
        onKeyDown={step}
      >
        {listed.map((fit) => {
          const key = assetKey(fit);
          return (
            <Tip key={key} label={fit.name}>
              <button
                type="button"
                ref={key === at ? chosen : undefined}
                aria-label={fit.name}
                aria-pressed={key === at}
                className="size-16 shrink-0 overflow-hidden rounded-md ring-1 ring-transparent transition-shadow outline-none hover:ring-ring focus-visible:ring-3 focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-primary"
                onClick={() => onChange(key)}
              >
                <Thumb asset={fit} />
              </button>
            </Tip>
          );
        })}
      </div>
    </section>
  );
}
