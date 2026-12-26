import { ChevronDown, Plus, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { MotionSet } from "@/api";
import { type Move, type Version } from "@/moves";
import type { Listed } from "@/move-scope";
import { uses } from "@/sets";
import { type Slot, clipsFromPack, fillFrom, mainClip, slotLabel } from "@/slots";
import { Thumb } from "@/Thumb";
import { Clipped, Tip } from "@/Tip";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { NavButton, NavMenuContent, NavMenuTitle } from "@/components/variants/nav";

type Find = (clip: { pack: string; path: string }) => { move: Move; version: Version } | undefined;
type Naming = "new" | "copy" | "rename";

export type SetActions = {
  onUse: (set: MotionSet) => void;
  onNew: (name: string, clips: MotionSet["clips"]) => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  onFill: (clips: MotionSet["clips"], from: string, replace: boolean) => void;
  onAddToProject: () => void;
  onPlayTogether?: () => void;
};

/** The set of a character along the bottom: what it plays for each thing it does. */
export function SetStrip({
  character,
  set,
  sets,
  slots,
  find,
  aimed,
  playing,
  moves,
  packTitle,
  project,
  onSlot,
  onEmpty,
  onDrop,
  dragging,
  ...actions
}: SetActions & {
  character: { pack: string; path: string; name: string };
  /** Undefined until something is assigned. */
  set: MotionSet | undefined;
  /** Every set this character could use. */
  sets: MotionSet[];
  slots: Slot[];
  find: Find;
  /** The slot being chosen for. */
  aimed: string | undefined;
  playing: Listed | undefined;
  moves: Move[];
  packTitle: (pack: string) => string;
  project: string;
  onSlot: (slot: Slot) => void;
  onEmpty: (slot: string) => void;
  /** An animation was dropped on a slot. */
  onDrop: (slot: string) => void;
  dragging: boolean;
}) {
  const [over, setOver] = useState("");
  const others = (set?.characters.length ?? 0) - Number(set !== undefined && uses(set, character));
  const filled = slots.filter(({ clips }) => clips.length).length;
  return (
    <section
      aria-label="Animation set"
      // The button of the agent floats over the end.
      className="z-2 shrink-0 border-t bg-card text-sm max-md:sticky max-md:bottom-0 md:pr-28"
    >
      <div className="flex gap-2 overflow-x-auto p-2 [scrollbar-width:thin] max-md:pr-28">
        <div className="flex w-44 shrink-0 flex-col justify-between gap-1">
          <SetMenu set={set} sets={sets} character={character} project={project} {...actions} />
          <p className="truncate px-2 text-xs text-muted-foreground">
            {dragging
              ? "Drop on a slot to assign it"
              : `${filled} of ${slots.length} assigned${others > 0 ? `, ${others} more use it` : ""}`}
          </p>
          <div className="flex gap-1">
            <FillMenu
              set={set}
              sets={sets}
              moves={moves}
              packTitle={packTitle}
              onFill={actions.onFill}
            />
            {actions.onPlayTogether && (
              <Tip label="See how the clips go together, one after another">
                <Button variant="ghost" size="sm" onClick={actions.onPlayTogether}>
                  Try it
                </Button>
              </Tip>
            )}
          </div>
        </div>
        {slots.map((slot) => {
          const main = mainClip(slot);
          const found = main && find(main);
          const live =
            playing !== undefined &&
            slot.clips.some((clip) => find(clip)?.version === playing.version);
          const many = slot.clips.length > 1;
          return (
            <div
              key={slot.name}
              className={`group relative w-36 shrink-0 rounded-lg border ${main ? "" : "border-dashed"} ${aimed === slot.name || (over === slot.name && dragging) ? "border-primary bg-primary/10" : live ? "border-foreground" : ""}`}
              onDragOver={(event) => {
                if (!dragging) return;
                event.preventDefault();
                setOver(slot.name);
              }}
              onDragLeave={() => setOver("")}
              onDrop={(event) => {
                event.preventDefault();
                setOver("");
                onDrop(slot.name);
              }}
            >
              <button
                type="button"
                className="flex size-full min-w-0 items-center gap-2 rounded-lg p-2 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onSlot(slot)}
              >
                {found && (
                  <span className="w-10 shrink-0 overflow-hidden rounded">
                    <Thumb asset={found.version.clip} />
                  </span>
                )}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate font-medium">{slotLabel(slot.name)}</span>
                  {!main ? (
                    <span className="flex items-center gap-1 text-xs text-primary">
                      <Plus className="size-3" /> Choose
                    </span>
                  ) : found ? (
                    <Clipped
                      text={many ? `${slot.clips.length} directions` : found.move.title}
                      className="text-xs text-muted-foreground"
                    />
                  ) : (
                    <span className="text-xs text-warning">Not on this character</span>
                  )}
                </span>
              </button>
              {main && (
                <button
                  type="button"
                  aria-label={`Empty ${slotLabel(slot.name)}`}
                  className="absolute top-1 right-1 rounded bg-card p-0.5 text-muted-foreground opacity-0 outline-none group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100"
                  onClick={() => onEmpty(slot.name)}
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function SetMenu({
  set,
  sets,
  character,
  project,
  onUse,
  onNew,
  onRename,
  onDelete,
  onAddToProject,
}: Omit<SetActions, "onFill" | "onPlayTogether"> & {
  set: MotionSet | undefined;
  sets: MotionSet[];
  character: { name: string };
  project: string;
}) {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [query, setQuery] = useState("");
  const shown = sets.filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()));
  const act = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setNaming(null);
        setQuery("");
      }}
    >
      <PopoverTrigger
        render={<Button variant="ghost" className="w-full justify-start" />}
        aria-label={`Animation set: ${set?.name ?? "none yet"}. Switch, rename or add one`}
      >
        <span className="text-muted-foreground">Set</span>
        <span className="truncate">{set?.name ?? "None yet"}</span>
        <ChevronDown data-icon="inline-end" className="ml-auto" />
      </PopoverTrigger>
      <NavMenuContent align="start" side="top">
        {naming ? (
          <NameForm
            naming={naming}
            start={naming === "rename" ? set!.name : naming === "copy" ? `${set!.name} copy` : ""}
            taken={(name) =>
              sets.some(
                (other) =>
                  other.name.toLowerCase() === name.toLowerCase() &&
                  !(naming === "rename" && other === set),
              )
            }
            onCancel={() => setNaming(null)}
            onName={(name) =>
              act(() =>
                naming === "rename"
                  ? onRename(name)
                  : onNew(name, naming === "copy" ? set!.clips : []),
              )()
            }
          />
        ) : (
          <>
            {sets.length > 7 && (
              <div className="p-1">
                <Input
                  type="search"
                  aria-label="Find a set"
                  placeholder="Find a set"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
            )}
            <NavMenuTitle>Sets {character.name} can use</NavMenuTitle>
            {shown.map((other) => (
              <NavButton
                key={other.name}
                current={other === set}
                onClick={act(() => other !== set && onUse(other))}
              >
                <span className="truncate">{other.name}</span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {other === set
                    ? "in use"
                    : other.characters.length
                      ? `${other.characters.length} ${other.characters.length === 1 ? "character" : "characters"}`
                      : "not used"}
                </span>
              </NavButton>
            ))}
            {!shown.length && <Note>No set fits yet.</Note>}
            <div className="mt-1 border-t pt-1">
              <NavButton onClick={() => setNaming("new")}>New set…</NavButton>
              {set && (
                <>
                  <NavButton onClick={() => setNaming("copy")}>Duplicate this set…</NavButton>
                  <NavButton onClick={() => setNaming("rename")}>Rename this set…</NavButton>
                  <NavButton onClick={act(onAddToProject)}>
                    Add this set to {project || "a project"}…
                  </NavButton>
                  <NavButton onClick={act(onDelete)}>Delete this set</NavButton>
                </>
              )}
            </div>
          </>
        )}
      </NavMenuContent>
    </Popover>
  );
}

const Note = ({ children }: { children: ReactNode }) => (
  <p className="px-2 py-1 text-xs text-muted-foreground">{children}</p>
);

function NameForm({
  naming,
  start,
  taken,
  onCancel,
  onName,
}: {
  naming: Naming;
  start: string;
  taken: (name: string) => boolean;
  onCancel: () => void;
  onName: (name: string) => void;
}) {
  const [typed, setTyped] = useState(start);
  const name = typed.trim();
  return (
    <form
      className="flex flex-col gap-2 p-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (name && !taken(name)) onName(name);
      }}
    >
      <p className="text-xs text-muted-foreground" role={taken(name) ? "alert" : undefined}>
        {taken(name)
          ? "Another set has that name."
          : { new: "An empty set", copy: "A copy with a name of its own", rename: "Its new name" }[
              naming
            ]}
      </p>
      <Input
        autoFocus
        aria-label="Set name"
        placeholder="Such as Village watch"
        autoComplete="off"
        maxLength={100}
        value={typed}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setTyped(event.target.value)}
      />
      <div className="flex justify-end gap-1">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!name || taken(name)}>
          {naming === "rename" ? "Rename" : "Create"}
        </Button>
      </div>
    </form>
  );
}

