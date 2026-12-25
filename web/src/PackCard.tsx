import {
  BanIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  DownloadIcon,
  HardDriveDownloadIcon,
  LibraryBigIcon,
  type LucideIcon,
  PackageCheckIcon,
  PackageOpenIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import type { PackPhase, StageProgress } from "@/api";
import { size } from "@/FetchActivity";
import { Clipped, IconButton } from "@/Tip";
import { Button } from "@/components/ui/button";

const count = (n = 0) => n.toLocaleString();
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

// The import's errors in a few words, so the same cause groups packs. Past tense reads the same
// after one pack or many: "12 timed out".
const reasons: [RegExp, string][] = [
  [/Not enough free space/, "ran out of scratch space"],
  [/did not become ready/, "never got an editor started"],
  [/operation was aborted/, "timed out"],
  [/MCP ports .* in use/, "found no free editor port"],
  [/Fab has no such listing/, "went missing from Fab"],
  [/is not valid JSON/, "exported invalid JSON"],
  [/ENOENT|EPERM/, "lost a scratch file"],
  [/ECONNRESET/, "lost the editor connection"],
  [/did not answer within/, "got no answer from the editor"],
  [/Unreal crashed/, "crashed Unreal"],
  [/AssetData|RuntimeError/, "hit an export script error"],
];
/** Why a pack failed, as a phrase that follows a count. */
export const reasonOf = (error: string) =>
  reasons.find(([pattern]) => pattern.test(error))?.[1] ??
  `failed with “${error.split("\n").at(-1)!.slice(0, 80)}”`;
/** Why a pack failed, as a note of its own. */
export const failure = (error: string) => capital(reasonOf(error));

const TONES = {
  // An outline, not a fill: nothing done yet, and it stays visible on a hovered card.
  muted: "text-muted-foreground ring-1 ring-muted-foreground/30 ring-inset",
  primary: "bg-primary/15 text-primary",
  success: "bg-success/15 text-success",
  // A finished step: nothing left to see, so no fill and no ring.
  plain: "text-muted-foreground",
};
export type Tone = keyof typeof TONES;
type Where = { icon: LucideIcon; label: string; tone: Tone };

/**
 * Where a pack stands in its import, from the step it is at and what it kept: a download that did
 * not finish starts over, an export goes on from the last asset it finished. A failure doesn't
 * change it; the note under the title says why.
 */
function whereOf(
  pack: { phase?: PackPhase; stage?: StageProgress; kept?: boolean; finished?: boolean },
  working: boolean,
): Where {
  const { stage } = pack;
  if (!stage) {
    if (pack.phase === "unsupported")
      return { icon: BanIcon, label: "Not importable", tone: "muted" };
    if (!pack.phase || pack.phase === "imported")
      return pack.finished
        ? { icon: CircleCheckIcon, label: "Complete", tone: "success" }
        : { icon: LibraryBigIcon, label: "Imported", tone: "primary" };
  }
  const progress = stage?.total ? ` ${count(stage.exported)} of ${count(stage.total)}` : "";
  if (stage?.step === "importing")
    return working
      ? { icon: LibraryBigIcon, label: "Adding to catalog", tone: "primary" }
      : { icon: PackageCheckIcon, label: "Exported", tone: "primary" };
  if (stage?.step === "exporting")
    return working
      ? { icon: PackageOpenIcon, label: `Exporting${progress}`, tone: "primary" }
      : stage.exported
        ? { icon: PackageOpenIcon, label: `Exported${progress}`, tone: "primary" }
        : { icon: HardDriveDownloadIcon, label: "Downloaded", tone: "primary" };
  if (working) return { icon: DownloadIcon, label: "Downloading", tone: "primary" };
  return pack.kept
    ? { icon: DownloadIcon, label: "Download unfinished", tone: "muted" }
    : { icon: CircleDashedIcon, label: "Not started", tone: "muted" };
}

/** A state as a small tinted pill, for a pack and for each of its steps alike. */
export function Pill({
  icon: Icon,
  label,
  tone,
  pulse = false,
}: {
  icon: LucideIcon;
  label: string;
  tone: Tone;
  pulse?: boolean;
}) {
  return (
    <span
      className={`inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap ${TONES[tone]}`}
    >
      <Icon className={`size-3 ${pulse ? "motion-safe:animate-pulse" : ""}`} />
      {label}
    </span>
  );
}

/**
 * Where a pack stands, the same pill on every tab; its icon pulses while an editor or the catalog
 * has it. An imported pack is complete once every step after import is done.
 */
export function StagePill({
  pack,
  working = false,
}: {
  pack: Parameters<typeof whereOf>[0];
  working?: boolean;
}) {
  return <Pill {...whereOf(pack, working)} pulse={working} />;
}

export type Action = { label: string; icon: LucideIcon; run: () => void };

/**
 * A pack's actions as icon buttons that show while its card is hovered or focused. Deleting a
 * kept download can't be undone, so it asks first, in place of the buttons.
 */
export function PackActions({ actions, onDelete }: { actions: Action[]; onDelete?: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="flex shrink-0 gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
      {asking ? (
        <>
          <Button size="sm" variant="destructive" onClick={onDelete}>
            Delete
          </Button>
          <IconButton size="icon-sm" label="Keep it" onClick={() => setAsking(false)}>
            <XIcon />
          </IconButton>
        </>
      ) : (
        <>
          {actions.map(({ label, icon: Icon, run }) => (
            <IconButton key={label} size="icon-sm" label={label} onClick={run}>
              <Icon />
            </IconButton>
          ))}
          {onDelete && (
            <IconButton
              size="icon-sm"
              label="Delete the download it kept"
              onClick={() => setAsking(true)}
            >
              <Trash2Icon />
            </IconButton>
          )}
        </>
      )}
    </div>
  );
}

/**
 * A pack as a card of its own, the same on every tab: its title, a pill for where it stands and a
 * note. Its actions show on hover, and when it has more to show, it folds open under the title.
 */
export function PackCard({
  title,
  pill,
  note,
  bytes,
  lead,
  actions,
  details,
}: {
  title: string;
  pill: ReactNode;
  note?: ReactNode;
  bytes?: number | null;
  lead?: ReactNode;
  actions?: ReactNode;
  details?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="group flex flex-col rounded-lg bg-muted/50 px-3 py-2 transition-colors hover:bg-muted">
      {/* The chevron is the keyboard's way in; the rest of the row is a bigger target for the pointer. */}
      <div
        className={`flex items-center gap-2 ${details ? "cursor-pointer" : ""}`}
        onClick={(event) => {
          if (details && !(event.target as Element).closest("button, a, input")) setOpen(!open);
        }}
      >
        {lead}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Clipped text={title} />
          <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
            {pill}
            {note && <span className="truncate">{note}</span>}
          </span>
        </div>
        {bytes && (
          <span className="shrink-0 text-muted-foreground tabular-nums">{size(bytes)}</span>
        )}
        {actions}
        {details && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={open ? "Hide details" : "Show details"}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <ChevronDownIcon className={`transition-transform ${open ? "rotate-180" : ""}`} />
          </Button>
        )}
      </div>
      {open && <div className="pt-2">{details}</div>}
    </div>
  );
}

/** A failure's full text, under the card it belongs to. */
export function ErrorText({ error }: { error: string }) {
  return (
    <p className="font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground">
      {error}
    </p>
  );
}
