import { X } from "lucide-react";
import {
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Asset,
  type Fitting,
  type MotionSet,
  SHOWCASE,
  assetKey,
  generatedMesh,
  loadFitting,
  loadSimilarClips,
  setClipCategory,
} from "@/api";
import { AssetAbout, AssetActions, type AssetHandlers } from "@/AssetAbout";
import { AuditionPanel } from "@/AuditionPanel";
import { BrowsePreviewLayer } from "@/BrowsePreview";
import { CardSizeSlider, useCardSize } from "@/CardSize";
import { CategoryMenu } from "@/CategoryMenu";
import type { Side } from "@/CharacterBar";
import { type Chosen, clipUrl, openSet, rigName } from "@/clips";
import { ClipPanel, type OpenMenu } from "@/ClipPanel";
import { FilterSelect } from "@/FilterSelect";
import { type CardHandlers, CategoryRail, MoveGrid, cardVertically } from "@/MoveGrid";
import { type Listed, type Scope, movesNamed, scopeTitle, sectionsOf } from "@/move-scope";
import {
  type Move,
  byKind,
  clipIndex,
  describeVersions,
  kindOf,
  movesOf,
  namedLike,
  searchMoves,
} from "@/moves";
import { PlayBar } from "@/PlayBar";
import { changesBack, freeName, setOf, useMotionSets, uses } from "@/sets";
import { SetStrip } from "@/SetStrip";
import {
  type Slot,
  assign,
  emptySlot,
  fillFrom,
  holds,
  setNameFor,
  slotFor,
  slotLabel,
  slotsOf,
} from "@/slots";
import { Thumb } from "@/Thumb";
import { IconButton } from "@/Tip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AnchoredDialogContent } from "@/components/variants/dialog";
import { NavButton } from "@/components/variants/nav";
import type { Playback } from "@/viewers/ModelView";

const ModelView = lazy(() => import("@/viewers/ModelView"));

type ClipRef = { pack: string; path: string };
const NOTHING: Fitting["fits"] = [];
const plural = (count: number, one: string) =>
  `${count.toLocaleString()} ${one}${count === 1 ? "" : "s"}`;
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What plays when nothing was asked for: the closest to what played on the character before, or else an idle. */
function standIn(moves: Move[], last: Pick<Move, "title" | "category"> | null) {
  const same = last && moves.filter(({ category }) => category === last.category);
  return (
    same?.find(({ title }) => title === last?.title) ??
    same?.[0] ??
    (last && moves.find(({ category }) => kindOf(category) === kindOf(last.category))) ??
    moves.find(({ category }) => category === "Idle")
  );
}

