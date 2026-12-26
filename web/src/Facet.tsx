import { ChevronDown, Settings2, Star, TextSearch, type LucideIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { FacetContent } from "@/components/variants/facet";
import { Tip } from "@/Tip";

const format = new Intl.NumberFormat();

type Item = {
  value: string;
  label: string;
  count?: number;
  thumbnailsOnly?: boolean;
  favorite?: boolean;
  source?: string;
};

/** Picks the bulk toggle label and resulting selection for the currently listed facet items. */
export function listedSelectionAction(
  selected: string[],
  visible: string[],
  { source, searched }: { source: string; searched: boolean },
) {
  const listed = new Set(visible);
  const allSelected = visible.length > 0 && visible.every((id) => selected.includes(id));
  const target = searched ? "listed" : source !== "All" ? source : "all";
  return {
    label: allSelected
      ? `Deselect ${target}`
      : target === "all"
        ? "Select all"
        : `Select all ${target}`,
    next: allSelected
      ? selected.filter((id) => !listed.has(id))
      : [...new Set([...selected, ...visible])],
  };
}

/** Names replace the selection; checkboxes edit it without closing the menu. */
export function Facet({
  label,
  icon: Icon,
  items,
  countNote,
  value,
  onChange,
  packActions,
}: {
  label: "Packs" | "Kinds" | "Search in";
  icon?: LucideIcon;
  items: Item[];
  countNote?: string;
  value: string;
  onChange: (value: string) => void;
  packActions?: {
    scopeLabel: string;
    favorites: boolean;
    toggleFavorites: () => void;
    clear: () => void;
    manage: () => void;
  };
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [source, setSource] = useState(
    (packActions && localStorage.getItem("packSource")) || "All",
  );
  const showSource = (next: string) => {
    setSource(next);
    localStorage.setItem("packSource", next);
  };
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const scope = label === "Search in";
  const noun = label.toLowerCase();
  const menuLabel = scope ? label : `Filter ${noun}`;
  const listed = value ? value.replace(/^-/, "").split(",") : [];
  // Older shared URLs can represent a filter as a list of exclusions.
  const selected = value.startsWith("-")
    ? items.filter((item) => !listed.includes(item.value)).map((item) => item.value)
    : listed;
  const summary = !selected.length
    ? packActions?.scopeLabel || undefined
    : selected.length === 1
      ? (items.find((item) => item.value === selected[0])?.label ?? selected[0])
      : `${selected.length} selected`;
  const searched = Boolean(term.trim());
  const narrowed = searched || source !== "All";
  const visible = items.filter(
    (item) =>
      (source === "All" || source === item.source) &&
      item.label.toLowerCase().includes(term.trim().toLowerCase()),
  );
  const bulkAction = listedSelectionAction(
    selected,
    visible.map((item) => item.value),
    { source, searched },
  );

  const triggerButton = (
    <PopoverTrigger
      ref={trigger}
      render={
        <Button
          variant={value || packActions?.scopeLabel ? "secondary" : "outline"}
          size={scope ? "icon" : "default"}
        />
      }
      aria-label={`${menuLabel}: ${summary ?? (scope ? "All text" : value ? "none" : "all")}`}
      title={
        scope
          ? undefined
          : selected.length
            ? `${label}: ${items
                .filter((item) => selected.includes(item.value))
                .map((item) => item.label)
                .join(", ")}`
            : summary
      }
    >
      {scope ? (
        <TextSearch />
      ) : (
        <>
          {Icon && <Icon data-icon="inline-start" className="max-xl:hidden" />}
          {label}
          {(summary || value) && (
            <span className="max-w-28 truncate text-muted-foreground">{summary ?? "None"}</span>
          )}
          <ChevronDown data-icon="inline-end" className="text-muted-foreground" />
        </>
      )}
    </PopoverTrigger>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setTerm("");
      }}
    >
      {scope ? (
        <Tip label={`${label}: ${summary ?? "All text"}`}>{triggerButton}</Tip>
      ) : (
        triggerButton
      )}
      <FacetContent
        wide={label === "Packs"}
        initialFocus={scope ? undefined : search}
        finalFocus={trigger}
      >
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle className={scope ? "ml-1" : "sr-only"}>{menuLabel}</PopoverTitle>
          {!scope && (
            <Input
              ref={search}
              type="search"
              aria-label={`Search ${noun}`}
              placeholder={`Search ${noun}…`}
              value={term}
              onChange={(event) => setTerm(event.currentTarget.value)}
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={!value && !packActions?.scopeLabel && source === "All"}
            onClick={() => {
              if (packActions) {
                showSource("All");
                packActions.clear();
              } else onChange("");
            }}
          >
            {scope ? "Reset to all text" : "Show all"}
          </Button>
        </div>
        {packActions && (
          <div role="group" aria-label="Pack source" className="flex flex-wrap gap-1">
            {["All", "Generated", "Folders", "Fab"].map((group) => (
              <Button
                key={group}
                size="sm"
                aria-pressed={group === source}
                variant={group === source ? "secondary" : "ghost"}
                onClick={() => showSource(group)}
              >
                {group}
              </Button>
            ))}
          </div>
        )}
        {packActions && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
            <Button
              size="sm"
              variant={packActions.favorites ? "default" : "outline"}
              aria-pressed={packActions.favorites}
              onClick={packActions.toggleFavorites}
            >
              <Star data-icon="inline-start" /> Favorites only
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setOpen(false);
                packActions.manage();
              }}
            >
              <Settings2 data-icon="inline-start" /> Manage packs
            </Button>
          </div>
        )}
        <div className="flex flex-wrap justify-between gap-x-3 px-1 text-xs text-muted-foreground">
          {!scope && (
            <span>
              {narrowed ? `${visible.length} of ${items.length}` : items.length} {noun}
            </span>
          )}
          <span>{scope ? "Click a field for one" : "Name for one"} · Checkboxes for several</span>
        </div>
        {!scope && visible.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => onChange(bulkAction.next.join(","))}>
            {bulkAction.label}
          </Button>
        )}
        {countNote && <p className="px-1 text-xs text-muted-foreground">{countNote}</p>}
        <ul
          aria-label={label}
          className={
            packActions
              ? "max-h-[min(28rem,calc(var(--available-height)-10rem))] min-h-0 overflow-y-auto overscroll-contain px-1"
              : "max-h-[min(28rem,calc(var(--available-height)-8rem))] min-h-0 overflow-y-auto overscroll-contain px-1"
          }
        >
          {visible.map(({ value: id, label: name, count, thumbnailsOnly, favorite }) => {
            const checked = selected.includes(id);
            return (
              <li key={id} className="flex min-w-0 items-center gap-2">
                <label className="grid min-h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md hover:bg-muted">
                  <Checkbox
                    aria-label={`Include ${name}`}
                    checked={checked}
                    onCheckedChange={(next) =>
                      onChange(
                        (next ? [...selected, id] : selected.filter((other) => other !== id)).join(
                          ",",
                        ),
                      )
                    }
                  />
                </label>
                <Button
                  variant={checked ? "secondary" : "ghost"}
                  size="sm"
                  className="min-w-0 flex-1 justify-start"
                  aria-label={
                    scope
                      ? `Search only ${name}`
                      : `Show only ${name}${label === "Kinds" && count !== undefined ? ` (${format.format(count)})` : ""}`
                  }
                  title={thumbnailsOnly ? `${name} · thumbnails only` : name}
                  onClick={() => {
                    onChange(id);
                    setOpen(false);
                  }}
                >
                  <span className="min-w-0 flex-1 truncate text-left">{name}</span>
                  {favorite && <Star className="text-muted-foreground" aria-label="Favorite" />}
                  {thumbnailsOnly && (
                    <span className="hidden shrink-0 text-xs text-muted-foreground lg:inline">
                      Thumbnails only
                    </span>
                  )}
                  {count !== undefined && (
                    <span className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                      {format.format(count)}
                    </span>
                  )}
                </Button>
              </li>
            );
          })}
          {!visible.length && <li className="px-2 py-4 text-muted-foreground">No {noun} match.</li>}
        </ul>
      </FacetContent>
    </Popover>
  );
}
