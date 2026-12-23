import { Play, SquareArrowOutUpRight } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { type FittingAsset, type Fitting, assetKey } from "@/api";
import { actionCounts, nameHas, rigName } from "@/clips";
import { Clipped, IconButton } from "@/Tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// A character can fit thousands of clips, so the list grows as it is asked to.
const PAGE = 100;

/** Every clip a character can play. Choosing one plays it on the character; choosing it again stops it. */
export function ClipList({
  fitting: { rig, fits },
  playing,
  onPlay,
  onOpen,
  onTitle,
}: {
  fitting: Fitting;
  playing: FittingAsset | null;
  onPlay: (clip: FittingAsset | null) => void;
  onOpen: (clip: FittingAsset) => void;
  onTitle?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  if (!fits.length) return null;
  const matches = query ? fits.filter((clip) => nameHas(clip, query)) : fits;
  const search = (next: string) => {
    setQuery(next);
    setShown(PAGE);
  };
  const isPlaying = (clip: FittingAsset) =>
    playing !== null && assetKey(clip) === assetKey(playing);
  const step = (event: KeyboardEvent) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const next = matches.slice(0, shown)[matches.findIndex(isPlaying) + by];
    if (!next) return;
    onPlay(next);
    event.currentTarget.children[matches.indexOf(next)]!.querySelector("button")!.focus();
  };
  const title = `${rig ? `${rigName(rig)} · ` : ""}${fits.length.toLocaleString()} ${fits.length === 1 ? "clip" : "clips"}`;
  return (
    <section aria-label="Animations" className="flex min-w-0 flex-col gap-1.5">
      <h3 className="text-xs text-muted-foreground">
        {onTitle ? (
          <button
            type="button"
            className="underline-offset-4 hover:text-foreground hover:underline"
            onClick={onTitle}
          >
            {title} →
          </button>
        ) : (
          title
        )}
      </h3>
      {fits.length > 4 && (
        <>
          <Input
            type="search"
            aria-label="Find animations"
            placeholder="Find animations…"
            value={query}
            onChange={(event) => search(event.target.value)}
            onKeyDown={(event) => event.stopPropagation()}
          />
          <div className="flex flex-wrap gap-1">
            {actionCounts(fits).map(([action, count]) => (
              <Button
                key={action}
                size="xs"
                variant={query === action ? "secondary" : "ghost"}
                aria-pressed={query === action}
                onClick={() => search(query === action ? "" : action)}
              >
                {action} {count}
              </Button>
            ))}
          </div>
        </>
      )}
      {!matches.length && <p>No matching animations</p>}
      <div className="max-h-64 overflow-y-auto [scrollbar-width:thin]">
        <ul onKeyDown={step}>
          {matches.slice(0, shown).map((clip) => (
            <li key={assetKey(clip)} className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                aria-pressed={isPlaying(clip)}
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-secondary"
                onClick={() => onPlay(isPlaying(clip) ? null : clip)}
              >
                <Play className="size-3.5 shrink-0 text-muted-foreground" />
                <Clipped text={clip.name} className="flex-1" />
                {clip.close && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {rig === "ue5" ? "UE4" : "UE5"}
                  </span>
                )}
              </button>
              {isPlaying(clip) && (
                <IconButton label="Open this clip" size="icon-sm" onClick={() => onOpen(clip)}>
                  <SquareArrowOutUpRight />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
        {matches.length > shown && (
          <button
            type="button"
            className="px-1.5 py-1 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setShown(shown + PAGE)}
          >
            +{(matches.length - shown).toLocaleString()} more
          </button>
        )}
      </div>
    </section>
  );
}
