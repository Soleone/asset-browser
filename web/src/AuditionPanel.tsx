import { Suspense, lazy, useMemo, useState } from "react";
import { type Asset, SHOWCASE } from "@/api";
import { MotionSets } from "@/MotionSets";
import {
  type Chosen,
  GROUPS,
  type Group,
  clipUrl,
  clipsFor,
  inOrder,
  isFree,
  rolesIn,
  suggest,
} from "@/clips";
import { FilterSelect } from "@/FilterSelect";
import { Thumb } from "@/Thumb";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const AuditionView = lazy(() => import("@/viewers/AuditionView"));
const NONE = "none";

/** Picks a clip for each thing a character does and plays them, one group at a time. */
export function AuditionPanel({ character, clips }: { character: Asset; clips: Asset[] }) {
  const [group, setGroup] = useState<Group>("Basics");
  const [chosen, setChosen] = useState<Chosen>(() =>
    Object.fromEntries(
      GROUPS.Basics.flatMap((role) => {
        const [likeliest] = clipsFor(role, clips).matching;
        return likeliest ? [[role, clipUrl(likeliest)]] : [];
      }),
    ),
  );
  const steps = useMemo(() => inOrder(group, chosen), [group, chosen]);
  const roles = rolesIn(group, chosen);
  const empty = roles.filter((role) => !chosen[role]);
  const found = useMemo(
    () => (group === "Actions" ? {} : suggest(GROUPS[group], clips)),
    [group, clips],
  );
  const suggested = Object.fromEntries(
    empty.flatMap((role) => (found[role] ? [[role, found[role]]] : [])),
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div role="group" aria-label="Kinds of movement" className="flex flex-wrap gap-1">
        {(Object.keys(GROUPS) as Group[]).map((name) => {
          const all = rolesIn(name, chosen);
          return (
            <Button
              key={name}
              size="sm"
              variant={name === group ? "secondary" : "ghost"}
              aria-pressed={name === group}
              onClick={() => setGroup(name)}
            >
              {name}
              {all.length > 0 && (
                <span className="text-muted-foreground tabular-nums">
                  {all.filter((role) => chosen[role]).length}/{all.length}
                </span>
              )}
            </Button>
          );
        })}
      </div>
      {steps.length > 0 ? (
        <Suspense
          fallback={
            <div className="overflow-hidden rounded-lg">
              <Thumb asset={character} />
            </div>
          }
        >
          <AuditionView character={character} steps={steps} />
        </Suspense>
      ) : (
        <p className="text-sm text-muted-foreground">
          {roles.length ? "Choose a clip to play." : "Name something this character does."}
        </p>
      )}
      {Object.keys(suggested).length > 0 && (
        <div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setChosen({ ...chosen, ...suggested })}
          >
            Suggest clips
          </Button>
        </div>
      )}
      {roles.length > 0 && (
        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          {roles.map((role) => (
            <RoleClip
              key={role}
              role={role}
              clips={clips}
              value={chosen[role]}
              onChange={(url) => setChosen({ ...chosen, [role]: url })}
            />
          ))}
        </div>
      )}
      {group === "Actions" && (
        <NewAction
          chosen={chosen}
          onAdd={(name) => setChosen({ ...chosen, [name]: suggest([name], clips)[name] })}
        />
      )}
      {!SHOWCASE && <MotionSets clips={clips} chosen={chosen} onChoose={setChosen} />}
    </div>
  );
}

function RoleClip({
  role,
  clips,
  value,
  onChange,
}: {
  role: string;
  clips: Asset[];
  value: string | undefined;
  onChange: (url: string | undefined) => void;
}) {
  const items = useMemo(() => {
    const { matching, others } = clipsFor(role, clips);
    return [
      { value: NONE, label: "None" },
      ...[...matching, ...others].map((clip) => ({ value: clipUrl(clip), label: clip.name })),
    ];
  }, [role, clips]);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="truncate">{role}</span>
      <FilterSelect
        label={role}
        value={value ?? NONE}
        onChange={(url) => onChange(url === NONE ? undefined : url)}
        items={items}
      />
    </div>
  );
}

function NewAction({ chosen, onAdd }: { chosen: Chosen; onAdd: (name: string) => void }) {
  const [draft, setDraft] = useState("");
  const name = draft.trim();
  return (
    <form
      className="flex min-w-0 gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        onAdd(name);
        setDraft("");
      }}
    >
      <Input
        value={draft}
        maxLength={40}
        onChange={(event) => setDraft(event.target.value)}
        // The panel steps through assets with the arrow keys.
        onKeyDown={(event) => event.stopPropagation()}
        placeholder="Open door"
        aria-label="Action name"
        autoComplete="off"
      />
      <Button type="submit" variant="outline" disabled={!name || !isFree(name, chosen)}>
        Add action
      </Button>
    </form>
  );
}
