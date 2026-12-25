import { Check, Copy, FolderCheck, FolderMinus, FolderPlus, NotebookPen, Star } from "lucide-react";
import { type ReactElement, memo, useLayoutEffect, useRef, useState } from "react";
import { type Asset, SHOWCASE, assetCopyPath, assetKey, canAddToProject } from "@/api";
import { BrowseThumb, has3d } from "@/BrowsePreview";
import { KindIcon } from "@/KindIcon";
import { shownLabel } from "@/Labels";
import { StepDot } from "@/Steps";
import { Clipped, Tip } from "@/Tip";

type CardHandlers = {
  /** from: where the card sits on screen. */
  open: (asset: Asset, from: DOMRect) => void;
  select: (asset: Asset, range: boolean) => void;
  /** Returns the text to drag. */
  startDrag: (asset: Asset) => string;
  endDrag: () => void;
  hover: (key: string | null) => void;
  playSound: (asset: Asset) => void;
  stopSound: () => void;
  togglePick: (asset: Asset) => void;
  addToProject: (asset: Asset) => void;
  removeFromProject: (asset: Asset) => void;
};

/** Handlers that stay the same object while calling the latest render's, so they never make a card render again. */
export function useCardHandlers(handlers: CardHandlers): CardHandlers {
  const latest = useRef(handlers);
  useLayoutEffect(() => {
    latest.current = handlers;
  });
  const [stable] = useState<CardHandlers>(() => ({
    open: (asset, from) => latest.current.open(asset, from),
    select: (asset, range) => latest.current.select(asset, range),
    startDrag: (asset) => latest.current.startDrag(asset),
    endDrag: () => latest.current.endDrag(),
    hover: (key) => latest.current.hover(key),
    playSound: (asset) => latest.current.playSound(asset),
    stopSound: () => latest.current.stopSound(),
    togglePick: (asset) => latest.current.togglePick(asset),
    addToProject: (asset) => latest.current.addToProject(asset),
    removeFromProject: (asset) => latest.current.removeFromProject(asset),
  }));
  return stable;
}

/** One result. Memoized, since hundreds stay on the page while typing, selecting and hovering change something else. */
export const AssetCard = memo(function AssetCard({
  asset,
  view,
  packTitle,
  selected,
  highlighted,
  picked,
  list,
  project,
  markInProject,
  handlers,
}: {
  asset: Asset;
  view: "grid" | "list";
  packTitle: string;
  selected: boolean;
  /** Selected, or in the box being dragged. */
  highlighted: boolean;
  picked: boolean;
  list: string;
  project: string;
  markInProject: boolean;
  handlers: CardHandlers;
}) {
  const key = assetKey(asset);
  const [engaged, setEngaged] = useState(false);
  const engage = () => {
    if (!engaged) setEngaged(true);
  };
  const origin = (
    <>
      <StepDot asset={asset} className="mr-1.5" />
      {asset.match === "related" ? "Related · " : ""}
      {packTitle}
    </>
  );
  return (
    <div className="group relative" onPointerEnter={engage} onFocus={engage}>
      <button
        type="button"
        aria-pressed={selected}
        data-box-asset={key}
        data-highlighted={highlighted || undefined}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.clearData();
          event.dataTransfer.effectAllowed = "copy";
          event.dataTransfer.setData("text/plain", handlers.startDrag(asset));
        }}
        onDragEnd={() => handlers.endDrag()}
        onClick={(event) => {
          if (event.shiftKey || event.ctrlKey || event.metaKey)
            handlers.select(asset, event.shiftKey);
          else handlers.open(asset, event.currentTarget.getBoundingClientRect());
        }}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch" && has3d(asset)) handlers.hover(key);
        }}
        onPointerLeave={() => handlers.hover(null)}
        onMouseEnter={() => handlers.playSound(asset)}
        onMouseLeave={() => handlers.stopSound()}
        className={`relative size-full overflow-hidden rounded-lg border bg-card text-left hover:border-ring data-highlighted:border-primary data-highlighted:bg-accent ${view === "list" ? `flex items-center gap-3 p-2 pr-28` : "block"}`}
      >
        <span className="absolute top-1.5 left-1.5 z-10 flex gap-1">
          <KindIcon asset={asset} className="size-5 rounded bg-background/80 p-0.5" />
          {asset.inProject && markInProject && (
            <span className="size-5 rounded bg-background/80 p-0.5">
              <FolderCheck aria-label={`In ${project}`} className="size-full" />
            </span>
          )}
        </span>
        <div className={view === "list" ? "w-16 shrink-0 overflow-hidden rounded-md" : "relative"}>
          <BrowseThumb asset={asset} />
          {view === "grid" && (
            // On the picture, so a label never makes its card taller than the others.
            <CardLabel
              asset={asset}
              project={project}
              className="absolute bottom-1.5 left-1.5 z-10 max-w-[calc(100%-0.75rem)] rounded bg-background/80 px-1 py-0.5"
            />
          )}
        </div>
        {view === "grid" ? (
          <>
            <Clipped text={asset.name} className="block px-2 pt-1.5 text-sm" />
            <div className="truncate px-2 pb-2 text-xs text-muted-foreground">{origin}</div>
          </>
        ) : (
          <>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="font-medium break-all">{asset.name}</span>
              <CardLabel asset={asset} project={project} />
              <span className="line-clamp-2 text-sm text-muted-foreground">
                {asset.caption ||
                  (SHOWCASE ? asset.text.match(/^Prompt: (.*)$/m)?.[1] : "Not analyzed yet.")}
              </span>
            </div>
            <span className="shrink-0 text-xs text-muted-foreground">{origin}</span>
          </>
        )}
      </button>
      <SelectBox
        name={asset.name}
        selected={selected}
        onSelect={(range) => handlers.select(asset, range)}
      />
      <CardActions
        engaged={engaged}
        picked={picked}
        list={list}
        project={project}
        path={assetCopyPath(asset)}
        className={view === "grid" ? "top-1.5 right-1.5" : "top-1/2 right-2 -translate-y-1/2"}
        onTogglePick={() => handlers.togglePick(asset)}
        onAddToProject={
          !SHOWCASE && canAddToProject(asset) ? () => handlers.addToProject(asset) : undefined
        }
        onRemoveFromProject={
          !SHOWCASE && asset.inProject ? () => handlers.removeFromProject(asset) : undefined
        }
      />
    </div>
  );
});

