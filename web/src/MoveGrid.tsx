import { Check } from "lucide-react";
import { type RefObject, memo, useEffect, useRef, useState } from "react";
import { assetKey } from "@/api";
import { BrowseThumb } from "@/BrowsePreview";
import { type Move, byKind, describeVersions } from "@/moves";
import type { Listed, Scope } from "@/move-scope";
import { Clipped } from "@/Tip";
import { NavButton } from "@/components/variants/nav";

const PAGE = 120;

export type CardHandlers = {
  play: (listed: Listed) => void;
  /** Adds an animation to those chosen, or with range all up to it. */
  choose: (move: Move, range: boolean) => void;
  drag: (move: Move | null) => void;
  hover: (key: string | null) => void;
};

/** The animations as cards that play. More are added as the end comes near, and up to the one playing. */
export function MoveGrid({
  sections,
  columns,
  playing,
  chosen,
  assigned,
  packTitle,
  handlers,
}: {
  sections: { title: string; listed: Listed[] }[];
  columns: string;
  /** Keys of moves, as are those chosen and assigned. */
  playing: string | undefined;
  chosen: Set<string>;
  assigned: Set<string>;
  packTitle: (pack: string) => string;
  handlers: CardHandlers;
}) {
  const [shown, setShown] = useState(PAGE);
  const end = useRef<HTMLDivElement>(null);
  const all = sections.flatMap(({ listed }) => listed);
  const at = all.findIndex(({ move }) => move.key === playing);
  const count = Math.max(shown, at + 40);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => entries.at(-1)!.isIntersecting && setShown(count + PAGE),
      { rootMargin: "600px" },
    );
    observer.observe(end.current!);
    return () => observer.disconnect();
  }, [count]);
  let before = 0;
  return (
    <>
      {sections.map(({ title, listed }) => {
        const visible = listed.slice(0, Math.max(0, count - before));
        before += listed.length;
        if (!visible.length) return null;
        return (
          <section key={title} className="flex flex-col gap-2 pb-4">
            {title && (
              // Above the canvas that draws the cards' previews.
              <h3 className="sticky top-0 z-2 bg-background py-1 text-sm font-medium max-md:static">
                {title}{" "}
                <span className="font-normal text-muted-foreground tabular-nums">
                  {listed.length.toLocaleString()}
                </span>
              </h3>
            )}
            <div className={`grid gap-2 ${columns}`}>
              {visible.map(({ move, version }) => (
                <MoveCard
                  key={move.key}
                  move={move}
                  version={version}
                  playing={move.key === playing}
                  chosen={chosen.has(move.key)}
                  assigned={assigned.has(move.key)}
                  pack={packTitle(version.clip.pack)}
                  handlers={handlers}
                />
              ))}
            </div>
          </section>
        );
      })}
      <div ref={end} hidden={count >= all.length} />
    </>
  );
}

/** Memoized, since hundreds stay on the page while another one starts to play. */
const MoveCard = memo(function MoveCard({
  move,
  version,
  playing,
  chosen,
  assigned,
  pack,
  handlers,
}: Listed & {
  playing: boolean;
  chosen: boolean;
  assigned: boolean;
  pack: string;
  handlers: CardHandlers;
}) {
  const card = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const box = card.current!.closest("main")!;
    // On a phone the whole page scrolls, and the character is at its top.
    if (playing && box.scrollHeight > box.clientHeight)
      card.current!.scrollIntoView({ block: "nearest" });
  }, [playing]);
  const note = describeVersions(move);
  return (
    <button
      ref={card}
      type="button"
      data-move={move.key}
      aria-current={playing || undefined}
      aria-pressed={chosen}
      draggable
      className="relative min-w-0 scroll-my-10 overflow-hidden rounded-lg border bg-card text-left outline-none hover:border-ring focus-visible:border-ring aria-[current]:border-foreground aria-[current]:bg-accent aria-pressed:border-primary aria-pressed:bg-accent"
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) handlers.choose(move, event.shiftKey);
        else handlers.play({ move, version });
      }}
      onPointerEnter={(event) =>
        event.pointerType !== "touch" && handlers.hover(assetKey(version.clip))
      }
      onPointerLeave={() => handlers.hover(null)}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "copyMove";
        event.dataTransfer.setData("text/plain", move.title);
        // Chrome ends a drag whose page changes as it starts.
        setTimeout(() => handlers.drag(move));
      }}
      onDragEnd={() => handlers.drag(null)}
    >
      <BrowseThumb asset={version.clip} />
      {assigned && (
        <Check
          aria-label="In the set"
          className="absolute top-1.5 right-1.5 z-2 size-5 rounded-full bg-primary p-1 text-primary-foreground"
        />
      )}
      <Clipped text={move.title} className="block px-2 pt-1.5 text-sm" />
      <span className="flex justify-between gap-2 px-2 pb-2 text-xs text-muted-foreground">
        <span className="truncate">{pack}</span>
        {note && <span className="shrink-0">{note}</span>}
      </span>
    </button>
  );
});

