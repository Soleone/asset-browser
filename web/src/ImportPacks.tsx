import { CheckIcon, ChevronRight, RotateCcwIcon, XIcon } from "lucide-react";
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import {
  type ImportOverview,
  type PackPhase,
  type StageProgress,
  type StepCounts,
  type StepFailure,
  type StepState,
  changeFolders,
  loadFailures,
  redoImportStep,
} from "@/api";
import { StepPill, stepNames } from "@/Steps";
import { ErrorText, PackCard, StagePill, failure } from "@/PackCard";
import { IconButton } from "@/Tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const count = (n = 0) => n.toLocaleString();

type States = Partial<Record<StepState, number>>;
type Act = (action: () => Promise<unknown>) => Promise<void>;
type Status = "working" | "failed" | "waiting" | "done";
const statusNames: Record<Status, string> = {
  working: "Steps left",
  failed: "Failed",
  waiting: "In the queue",
  done: "Complete",
};
const order: Status[] = ["working", "failed", "waiting", "done"];

type Pack = {
  id: string;
  title: string;
  assets: number;
  bytes?: number | null;
  steps: StepCounts;
  fab?: {
    state: string;
    phase: PackPhase;
    error: string | null;
    stage?: StageProgress;
    kept: boolean;
  };
};

// Every state but none counts: a step that doesn't apply to an asset isn't work left.
const applicable = (states: States) =>
  Object.entries(states)
    .filter(([state]) => state !== "none")
    .reduce((n, [, k]) => n + (k ?? 0), 0);
const sum = (steps: StepCounts, state: StepState) =>
  Object.values(steps).reduce((n, states) => n + (states[state] ?? 0), 0);
const left = (pack: Pack) => sum(pack.steps, "missing") + sum(pack.steps, "stale");

function statusOf(pack: Pack): Status {
  const phase = pack.fab?.phase;
  if (phase === "retry" || phase === "left-out" || sum(pack.steps, "failed")) return "failed";
  if (phase === "waiting" || phase === "interrupted") return "waiting";
  return left(pack) ? "working" : "done";
}