/** A character in place of the results: the model with all that is known about it, or everything it can play. */
export function CharacterPage({
  asset,
  clip,
  side,
  packTitle,
  covered,
  onClip,
  onSide,
  onBack,
  onDetails,
  onAddSetToProject,
  ...handlers
}: AssetHandlers & {
  asset: Asset;
  /** What plays, null until something is chosen. */
  clip: ClipRef | null;
  side: Side;
  packTitle: (pack: string) => string;
  /** Something is open over the page, so it rests and leaves the keys alone. */
  covered: boolean;
  onClip: (clip: ClipRef) => void;
  onSide: (side: Side) => void;
  onBack: () => void;
  /** Opens a clip's own details. */
  onDetails: (clip: ClipRef) => void;
  onAddSetToProject: (set: string) => void;
}) {
  const key = assetKey(asset);
  // The character before stays until it is known what the next one can play.
  const [loaded, setLoaded] = useState<(Fitting & { on: Asset }) | null>(null);
  const [failure, setFailure] = useState({ on: "", text: "" });
  const problem = failure.on === key ? failure.text : "";
  const loadClips = useEffectEvent((signal: AbortSignal) => loadFitting(asset, signal));
  const showClips = useEffectEvent((found: Fitting) => setLoaded({ ...found, on: asset }));
  useEffect(() => {
    const request = new AbortController();
    loadClips(request.signal).then(
      (found) => !request.signal.aborted && showClips(found),
      (failed: Error) => !request.signal.aborted && setFailure({ on: key, text: failed.message }),
    );
    return () => request.abort();
  }, [key]);
  const ready = loaded !== null && assetKey(loaded.on) === key;
  const fits = loaded?.fits ?? NOTHING;
  const moves = useMemo(() => movesOf(fits), [fits]);
  const find = useMemo(() => clipIndex(moves), [moves]);

  // A generated creature brings its own animations. They come with it into a game, so it needs no set.
  const bringsOwn = generatedMesh(asset)?.clips !== undefined;
  const hasSet = !SHOWCASE && !bringsOwn;
  const { sets, change } = useMotionSets();
  const set = setOf(sets, asset, (ref) => find(ref) !== undefined);
  const slots = useMemo(() => slotsOf(set?.clips ?? [], moves), [set, moves]);
  const usable = sets.filter(
    (other) => other === set || other.clips.some((ref) => find(ref)) || uses(other, asset),
  );

  // What played last, to find its like on a character with another skeleton.
  const [last, setLast] = useState<Pick<Move, "title" | "category"> | null>(null);
  const idle = useMemo(() => {
    const own = set?.clips.find(({ role }) => role === "Idle");
    const found = !last && own && find(own);
    if (found) return found;
    const move = standIn(moves, last);
    return move && { move, version: move.versions[0] };
  }, [set, find, moves, last]);
  const playing: Listed | undefined = (clip && find(clip)) || idle;

  const [scope, setScope] = useState<Scope>(() =>
    clip ? { by: "category", name: "" } : { by: "all" },
  );
  const [query, setQuery] = useState("");
  // Opened from an animation, the page starts with others of its category.
  if (scope.by === "category" && !scope.name && playing)
    setScope({ by: "category", name: playing.move.category });
  const sections = useMemo(() => sectionsOf(moves, scope, query, set), [moves, scope, query, set]);
  const listed = useMemo(() => sections.flatMap(({ listed }) => listed), [sections]);
  const unknown = useMemo(
    () => (query.trim() ? searchMoves(moves, query).unknown : []),
    [moves, query],
  );

  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const grid = useRef<HTMLElement | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const size = useCardSize("animationCardSize", scroller);
  const [still, setStill] = useState(() =>
    localStorage.animationCards ? localStorage.animationCards === "still" : calm(),
  );
  const hoverRef = useRef<(key: string | null) => void>(() => {});
  const playback = useRef<Playback>({ time: 0, duration: 0, speed: 1, seek: null });
  const [paused, setPaused] = useState(false);
  const [menu, setMenu] = useState<OpenMenu>(null);
  const [together, setTogether] = useState(false);
  const [chosen, setChosen] = useState(new Set<string>());
  const [moving, setMoving] = useState(false);
  const [dragging, setDragging] = useState<Move[] | null>(null);
  const labelInput = useRef<HTMLInputElement>(null);

  // ---- What just happened, and the way back from it.
  const undos = useRef<(() => Promise<unknown>)[]>([]);
  const [notice, setNotice] = useState<{
    text: string;
    action?: ReactNode;
    undoable?: boolean;
  } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.action ? 12_000 : 6_000);
    return () => clearTimeout(timer);
  }, [notice]);
  const attempt = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (failed) {
      setNotice({ text: (failed as Error).message });
    }
  };
  const undo = () => {
    const back = undos.current.pop();
    setNotice(null);
    if (back) void attempt(back);
  };

  const play = ({ move, version }: Listed) => {
    setLast({ title: move.title, category: move.category });
    onClip({ pack: version.clip.pack, path: version.clip.path });
  };
  /** Lists something else and plays the first of it, unless what plays is in there. */
  const show = (next: Scope, words = "") => {
    setScope(next);
    setQuery(words);
    setChosen(new Set());
    scroller?.scrollTo(0, 0);
    const found = sectionsOf(moves, next, words, set).flatMap(({ listed }) => listed);
    if (found.length && (words || !found.some(({ move }) => move === playing?.move)))
      play(found[0]);
  };

  // ---- The set
  const changeSet = (text: string, edit: (set: MotionSet) => MotionSet & { was?: string }) =>
    attempt(async () => {
      const before = await change((all) => {
        const own = setOf(all, asset, (ref) => find(ref) !== undefined) ?? {
          name: freeName(setNameFor(asset.name), all),
          clips: [],
          characters: [],
        };
        const mine = { pack: asset.pack, path: asset.path };
        return [edit(uses(own, asset) ? own : { ...own, characters: [...own.characters, mine] })];
      });
      undos.current.push(() => change((now) => changesBack(before, now)));
      setNotice({ text, undoable: true });
    });
  const others = set ? set.characters.length - Number(uses(set, asset)) : 0;
  const shared = others ? `, for ${plural(others + 1, "character")}` : "";
  const aimed = scope.by === "slot" ? scope.name : undefined;
  const target = playing && (aimed ?? slotFor(playing.move));
  const assignTo = (slot: string, { move, version }: Listed) => {
    const what = [move.title, describeVersions(move).replace(/.*version.*/, "")]
      .filter(Boolean)
      .join(", all ");
    void changeSet(`${what} assigned to ${slotLabel(slot)}${shared}`, (own) => ({
      ...own,
      clips: assign(own.clips, slot, move, version),
    }));
  };
  const switchTo = (next: MotionSet, text: string) =>
    changeSet(text, () => ({
      ...next,
      characters: [...next.characters, { pack: asset.pack, path: asset.path }],
    }));

  // ---- Categories
  const filed = (names: Set<string>, category: string | null) =>
    setLoaded(
      (now) =>
        now && {
          ...now,
          fits: now.fits.map((fit) =>
            names.has(fit.name.toLowerCase()) ? { ...fit, category } : fit,
          ),
        },
    );
  const file = (filing: Move[], category: string) =>
    attempt(async () => {
      const files = filing.flatMap(({ versions, category: now, was }) =>
        versions.map(({ clip }) => ({
          name: clip.name.toLowerCase(),
          before: clip.category ?? null,
          // Where the name puts it already, there is nothing to remember.
          after: category === (was ?? now) ? null : category,
        })),
      );
      const save = async (at: "before" | "after") => {
        for (const [to, some] of Map.groupBy(files, (one) => one[at])) {
          const names = some.map(({ name }) => name);
          await setClipCategory(names, to);
          filed(new Set(names), to);
        }
      };
      await save("after");
      undos.current.push(() => save("before"));
      setChosen(new Set());
      const only = filing.length === 1 ? filing[0] : undefined;
      const alike = only ? namedLike(only, moves) : [];
      setNotice({
        text: `${only?.title ?? plural(filing.length, "animation")} now in ${category}, across your library`,
        undoable: true,
        action: alike.length ? (
          <Button size="sm" variant="outline" onClick={() => void file(alike, category)}>
            Move {alike.length} more like it
          </Button>
        ) : undefined,
      });
    });

  // ---- What looks like the playing one
  const [similar, setSimilar] = useState<{ to: string; names: string[] } | null>(null);
  const playingKey = playing ? assetKey(playing.version.clip) : "";
  useEffect(() => {
    if (SHOWCASE || bringsOwn || !playingKey || side !== "animations") return;
    const request = new AbortController();
    const [pack, path] = playingKey.split("\n");
    // Stepping through the cards asks only for the one it stops at.
    const timer = setTimeout(
      () =>
        void loadSimilarClips({ pack, path }, request.signal).then(
          ({ names }) => !request.signal.aborted && setSimilar({ to: playingKey, names }),
          () => {},
        ),
      300,
    );
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [playingKey, side, bringsOwn]);
  const alike = useMemo(
    () =>
      similar && similar.to === playingKey
        ? movesNamed(moves, similar.names).filter(({ move }) => move !== playing?.move)
        : [],
    [similar, playingKey, moves, playing],
  );
  const suggested = useMemo(() => {
    const near = alike.slice(0, 12).filter(({ move }) => move.category !== "Other");
    const votes = Map.groupBy(near, ({ move }) => move.category);
    const [most] = [...votes].sort((a, b) => b[1].length - a[1].length);
    return most && most[1].length >= 6 ? most[0] : undefined;
  }, [alike]);
  const back = useRef<{ scope: Scope; query: string } | null>(null);
  const showSimilar = () => {
    if (!playing || !similar || !alike.length) return;
    if (scope.by !== "similar") back.current = { scope, query };
    show({ by: "similar", to: playing.move.title, names: similar.names });
    onSide("animations");
  };

  const cards: CardHandlers = {
    play: (listed) => {
      setChosen(new Set());
      play(listed);
      // On a phone the character is above the cards.
      scrollTo({ top: 0, behavior: calm() ? "auto" : "smooth" });
    },
    choose: (move, range) => {
      setNotice(null);
      const keys = listed.map(({ move }) => move.key);
      const from = range ? keys.indexOf([...chosen].at(-1) ?? playing?.move.key ?? "") : -1;
      const to = keys.indexOf(move.key);
      if (from >= 0) {
        const some = keys.slice(Math.min(from, to), Math.max(from, to) + 1);
        setChosen(new Set([...chosen, ...some]));
      } else {
        const next = new Set(chosen);
        if (!next.delete(move.key)) next.add(move.key);
        setChosen(next);
      }
    },
    drag: (move) =>
      setDragging(
        move && (chosen.has(move.key) ? moves.filter(({ key }) => chosen.has(key)) : [move]),
      ),
    hover: (key) => hoverRef.current(key),
  };
  const latest = useRef(cards);
  useEffect(() => {
    latest.current = cards;
  });
  // The same object for good, so a card renders only when something about it changes.
  const [stable] = useState<CardHandlers>(() => ({
    play: (listed) => latest.current.play(listed),
    choose: (move, range) => latest.current.choose(move, range),
    drag: (move) => latest.current.drag(move),
    hover: (key) => latest.current.hover(key),
  }));

  const step = (by: 1 | -1, vertical: boolean) => {
    if (vertical && side === "animations") {
      const next = cardVertically(grid, playing?.move.key, by);
      const found = listed.find(({ move }) => move.key === next);
      if (found) play(found);
      return;
    }
    const at = listed.findIndex(({ move }) => move === playing?.move);
    const next = listed[at < 0 ? 0 : at + by];
    if (next) play(next);
  };
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const at = event.target as HTMLElement;
    if (covered || together || event.ctrlKey || event.metaKey || event.altKey) return;
    if (at.closest("input, textarea, [contenteditable], [role=dialog], [role=listbox]")) return;
    const steps: Record<string, [1 | -1, boolean]> = {
      ArrowLeft: [-1, false],
      ArrowRight: [1, false],
      ArrowUp: [-1, true],
      ArrowDown: [1, true],
    };
    const keys: Record<string, (() => void) | undefined> = {
      f: () => onSide(side === "model" ? "animations" : "model"),
      z: undo,
      "/": () => {
        onSide("animations");
        // Beside the model the field is not there yet.
        if (field.current) field.current.focus();
        else setTimeout(() => field.current?.focus());
      },
      a: hasSet
        ? () => {
            if (!playing) return;
            if (!target) return setMenu("slot");
            const slot = slots.find(({ name }) => name === target);
            if (!slot || !holds(slot, playing.move, playing.version)) assignTo(target, playing);
          }
        : undefined,
      c: SHOWCASE || !playing ? undefined : () => setMenu("category"),
      s: showSimilar,
      l: side === "model" ? () => labelInput.current?.select() : undefined,
      escape: () => {
        if (chosen.size) setChosen(new Set());
        else if (scope.by === "similar" || scope.by === "slot" || query) show({ by: "all" });
        else onBack();
      },
      // A focused button keeps its own Space, but a card would only start the clip that plays already.
      " ":
        at.closest("button, [role=tab]") && !at.closest("[data-move]")
          ? undefined
          : () => setPaused((now) => !now),
    };
    const move = at.closest("[role=tablist], [role=slider]") ? undefined : steps[event.key];
    const act = move ? () => step(...move) : keys[event.key.toLowerCase()];
    if (!act) return;
    event.preventDefault();
    act();
  });
  useEffect(() => {
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const attachGrid = useCallback((element: HTMLElement | null) => {
    grid.current = element;
    setScroller(element);
  }, []);
  const assigned = useMemo(
    () => new Set(set?.clips.flatMap((ref) => find(ref)?.move.key ?? [])),
    [set, find],
  );
  const kinds = byKind(moves);
  const stage = loaded && !ready ? loaded.on : asset;
  const stagePlaying = playing?.version.clip ?? (clip && { ...clip, kind: "animation" });
  const neighbours = useMemo(() => {
    const at = listed.findIndex(({ move }) => move === playing?.move);
    return at < 0 ? [] : listed.slice(at + 1, at + 2).map(({ version }) => version.clip);
  }, [listed, playing]);
  const none = ready && !moves.length;
  return (
    <div className="flex min-w-0 flex-col md:h-[calc(100svh-var(--header-height))]">
      <div className="relative flex min-h-0 flex-1 max-md:flex-col">
        <section
          aria-label="Stage"
          className={`flex min-w-0 flex-col md:min-h-0 md:overflow-y-auto md:[scrollbar-width:thin] ${side === "model" ? "flex-1" : "md:w-80 md:shrink-0 md:border-r"}`}
        >
          <div
            className={`relative w-full shrink-0 ${side === "model" ? "h-[50svh] md:h-auto md:min-h-60 md:flex-1" : "h-[38svh] md:aspect-square md:h-auto"}`}
          >
            {/* Out of the flow, or the canvas would hold the box at the size it had. */}
            <div className="absolute inset-0 overflow-hidden">
              <Suspense fallback={<Thumb asset={asset} />}>
                <ModelView
                  asset={stage}
                  playing={stagePlaying}
                  neighbours={neighbours}
                  playback={playback}
                  covered={covered || together}
                />
              </Suspense>
            </div>
          </div>
          <div
            className={`flex w-full flex-col gap-3 p-3 ${side === "model" ? "mx-auto max-w-xl" : ""}`}
          >
            {problem && (
              <p role="alert" className="text-sm text-destructive">
                {problem}
              </p>
            )}
            {none && (
              <p className="text-sm text-muted-foreground">
                Nothing in the library plays on this skeleton.
              </p>
            )}
            {playing && (
              <>
                <PlayBar playback={playback} paused={paused} onPaused={setPaused} />
                <ClipPanel
                  playing={playing}
                  packTitle={packTitle}
                  slot={target}
                  slots={slots}
                  setName={set?.name}
                  moves={moves}
                  similar={side === "animations" ? alike : []}
                  suggested={suggested}
                  menu={menu}
                  onMenu={setMenu}
                  onPlay={play}
                  onAssign={hasSet ? (slot) => assignTo(slot, playing) : undefined}
                  onCategory={
                    SHOWCASE
                      ? undefined
                      : (category, one) =>
                          void file(
                            [one ? { ...playing.move, versions: [playing.version] } : playing.move],
                            category,
                          )
                  }
                  onSimilar={showSimilar}
                  onDetails={bringsOwn ? undefined : () => onDetails(playing.version.clip)}
                />
              </>
            )}
          </div>
        </section>
        {side === "model" ? (
          <aside className="flex min-w-0 flex-col gap-5 p-4 text-sm md:w-96 md:shrink-0 md:overflow-y-auto md:border-l md:[scrollbar-width:thin]">
            {moves.length > 0 && (
              <section className="flex flex-col gap-2">
                <h2 className="font-medium">
                  {plural(moves.length, "animation")} it can play
                  {loaded?.rig && (
                    <span className="font-normal text-muted-foreground">
                      {" "}
                      · {rigName(loaded.rig)}
                    </span>
                  )}
                </h2>
                <div className="grid grid-cols-2 gap-x-2 gap-y-0.5">
                  {[{ kind: "All animations", count: moves.length }, ...kinds].map(
                    ({ kind, count }, i) => (
                      <NavButton
                        key={kind}
                        onClick={() => {
                          show(i ? { by: "kind", name: kind } : { by: "all" });
                          onSide("animations");
                        }}
                      >
                        <span className="truncate">{kind}</span>
                        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                          {count.toLocaleString()}
                        </span>
                      </NavButton>
                    ),
                  )}
                </div>
              </section>
            )}
            <section className="flex min-w-0 flex-col gap-4">
              <div className="flex min-w-0 items-center gap-0.5">
                <h2 className="mr-auto font-medium">Details</h2>
                <AssetActions asset={asset} {...handlers} />
              </div>
              <AssetAbout
                asset={asset}
                {...handlers}
                labelInput={labelInput}
                onLabeled={() => labelInput.current?.blur()}
              />
            </section>
          </aside>
        ) : (
          <>
            <aside className="w-52 shrink-0 overflow-y-auto border-r p-2 [scrollbar-width:thin] max-lg:hidden">
              <CategoryRail
                moves={moves}
                scope={query ? { by: "similar", to: "", names: [] } : scope}
                dragging={dragging !== null && !SHOWCASE}
                onScope={(next) => show(next)}
                onDrop={(category) => dragging && void file(dragging, category)}
              />
            </aside>
            <div className="flex min-w-0 flex-1 flex-col md:min-h-0">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-3 pb-2">
                <div className="min-w-40 flex-1 sm:max-w-80">
                  <SearchField
                    fieldRef={field}
                    value={query}
                    onChange={(words) => show(scope, words)}
                    onLeave={() =>
                      grid.current?.querySelector<HTMLElement>("[data-move][aria-current]")?.focus()
                    }
                  />
                </div>
                <div className="lg:hidden">
                  <FilterSelect
                    label="Category"
                    value={"name" in scope && scope.by !== "slot" ? scope.name : ""}
                    items={[
                      { value: "", label: "All animations" },
                      ...kinds.flatMap(({ kind, categories }) => [
                        { value: kind, label: kind },
                        ...categories.map(({ category }) => ({
                          value: category,
                          label: `· ${category}`,
                        })),
                      ]),
                    ]}
                    onChange={(name) =>
                      show(
                        !name
                          ? { by: "all" }
                          : kinds.some(({ kind }) => kind === name)
                            ? { by: "kind", name }
                            : { by: "category", name },
                      )
                    }
                  />
                </div>
                <Button
                  variant={still ? "secondary" : "ghost"}
                  size="sm"
                  aria-pressed={still}
                  className="ml-auto"
                  onClick={() => {
                    localStorage.animationCards = still ? "playing" : "still";
                    setStill(!still);
                  }}
                >
                  Hold still
                </Button>
                <CardSizeSlider size={size.size} onChange={size.change} />
              </div>
              {(query || scope.by !== "all") && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-2">
                  <h2 className="font-medium">{scopeTitle(scope, query)}</h2>
                  <p role="status" className="text-sm text-muted-foreground">
                    {plural(listed.length, "animation")}
                    {unknown.length > 0 &&
                      listed.length > 0 &&
                      `. Nothing has “${unknown.join(" ")}”, so these fit the rest`}
                  </p>
                  {scope.by === "slot" && !query && (
                    <Button variant="outline" size="sm" onClick={() => show({ by: "all" })}>
                      Done
                    </Button>
                  )}
                  {scope.by === "similar" && !query && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        show(back.current?.scope ?? { by: "all" }, back.current?.query)
                      }
                    >
                      Back
                    </Button>
                  )}
                </div>
              )}
              <main
                ref={attachGrid}
                tabIndex={-1}
                className="relative min-w-0 flex-1 px-4 pb-4 outline-none md:min-h-0 md:overflow-y-auto"
              >
                {loaded && !listed.length && !none && (
                  <div className="flex flex-col items-start gap-3 py-6 text-sm text-muted-foreground">
                    {query ? `No animation has “${query.trim()}”.` : "Nothing here yet."}
                    <Button variant="outline" onClick={() => show({ by: "all" })}>
                      Show everything
                    </Button>
                  </div>
                )}
                {!loaded && !problem && (
                  <p role="status" className="py-6 text-sm text-muted-foreground">
                    Looking for what it can play…
                  </p>
                )}
                <MoveGrid
                  key={`${JSON.stringify(scope)}${query}`}
                  sections={sections}
                  columns={size.columns}
                  playing={playing?.move.key}
                  chosen={chosen}
                  assigned={assigned}
                  packTitle={packTitle}
                  handlers={stable}
                />
              </main>
            </div>
            {ready && (
              <BrowsePreviewLayer
                key={key}
                mode={covered ? "thumbnails" : still ? "hover" : "live"}
                results={listed.map(({ version }) => version.clip)}
                main={scroller}
                hoverRef={hoverRef}
              />
            )}
          </>
        )}
        {(notice || chosen.size > 0) && (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-4 max-md:fixed max-md:bottom-28">
            <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border bg-popover py-1.5 pr-1.5 pl-3 text-sm text-popover-foreground shadow-lg">
              {notice ? (
                <>
                  <span role="status">{notice.text}</span>
                  {notice.action}
                  {notice.undoable && (
                    <Button variant="ghost" size="sm" onClick={undo}>
                      Undo
                    </Button>
                  )}
                  <IconButton label="Dismiss" size="icon-sm" onClick={() => setNotice(null)}>
                    <X />
                  </IconButton>
                </>
              ) : (
                <>
                  <span role="status">{plural(chosen.size, "animation")} chosen</span>
                  {!SHOWCASE && (
                    <CategoryMenu
                      open={moving}
                      onOpenChange={setMoving}
                      trigger={
                        <Button variant="outline" size="sm">
                          Change category…
                        </Button>
                      }
                      chosen={moves.filter(({ key }) => chosen.has(key))}
                      moves={moves}
                      onChoose={(category) =>
                        void file(
                          moves.filter(({ key }) => chosen.has(key)),
                          category,
                        )
                      }
                    />
                  )}
                  <IconButton
                    label="Clear selection"
                    size="icon-sm"
                    onClick={() => setChosen(new Set())}
                  >
                    <X />
                  </IconButton>
                </>
              )}
            </div>
          </div>
        )}
      </div>
      {hasSet && moves.length > 0 && (
        <SetStrip
          character={asset}
          set={set}
          sets={usable}
          slots={slots}
          find={find}
          aimed={aimed}
          playing={playing}
          moves={moves}
          packTitle={packTitle}
          project={handlers.project}
          dragging={dragging !== null}
          onSlot={(slot: Slot) => {
            const own = slot.clips.map(find).find((found) => found !== undefined);
            // Beside the model a filled slot just plays. Beside the cards it shows what else could go there.
            if (side === "model" && own) return play(own);
            show({ by: "slot", name: slot.name });
            if (own) play(own);
            onSide("animations");
          }}
          onEmpty={(slot) =>
            void changeSet(`${slotLabel(slot)} is empty again${shared}`, (own) => ({
              ...own,
              clips: emptySlot(own.clips, slot),
            }))
          }
          onDrop={(slot) => {
            const [move] = dragging ?? [];
            const dropped = move && listed.find((one) => one.move.key === move.key);
            if (!dropped) return;
            play(dropped);
            assignTo(slot, dropped);
          }}
          onUse={(next) => void switchTo(next, `${asset.name} now uses “${next.name}”`)}
          onNew={(name, clips) =>
            void switchTo({ name, clips, characters: [] }, `${asset.name} now uses “${name}”`)
          }
          onRename={(name) =>
            void changeSet(`The set is called “${name}” now`, (own) => ({
              ...own,
              name,
              was: own.name,
            }))
          }
          onDelete={() =>
            void changeSet(`Deleted “${set?.name}”`, (own) => ({
              ...own,
              clips: [],
              characters: [],
            }))
          }
          onFill={(clips, from, replace) =>
            void changeSet(`Filled from ${from}${shared}`, (own) => ({
              ...own,
              clips: fillFrom(own.clips, clips, replace).clips,
            }))
          }
          onAddToProject={() => set && onAddSetToProject(set.name)}
          onPlayTogether={loaded?.rig && ready ? () => setTogether(true) : undefined}
        />
      )}
      {together && (
        <Dialog open onOpenChange={setTogether}>
          <AnchoredDialogContent className="sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>{set?.name ?? "A new set"}</DialogTitle>
              <DialogDescription>
                Its clips one after another, over a floor that shows whether the feet slide. What
                you change here changes the set.
              </DialogDescription>
            </DialogHeader>
            <AuditionPanel
              character={asset}
              clips={fits}
              start={set ? openSet(set, fits).chosen : {}}
              onChange={(next) =>
                void changeSet("Changed the set", (own) => ({
                  ...own,
                  clips: clipsChosen(own, next, fits),
                }))
              }
            />
          </AnchoredDialogContent>
        </Dialog>
      )}
    </div>
  );
}