/** Every kind of animation with its number. The chosen one opens into its categories, as does one that dragged cards rest on. */
export function CategoryRail({
  moves,
  scope,
  dragging,
  onScope,
  onDrop,
}: {
  moves: Move[];
  scope: Scope;
  dragging: boolean;
  onScope: (scope: Scope) => void;
  onDrop: (category: string) => void;
}) {
  const [over, setOver] = useState("");
  // They stay open until the cards are dropped, so nothing moves away under the pointer.
  const [opened, setOpened] = useState<string[]>([]);
  if (!dragging && opened.length) setOpened([]);
  const resting = useRef<{ kind: string; timer: number }>(null);
  useEffect(() => () => clearTimeout(resting.current?.timer), []);
  const restOn = (kind: string) => {
    if (!dragging || resting.current?.kind === kind) return;
    clearTimeout(resting.current?.timer);
    // On the way to another kind it stays closed, or that one would move away.
    const timer = window.setTimeout(() => setOpened((now) => [...now, kind]), 400);
    resting.current = { kind, timer };
  };
  const corrected = moves.filter(({ was }) => was).length;
  const row = (label: string, count: number, to: Scope, current: boolean) => (
    <NavButton current={current} onClick={() => onScope(to)}>
      <span className="truncate">{label}</span>
      <span className="ml-auto text-xs text-muted-foreground tabular-nums">
        {count.toLocaleString()}
      </span>
    </NavButton>
  );
  return (
    <nav
      aria-label="Categories"
      className="flex flex-col gap-0.5"
      onDragLeave={({ currentTarget, relatedTarget }) => {
        if (currentTarget.contains(relatedTarget as Node | null)) return;
        clearTimeout(resting.current?.timer);
        resting.current = null;
      }}
      onDrop={() => {
        clearTimeout(resting.current?.timer);
        resting.current = null;
      }}
    >
      {dragging ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">Drop on a category to move it</p>
      ) : (
        row("All animations", moves.length, { by: "all" }, scope.by === "all")
      )}
      {byKind(moves).map(({ kind, count, categories }) => {
        const open =
          opened.includes(kind) ||
          (scope.by === "kind" && scope.name === kind) ||
          (scope.by === "category" && categories.some(({ category }) => category === scope.name));
        return (
          <div key={kind} onDragOver={() => restOn(kind)}>
            {row(
              kind,
              count,
              { by: "kind", name: kind },
              scope.by === "kind" && scope.name === kind,
            )}
            {open && (
              <div className="ml-3 border-l pl-1">
                {categories.map(({ category, count }) => (
                  <div
                    key={category}
                    className={over === category && dragging ? "rounded-md bg-primary/20" : ""}
                    onDragOver={(event) => {
                      if (!dragging) return;
                      event.preventDefault();
                      setOver(category);
                    }}
                    onDragLeave={() => setOver("")}
                    onDrop={(event) => {
                      event.preventDefault();
                      setOver("");
                      onDrop(category);
                    }}
                  >
                    {row(
                      category,
                      count,
                      { by: "category", name: category },
                      scope.by === "category" && scope.name === category,
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {corrected > 0 &&
        !dragging &&
        row("Corrected by you", corrected, { by: "corrected" }, scope.by === "corrected")}
    </nav>
  );
}

/** The card in the row above or below the given one that is closest to it, as laid out now. */
export function cardVertically(
  grid: RefObject<HTMLElement | null>,
  key: string | undefined,
  by: 1 | -1,
) {
  const cards = [...grid.current!.querySelectorAll<HTMLElement>("[data-move]")].map((card) => ({
    key: card.dataset.move!,
    rect: card.getBoundingClientRect(),
  }));
  const from = cards.find((card) => card.key === key)?.rect;
  if (!from) return undefined;
  const ahead = cards.filter(({ rect }) => (rect.top - from.top) * by > 1);
  const row = Math.min(...ahead.map(({ rect }) => (rect.top - from.top) * by));
  return ahead
    .filter(({ rect }) => (rect.top - from.top) * by < row + 1)
    .toSorted((a, b) => Math.abs(a.rect.left - from.left) - Math.abs(b.rect.left - from.left))[0]
    ?.key;
}