/** What the pill doesn't say: its assets, the steps it has left or failed, and why its import failed. */
function noteOf(pack: Pack) {
  const failedSteps = sum(pack.steps, "failed");
  return [
    pack.assets && `${count(pack.assets)} ${pack.assets === 1 ? "asset" : "assets"}`,
    left(pack) && `${count(left(pack))} steps left`,
    failedSteps && `${count(failedSteps)} failed`,
    pack.fab?.phase === "left-out" && !pack.fab.error && "left out",
    pack.fab?.error && failure(pack.fab.error),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** An icon button that shows while its step's row is hovered, and asks before it redoes. */
export function Redo({
  what,
  disabled,
  onRedo,
}: {
  what: string;
  disabled: boolean;
  onRedo: () => Promise<unknown>;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <span className="opacity-0 transition-opacity group-focus-within/step:opacity-100 group-hover/step:opacity-100 pointer-coarse:opacity-100">
        <IconButton size="icon-sm" label="Redo" disabled={disabled} onClick={() => setAsking(true)}>
          <RotateCcwIcon />
        </IconButton>
      </span>
    );
  return (
    // Its own line under the row, sized so it doesn't widen the columns above.
    <span className="col-span-full flex w-0 min-w-full flex-wrap items-center gap-2">
      <span>Redo {what}?</span>
      <Button size="sm" onClick={() => void onRedo().then(() => setAsking(false))}>
        Redo
      </Button>
      <IconButton size="icon-sm" label="Cancel" onClick={() => setAsking(false)}>
        <XIcon />
      </IconButton>
    </span>
  );
}

/** A step as a pill that says how far it got, then how many assets finished it and what remains. */
export function StepRow({
  step,
  states,
  packComplete = false,
  children,
}: {
  step: string;
  states: States;
  /** Its pack's pill already says every step is done, so no check repeats it. */
  packComplete?: boolean;
  children?: ReactNode;
}) {
  const all = applicable(states);
  const done = states.done ?? 0;
  const finished = done === all;
  // Only what needs a look gets a color: failed in red, to redo in amber. A finished step stays
  // quiet, its count and a check say enough.
  const note: [string, string][] = [
    [finished ? count(done) : `${count(done)} of ${count(all)}`, ""],
  ];
  if (states.stale) note.push([`${count(states.stale)} to redo`, "text-warning"]);
  if (states.failed) note.push([`${count(states.failed)} failed`, "text-destructive"]);
  return (
    <div className="group/step col-span-3 grid min-h-7 grid-cols-subgrid items-center">
      <span className="flex">
        <StepPill step={step} tone={finished ? "plain" : done ? "primary" : "muted"} />
      </span>
      <span className="text-muted-foreground tabular-nums">
        {note.map(([text, color], i) => (
          <span key={text}>
            {i > 0 && " · "}
            <span className={color}>{text}</span>
          </span>
        ))}
        {finished && !packComplete && (
          <CheckIcon className="ml-1 inline size-3.5 align-[-2px] text-success" />
        )}
      </span>
      {children}
    </div>
  );
}

/** Step rows lined up in columns: the pills, how far each got, and its Redo right after. */
export function StepTable({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(3,auto)] justify-start gap-x-3 gap-y-1">{children}</div>
  );
}

function PackDetail({
  pack,
  complete,
  running,
  act,
  onChanged,
}: {
  pack: Pack;
  complete: boolean;
  running: boolean;
  act: Act;
  onChanged: () => Promise<unknown>;
}) {
  const [failures, setFailures] = useState<StepFailure[]>([]);
  const failed = sum(pack.steps, "failed");
  useEffect(() => {
    if (!failed) return;
    loadFailures(pack.id).then(
      (found) => setFailures(found.failures),
      () => setFailures([]),
    );
  }, [pack.id, failed]);
  const redo = (step: string) => () =>
    act(async () => {
      await redoImportStep(step, pack.id);
      await onChanged();
    });
  const steps = Object.entries(pack.steps).filter(([, states]) => applicable(states));
  const stage = pack.fab?.stage;
  const imported = pack.fab?.state === "imported" || pack.fab?.state === "crashed";
  return (
    <div className="flex flex-col gap-1">
      {pack.fab?.error && <ErrorText error={pack.fab.error} />}
      {(imported || steps.length > 0) && (
        <StepTable>
          {imported && (
            <StepRow step="stage" states={{ done: pack.assets }} packComplete={complete}>
              <Redo
                what="the whole import of this pack, downloading it again"
                disabled={running}
                onRedo={redo("stage")}
              />
            </StepRow>
          )}
          {steps.map(([step, states]) => (
            <StepRow key={step} step={step} states={states} packComplete={complete}>
              <Redo what="this step for the pack" disabled={running} onRedo={redo(step)} />
            </StepRow>
          ))}
        </StepTable>
      )}
      {!steps.length && !stage && !pack.fab?.error && (
        <p className="text-sm text-muted-foreground">No assets yet.</p>
      )}
      {failures.length > 0 && (
        <ul className="flex max-h-48 flex-col gap-1 overflow-auto text-xs">
          {failures.map((failure) => (
            <li key={`${failure.step} ${failure.path}`} className="break-words">
              {failure.name}
              <span className="text-muted-foreground">
                {" "}
                · {stepNames[failure.step] ?? failure.step}: {failure.error}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const toggled = (set: Set<string>, id: string) => {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
};

/** Every pack by where it comes from, Fab or a folder, with its status; a pack opens to its steps and failures. */
export const ImportPacks = memo(function ImportPacks({
  overview,
  kept,
  working,
  running,
  act,
  onChanged,
}: {
  overview: ImportOverview;
  /** The packs that keep a download or export in scratch, from the queue. */
  kept: Set<string>;
  /** The packs an editor or the catalog has now: in the queue, whatever their last try left. */
  working: Set<string>;
  running: boolean;
  act: Act;
  onChanged: () => Promise<unknown>;
}) {
  const [show, setShow] = useState("all");
  const [closed, setClosed] = useState(new Set<string>());
  const [folderPath, setFolderPath] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);
  // Scrolled into the list, the header is stuck above where the section starts: go back to its first pack.
  const filter = (status: string) => {
    setShow(status);
    const header = top.current!;
    if (header.parentElement!.getBoundingClientRect().top < header.getBoundingClientRect().top)
      header.parentElement!.scrollIntoView({ block: "start" });
  };

  const fab: Pack[] = overview.packs
    .filter((p) => p.state !== "listing-only")
    .map((p) => ({
      id: p.listingId,
      title: p.title,
      assets: p.assets,
      bytes: p.bytes,
      steps: p.steps,
      fab: {
        state: p.state,
        ...(working.has(p.listingId)
          ? { phase: "waiting" as const, error: null }
          : { phase: p.phase, error: p.error }),
        stage: p.stage,
        kept: kept.has(p.listingId),
      },
    }));
  const groups = [
    ...(fab.length
      ? [
          {
            id: "fab",
            title: "Fab library",
            note: `${count(fab.length)} packs, ${count(overview.summary.imported)} imported`,
            packs: fab,
            folder: null,
          },
        ]
      : []),
    ...overview.folders.map((folder) => ({
      id: folder.path,
      title: folder.path,
      note: folder.found
        ? `${count(folder.packs.length)} packs, ${count(folder.packs.reduce((n, p) => n + p.assets, 0))} assets`
        : "not reachable",
      packs: folder.packs.map((p): Pack => ({
        id: p.pack,
        title: p.title,
        assets: p.assets,
        steps: p.steps,
      })),
      folder,
    })),
  ].map((group) => ({
    ...group,
    packs: group.packs
      .map((pack) => ({ pack, status: statusOf(pack) }))
      .sort(
        (a, b) =>
          order.indexOf(a.status) - order.indexOf(b.status) ||
          a.pack.title.localeCompare(b.pack.title),
      ),
  }));
  const all = groups.flatMap((group) => group.packs);
  const filters = [
    { value: "all", label: "All", n: all.length },
    ...order
      .map((status) => ({
        value: status,
        label: statusNames[status],
        n: all.filter((p) => p.status === status).length,
      }))
      .filter(({ n }) => n),
  ];
  const changeFolder = (change: { add: string } | { remove: string }) =>
    act(async () => {
      await changeFolders(change);
      setFolderPath("");
      setRemoving(null);
      await onChanged();
    });

  return (
    <section className="flex min-w-0 flex-col gap-2">
      {/* Stays at the top while the list scrolls, so another status is one click away. */}
      <div
        ref={top}
        className="sticky top-0 z-10 flex flex-wrap items-center gap-x-2 gap-y-1 bg-popover py-1"
      >
        <h3 className="mr-auto font-medium">Packs</h3>
        {filters.map(({ value, label, n }) => (
          <Button
            key={value}
            size="sm"
            variant={show === value ? "secondary" : "ghost"}
            aria-pressed={show === value}
            onClick={() => filter(value)}
          >
            {label}
            <span className="font-normal text-muted-foreground tabular-nums">{count(n)}</span>
          </Button>
        ))}
      </div>
      {groups.map((group) => {
        const shown = group.packs.filter((p) => show === "all" || p.status === show);
        const isClosed = closed.has(group.id);
        return (
          <div key={group.id} className="flex flex-col">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-expanded={!isClosed}
                onClick={() => setClosed((set) => toggled(set, group.id))}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-left text-sm font-medium hover:bg-muted"
              >
                <ChevronRight
                  className={`size-4 shrink-0 transition-transform ${isClosed ? "" : "rotate-90"}`}
                />
                <span className="min-w-0 break-all">{group.title}</span>
                <span className="shrink-0 font-normal text-muted-foreground">{group.note}</span>
              </button>
              {group.folder &&
                (removing === group.id ? (
                  <span className="flex items-center gap-2 text-sm">
                    Remove its assets from the catalog? The folder stays.
                    <Button size="sm" onClick={() => void changeFolder({ remove: group.id })}>
                      Remove
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>
                      Cancel
                    </Button>
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={running}
                    onClick={() => setRemoving(group.id)}
                  >
                    Remove
                  </Button>
                ))}
            </div>
            {!isClosed && (
              <ul className="flex flex-col gap-1.5 pt-1">
                {shown.map(({ pack, status }) => (
                  <li key={pack.id}>
                    <PackCard
                      title={pack.title}
                      bytes={pack.bytes}
                      pill={
                        <StagePill
                          pack={{ ...pack.fab, finished: status === "done" }}
                          working={working.has(pack.id)}
                        />
                      }
                      note={noteOf(pack)}
                      details={
                        <PackDetail
                          pack={pack}
                          complete={status === "done"}
                          running={running}
                          act={act}
                          onChanged={onChanged}
                        />
                      }
                    />
                  </li>
                ))}
                {!shown.length && (
                  <li className="py-1 text-muted-foreground">
                    {group.packs.length
                      ? "None with this status."
                      : "Nothing brought in yet; the next Start scans it."}
                  </li>
                )}
              </ul>
            )}
          </div>
        );
      })}
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (folderPath.trim()) void changeFolder({ add: folderPath.trim() });
        }}
      >
        <Input
          placeholder="Add a folder of sounds or pictures, e.g. D:\Downloads\Audio; each subfolder is a pack"
          value={folderPath}
          onChange={(event) => setFolderPath(event.target.value)}
        />
        <Button type="submit">Add</Button>
      </form>
    </section>
  );
});
