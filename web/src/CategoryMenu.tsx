import { type ReactElement, useState } from "react";
import { type Move, YOURS, byKind, kindOf } from "@/moves";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { NavButton, NavMenuContent, NavMenuTitle } from "@/components/variants/nav";

/** Files animations under another category, one of the list or a new one. */
export function CategoryMenu({
  open,
  onOpenChange,
  trigger,
  chosen,
  moves,
  suggested,
  onChoose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactElement;
  chosen: Move[];
  moves: Move[];
  /** Where most animations that look like it are. */
  suggested?: string;
  /** one: only the version that plays. */
  onChoose: (category: string, one: boolean) => void;
}) {
  const [typed, setTyped] = useState("");
  const [one, setOne] = useState(false);
  const only = chosen.length === 1 ? chosen[0] : undefined;
  const name = typed.trim();
  const words = name.toLowerCase();
  const kinds = byKind(moves)
    .map(({ kind, categories }) => ({
      kind,
      categories: categories.filter(
        ({ category }) =>
          category !== only?.category && `${category} ${kind}`.toLowerCase().includes(words),
      ),
    }))
    .filter(({ categories }) => categories.length);
  const known = moves.some(({ category }) => category.toLowerCase() === words);
  const fresh = name && !known ? name[0].toUpperCase() + name.slice(1) : "";
  const choose = (category: string) => {
    onOpenChange(false);
    onChoose(category, one);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        setTyped("");
        setOne(false);
      }}
    >
      <PopoverTrigger render={trigger} />
      <NavMenuContent side="right" align="start">
        <form
          className="flex flex-col gap-2 p-1"
          onSubmit={(event) => {
            event.preventDefault();
            const first = kinds[0]?.categories[0]?.category ?? fresh;
            if (name && first) choose(first);
          }}
        >
          <p className="text-xs text-muted-foreground">
            Changes it across your library, not just here.
          </p>
          <Input
            autoFocus
            aria-label="Find or name a category"
            placeholder="Find or name a category"
            autoComplete="off"
            maxLength={40}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </form>
        {!name && only?.was && (
          <NavButton onClick={() => choose(only.was!)}>Back to {only.was}</NavButton>
        )}
        {!name && suggested && suggested !== only?.category && (
          <>
            <NavMenuTitle>Similar animations are in</NavMenuTitle>
            <NavButton onClick={() => choose(suggested)}>{suggested}</NavButton>
          </>
        )}
        {kinds.map(({ kind, categories }) => (
          <div key={kind}>
            {!name && <NavMenuTitle>{kind}</NavMenuTitle>}
            {categories.map(({ category, count }) => (
              <NavButton key={category} onClick={() => choose(category)}>
                {category}
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">{count}</span>
              </NavButton>
            ))}
          </div>
        ))}
        {fresh && (
          <NavButton onClick={() => choose(fresh)}>
            New category “{fresh}”{kindOf(fresh) !== YOURS && ` in ${kindOf(fresh)}`}
          </NavButton>
        )}
        {only && only.versions.length > 1 && (
          <label className="mt-1 flex items-center gap-2 border-t px-2 py-2">
            <Checkbox checked={one} onCheckedChange={setOne} />
            Only this version, not all {only.versions.length}
          </label>
        )}
      </NavMenuContent>
    </Popover>
  );
}