const PACKS = 8;

function FillMenu({
  set,
  sets,
  moves,
  packTitle,
  onFill,
}: Pick<SetActions, "onFill"> & {
  set: MotionSet | undefined;
  sets: MotionSet[];
  moves: Move[];
  packTitle: (pack: string) => string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="outline" size="sm" />}>Fill from…</PopoverTrigger>
      <NavMenuContent align="start" side="top">
        {/* Mounted only while open, as it looks through every pack. */}
        <FillChoices
          set={set}
          sets={sets}
          moves={moves}
          packTitle={packTitle}
          onFill={(...fill) => {
            setOpen(false);
            onFill(...fill);
          }}
        />
      </NavMenuContent>
    </Popover>
  );
}

function FillChoices({
  set,
  sets,
  moves,
  packTitle,
  onFill,
}: Pick<SetActions, "onFill"> & {
  set: MotionSet | undefined;
  sets: MotionSet[];
  moves: Move[];
  packTitle: (pack: string) => string;
}) {
  const [replace, setReplace] = useState(false);
  const [packs] = useState(() =>
    [...new Set(moves.map(({ versions }) => versions[0].clip.pack))]
      .map((pack) => ({ name: packTitle(pack), clips: clipsFromPack(moves, pack) }))
      .filter(({ clips }) => clips.length > 1)
      .sort((a, b) => b.clips.length - a.clips.length)
      .slice(0, PACKS),
  );
  const row = ({ name, clips }: Pick<MotionSet, "name" | "clips">) => {
    const adds = fillFrom(set?.clips ?? [], clips, replace).slots;
    return (
      <NavButton key={name} disabled={!adds} onClick={() => onFill(clips, name, replace)}>
        <span className="truncate">{name}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          {adds ? `${adds} ${adds === 1 ? "slot" : "slots"}` : "nothing to add"}
        </span>
      </NavButton>
    );
  };
  const others = sets.filter((other) => other !== set && other.clips.length);
  return (
    <>
      <NavMenuTitle>Copy from another set</NavMenuTitle>
      {others.length ? others.map(row) : <Note>No other set fits yet.</Note>}
      <NavMenuTitle>Copy from one animation pack</NavMenuTitle>
      {packs.length ? packs.map(row) : <Note>No pack has more than one of these.</Note>}
      <label className="mt-1 flex items-center gap-2 border-t px-2 py-2">
        <Checkbox checked={replace} onCheckedChange={setReplace} />
        Replace what is assigned
      </label>
    </>
  );
}
