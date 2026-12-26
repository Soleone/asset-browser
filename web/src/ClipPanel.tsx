import { ArrowUp, ChevronDown, Info } from "lucide-react";
import { useState } from "react";
import { CategoryMenu } from "@/CategoryMenu";
import type { Listed } from "@/move-scope";
import { DIRECTIONS, type Direction, type Move, type Version, directionsOf } from "@/moves";
import { type Slot, holds, slotLabel } from "@/slots";
import { Thumb } from "@/Thumb";
import { Clipped, IconButton, Tip } from "@/Tip";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { NavButton, NavMenuContent, NavMenuTitle } from "@/components/variants/nav";

export type OpenMenu = "category" | "slot" | null;

const ARROWS: [Direction | null, string][] = [
  ["FL", "-rotate-45"],
  ["F", ""],
  ["FR", "rotate-45"],
  ["L", "-rotate-90"],
  [null, ""],
  ["R", "rotate-90"],
  ["BL", "-rotate-135"],
  ["B", "rotate-180"],
  ["BR", "rotate-135"],
];
const TURNS = ["Walk", "Run", "Crouch"];

/** What the playing animation is: its files, its category and where it goes in the set. */
export function ClipPanel({
  playing: { move, version },
  packTitle,
  slot,
  slots,
  setName,
  moves,
  similar,
  suggested,
  menu,
  onMenu,
  onPlay,
  onAssign,
  onCategory,
  onSimilar,
  onDetails,
}: {
  playing: Listed;
  packTitle: (pack: string) => string;
  /** Where Assign puts it, undefined when that has to be chosen. */
  slot: string | undefined;
  slots: Slot[];
  setName: string | undefined;
  moves: Move[];
  /** What looks like it, the closest first. */
  similar: Listed[];
  suggested?: string;
  menu: OpenMenu;
  onMenu: (menu: OpenMenu) => void;
  onPlay: (listed: Listed) => void;
  /** Undefined where nothing can be saved, as onCategory. */
  onAssign?: (slot: string) => void;
  onCategory?: (category: string, one: boolean) => void;
  onSimilar: () => void;
  /** Undefined for an animation in the character's own file. */
  onDetails?: () => void;
}) {
  const { clip } = version;
  const target = slots.find(({ name }) => name === slot);
  const assigned = target !== undefined && holds(target, move, version);
  const directions = directionsOf(move, version);
  const toward = (direction: Direction) =>
    directions.get(direction) ?? move.versions.find((other) => other.direction === direction);
  const ways = new Set(move.versions.flatMap(({ direction }) => direction ?? []));
  const takes = move.versions.filter(({ direction }) => direction === version.direction);
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex items-center gap-1">
          <h2 className="min-w-0 flex-1 text-lg font-medium">{move.title}</h2>
          {onDetails && (
            <IconButton label="Details of this file" size="icon-sm" onClick={onDetails}>
              <Info />
            </IconButton>
          )}
        </div>
        {clip.name !== move.title && <Clipped text={clip.name} className="text-muted-foreground" />}
        <p className="truncate text-muted-foreground">
          {packTitle(clip.pack)}
          {clip.seconds && ` · ${clip.seconds.toFixed(1)} s`}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground">
          {move.was ? "Category, set by you" : "Category"}
        </span>
        <span className="font-medium">{move.category}</span>
        {onCategory && (
          <CategoryMenu
            open={menu === "category"}
            onOpenChange={(open) => onMenu(open ? "category" : null)}
            trigger={
              <Button variant="outline" size="sm">
                Change <Kbd>C</Kbd>
              </Button>
            }
            chosen={[move]}
            moves={moves}
            suggested={suggested}
            onChoose={onCategory}
          />
        )}
      </div>
      {onAssign && (
        <ButtonGroup className="w-full" aria-label="Assign to the set">
          <Button
            variant={assigned ? "outline" : "default"}
            className="min-w-0 flex-1"
            disabled={assigned}
            onClick={() => (slot ? onAssign(slot) : onMenu("slot"))}
          >
            <span className="truncate">
              {!slot
                ? "Assign to…"
                : assigned
                  ? `Assigned to ${slotLabel(slot)}`
                  : `${target?.clips.length ? "Replace" : "Assign to"} ${slotLabel(slot)}`}
            </span>
            {!assigned && <Kbd>A</Kbd>}
          </Button>
          <SlotMenu
            open={menu === "slot"}
            assigned={assigned}
            onOpenChange={(open) => onMenu(open ? "slot" : null)}
            slots={slots}
            setName={setName}
            playing={{ move, version }}
            onAssign={onAssign}
          />
        </ButtonGroup>
      )}
      {ways.size > 1 ? (
        <div className="flex items-center gap-3">
          <div role="group" aria-label="Directions" className="grid shrink-0 grid-cols-3 gap-0.5">
            {ARROWS.map(([direction, turn]) => {
              const to = direction && toward(direction);
              if (!direction || !to)
                return (
                  <span key={direction ?? "middle"} className="grid size-7 place-items-center">
                    {direction && (
                      <ArrowUp aria-hidden className={`size-4 text-muted-foreground/30 ${turn}`} />
                    )}
                  </span>
                );
              return (
                <IconButton
                  key={direction}
                  size="icon-sm"
                  label={to.clip.name}
                  aria-label={DIRECTIONS[direction]}
                  aria-pressed={version.direction === direction}
                  variant={version.direction === direction ? "secondary" : "ghost"}
                  onClick={() => onPlay({ move, version: to })}
                >
                  <ArrowUp className={turn} />
                </IconButton>
              );
            })}
          </div>
          {ways.size > 2 && (
            <p className="text-xs text-muted-foreground">
              {ways.size} directions, each its own file. They are assigned together, and the game
              plays the one that matches where the character goes.
            </p>
          )}
        </div>
      ) : (
        TURNS.includes(move.category) &&
        !/idle/i.test(move.title) && (
          <p className="text-xs text-muted-foreground">
            One direction only. The character turns to face where it goes.
          </p>
        )
      )}
      {takes.length > 1 && (
        <div role="group" aria-label="Versions" className="flex flex-wrap gap-1">
          {labelled(takes).map(([take, label]) => (
            <Tip key={take.clip.path} label={take.clip.name}>
              <Button
                size="xs"
                variant={take === version ? "secondary" : "outline"}
                aria-pressed={take === version}
                onClick={() => onPlay({ move, version: take })}
              >
                {label}
              </Button>
            </Tip>
          ))}
        </div>
      )}
      {similar.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="flex items-center justify-between text-xs text-muted-foreground">
            Similar
            <Button variant="ghost" size="xs" onClick={onSimilar}>
              Show all <Kbd>S</Kbd>
            </Button>
          </h3>
          <div className="grid grid-cols-4 gap-1.5">
            {similar.slice(0, 4).map((listed) => (
              <button
                key={listed.move.key}
                type="button"
                className="flex min-w-0 flex-col gap-1 rounded-md text-left text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onPlay(listed)}
              >
                <span className="overflow-hidden rounded-md">
                  <Thumb asset={listed.version.clip} />
                </span>
                <Clipped text={listed.move.title} />
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/** The versions with a name each, a number where two would read the same. */
function labelled(versions: Version[]) {
  const seen = new Map<string, number>();
  return versions.map((version) => {
    const label = version.label || "Plain";
    const count = (seen.get(label) ?? 0) + 1;
    seen.set(label, count);
    return [version, count > 1 ? `${label} (${count})` : label] as const;
  });
}

function SlotMenu({
  open,
  onOpenChange,
  assigned,
  slots,
  setName,
  playing: { move, version },
  onAssign,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assigned: boolean;
  slots: Slot[];
  setName: string | undefined;
  playing: Listed;
  onAssign: (slot: string) => void;
}) {
  const [typed, setTyped] = useState("");
  const assign = (slot: string) => {
    onOpenChange(false);
    setTyped("");
    onAssign(slot);
  };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={<Button size="icon" variant={assigned ? "outline" : "default"} />}
        aria-label="Assign to another slot"
      >
        <ChevronDown />
      </PopoverTrigger>
      <NavMenuContent align="end">
        <NavMenuTitle>{setName ? `In “${setName}”` : "In a new set"}</NavMenuTitle>
        {slots.map((slot) => {
          const here = holds(slot, move, version);
          return (
            <NavButton key={slot.name} disabled={here} onClick={() => assign(slot.name)}>
              {slotLabel(slot.name)}
              <span className="ml-auto truncate text-xs text-muted-foreground">
                {here ? "this one" : slot.clips.length ? "assigned" : "empty"}
              </span>
            </NavButton>
          );
        })}
        <form
          className="p-1"
          onSubmit={(event) => {
            event.preventDefault();
            const name = typed.trim();
            if (!name) return;
            const known = slots.find((slot) => slot.name.toLowerCase() === name.toLowerCase());
            assign(known?.name ?? name[0].toUpperCase() + name.slice(1));
          }}
        >
          <Input
            aria-label="Name a new slot"
            placeholder="New slot, such as Open door"
            autoComplete="off"
            maxLength={40}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </form>
      </NavMenuContent>
    </Popover>
  );
}