// Covers the kind icon while hovering a card and while the asset is selected.
function SelectBox({
  name,
  selected,
  onSelect,
}: {
  name: string;
  selected: boolean;
  onSelect: (range: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      aria-label={`Select ${name}`}
      onClick={(event) => onSelect(event.shiftKey)}
      className={`absolute top-1.5 left-1.5 z-10 size-5 rounded border p-0.5 ${
        selected
          ? "border-primary bg-primary text-primary-foreground"
          : "border-muted-foreground bg-background text-transparent opacity-0 group-hover:opacity-100 hover:text-muted-foreground focus-visible:opacity-100"
      }`}
    >
      <Check className="size-full" />
    </button>
  );
}

// What an asset is for in the chosen project. A label from another project is muted and names it.
function CardLabel({
  asset,
  project,
  className = "",
}: {
  asset: Asset;
  project: string;
  className?: string;
}) {
  const shown = shownLabel(asset, project);
  if (!shown) return null;
  const own = shown.project === project;
  return (
    <span
      className={`flex min-w-0 items-center gap-1 text-xs ${own ? "" : "text-muted-foreground"} ${className}`}
    >
      <NotebookPen aria-label="Label" className="size-3 shrink-0" />
      <Clipped text={own ? shown.label : `${shown.project}: ${shown.label}`} />
    </span>
  );
}

// Icon buttons that show while hovering a card, so common actions need no detour through the details.
// The star stays visible while the asset is in the active list. Tooltips mount only once the card is hovered or focused.
function CardActions({
  engaged,
  picked,
  list,
  project,
  path,
  className,
  onTogglePick,
  onAddToProject,
  onRemoveFromProject,
}: {
  engaged: boolean;
  picked: boolean;
  list: string;
  project: string;
  path: string;
  className: string;
  onTogglePick: () => void;
  onAddToProject?: () => void;
  /** Given for what the project has, in place of adding it. */
  onRemoveFromProject?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const hover =
    "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100";
  const pickLabel = picked ? `Remove from "${list}"` : `Add to "${list}"`;
  const action = "rounded bg-background/80 p-0.5 hover:bg-background";
  const wrap = (label: string, button: ReactElement) =>
    engaged ? <Tip label={label}>{button}</Tip> : button;
  return (
    <span className={`absolute z-10 flex gap-1 ${className}`}>
      {wrap(
        copied ? "Copied" : "Copy path",
        <button
          type="button"
          aria-label="Copy path"
          className={`${action} ${hover}`}
          onClick={() => void navigator.clipboard.writeText(path).then(() => setCopied(true))}
          onMouseLeave={() => setCopied(false)}
        >
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        </button>,
      )}
      {onRemoveFromProject &&
        wrap(
          `Remove from ${project}…`,
          <button
            type="button"
            aria-label={`Remove from ${project}`}
            className={`${action} ${hover}`}
            onClick={onRemoveFromProject}
          >
            <FolderMinus className="size-4" />
          </button>,
        )}
      {onAddToProject &&
        !onRemoveFromProject &&
        wrap(
          `Add to ${project || "a project"}…`,
          <button
            type="button"
            aria-label={`Add to ${project || "a project"}`}
            className={`${action} ${hover}`}
            onClick={onAddToProject}
          >
            <FolderPlus className="size-4" />
          </button>,
        )}
      {wrap(
        pickLabel,
        <button
          type="button"
          aria-label={pickLabel}
          className={`${action} ${picked ? "" : hover}`}
          onClick={onTogglePick}
        >
          <Star className={`size-4 ${picked ? "fill-primary text-primary" : ""}`} />
        </button>,
      )}
    </span>
  );
}