/** The set's clips as chosen by file. One this character doesn't have stays, unless something took its place. */
function clipsChosen(set: MotionSet, chosen: Chosen, clips: Fitting["fits"]): MotionSet["clips"] {
  const { missing } = openSet(set, clips);
  const kept = set.clips.filter(({ role }) => missing.includes(role) && !chosen[role]);
  const picked = Object.entries(chosen).flatMap(([role, url]) => {
    const clip = url && clips.find((clip) => clipUrl(clip) === url);
    return clip ? [{ role, pack: clip.pack, path: clip.path }] : [];
  });
  return [...kept, ...picked];
}

/** Lists what fits a moment after typing. */
function SearchField({
  fieldRef,
  value,
  onChange,
  onLeave,
}: {
  fieldRef: React.RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (words: string) => void;
  onLeave: () => void;
}) {
  const [typed, setTyped] = useState(value);
  const [synced, setSynced] = useState(value);
  if (value !== synced) {
    setSynced(value);
    setTyped(value);
  }
  const commit = useEffectEvent(onChange);
  useEffect(() => {
    if (typed === value) return;
    const timer = setTimeout(() => commit(typed), 150);
    return () => clearTimeout(timer);
  }, [typed, value]);
  return (
    <Input
      ref={fieldRef}
      type="search"
      aria-label="Search animations"
      placeholder="Try sneak left"
      autoComplete="off"
      value={typed}
      onChange={(event) => setTyped(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setTyped("");
          event.currentTarget.blur();
        }
        if (event.key === "Enter" || event.key === "ArrowDown") {
          event.preventDefault();
          event.currentTarget.blur();
          if (typed !== value) onChange(typed);
          // The cards of what was just typed come first.
          setTimeout(onLeave);
        }
      }}
    />
  );
}
