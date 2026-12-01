import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import {
  type ImportOverview,
  type StageProgress,
  type StepCounts,
  type StepFailure,
  type StepState,
  changeFolders,
  loadFailures,
  redoImportStep,
} from "@/api";
import { FilterSelect } from "@/FilterSelect";
import { stepNames } from "@/Steps";
import { Clipped, Tip } from "@/Tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProgressBar } from "@/components/variants/progress";

export const count = (n = 0) => n.toLocaleString();
export const STAGE_NAME = "Downloaded and exported";

type States = Partial<Record<StepState, number>>;
type Act = (action: () => Promise<unknown>) => Promise<void>;
type Status = "working" | "downloading" | "failed" | "waiting" | "done";
const statusNames: Record<Status, string> = {
  working: "In progress",
  downloading: "Downloading or exporting",
  failed: "Failed",
  waiting: "Not downloaded",
  done: "Done",
};
const order: Status[] = ["working", "downloading", "failed", "waiting", "done"];

type Pack = {
  id: string;
  title: string;
  assets: number;
  steps: StepCounts;
  fab?: { state: string; error: string | null; stage?: StageProgress };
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
  if (pack.fab?.error || sum(pack.steps, "failed")) return "failed";
  if (pack.fab?.state === "listed") return "waiting";
  if (pack.fab && pack.fab.state !== "imported") return "downloading";
  return left(pack) ? "working" : "done";
}

function stageText({ step, exported, total }: StageProgress) {
  if (step === "exporting" && total) return `Exporting ${count(exported)} of ${count(total)}`;
  return { downloading: "Downloading", exporting: "Exporting", importing: "Importing" }[step];
}

function statusText(pack: Pack, status: Status) {
  if (status === "downloading" && pack.fab?.stage) return stageText(pack.fab.stage);
  if (pack.fab?.state === "unavailable") return "Gone from Fab";
  if (pack.fab?.state === "crashed") return "Crashes Unreal";
  if (status === "failed")
    return pack.fab?.error ? "Import failed" : `${count(sum(pack.steps, "failed"))} failed`;
  if (status === "working") return `${count(left(pack))} steps left`;
  return statusNames[status];
}

/** Asks before it redoes, in place of its button. */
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
      <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setAsking(true)}>
        Redo
      </Button>
    );
  return (
    <span className="flex basis-full items-center justify-end gap-2">
      <span>Redo {what}?</span>
      <Button size="sm" onClick={() => void onRedo().then(() => setAsking(false))}>
        Redo
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </span>
  );
}

/** One step's progress: a bar of done out of the assets it applies to, what is left over, and what this run added. */
export function StepRow({
  name,
  states,
  gained = 0,
  children,
}: {
  name: string;
  states: States;
  gained?: number;
  children?: ReactNode;
}) {
  const all = applicable(states);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="w-full sm:w-48 sm:shrink-0">{name}</span>
      <ProgressBar className="min-w-16 flex-1" value={states.done ?? 0} max={all} />
      <span className="shrink-0 text-right text-muted-foreground tabular-nums sm:w-52">
        {count(states.done)} of {count(all)}
        {states.stale ? ` · ${count(states.stale)} to redo` : ""}
        {states.failed ? (
          <span className="text-destructive"> · {count(states.failed)} failed</span>
        ) : null}
      </span>
      <span className="shrink-0 text-right text-success tabular-nums sm:w-14">
        {gained ? `+${count(gained)}` : ""}
      </span>
      {children}
    </div>
  );
}

function PackDetail({
  pack,
  running,
  act,
  onChanged,
}: {
  pack: Pack;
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
  return (
    <div className="flex flex-col gap-1 py-2 pr-2 pl-8">
      {pack.fab?.error && <p className="text-xs break-words text-destructive">{pack.fab.error}</p>}
      {(pack.fab?.state === "imported" || pack.fab?.state === "crashed") && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{STAGE_NAME}</span>
          <Redo
            what={`the download and export of ${pack.title}`}
            disabled={running}
            onRedo={redo("stage")}
          />
        </div>
      )}
      {stage?.total ? (
        <StepRow
          name="Exported"
          states={{ done: stage.exported, missing: stage.total - (stage.exported ?? 0) }}
        />
      ) : (
        stage && <p className="text-sm text-muted-foreground">{stageText(stage)}…</p>
      )}
      {steps.map(([step, states]) => (
        <StepRow key={step} name={stepNames[step] ?? step} states={states}>
          <Redo
            what={`“${stepNames[step] ?? step}” for ${pack.title}`}
            disabled={running}
            onRedo={redo(step)}
          />
        </StepRow>
      ))}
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
export function ImportPacks({
  overview,
  running,
  act,
  onChanged,
}: {
  overview: ImportOverview;
  running: boolean;
  act: Act;
  onChanged: () => Promise<unknown>;
}) {
  const [show, setShow] = useState("all");
  const [opened, setOpened] = useState(new Set<string>());
  const [closed, setClosed] = useState(new Set<string>());
  const [folderPath, setFolderPath] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);

  const fab: Pack[] = overview.packs
    .filter((p) => p.state !== "listing-only")
    .map((p) => ({
      id: p.listingId,
      title: p.title,
      assets: p.assets,
      steps: p.steps,
      fab: { state: p.state, error: p.error, stage: p.stage },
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
      packs: folder.packs.map((p) => ({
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
          // The import works on the pack with the fewest steps left first, so the list shows them in that order.
          (a.status === "working" ? left(a.pack) - left(b.pack) : 0) ||
          a.pack.title.localeCompare(b.pack.title),
      ),
  }));
  const all = groups.flatMap((group) => group.packs);
  const filters = [
    { value: "all", label: `All packs (${count(all.length)})` },
    ...order
      .map((status) => ({ status, n: all.filter((p) => p.status === status).length }))
      .filter(({ n }) => n)
      .map(({ status, n }) => ({ value: status, label: `${statusNames[status]} (${count(n)})` })),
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Packs</h3>
        <FilterSelect items={filters} value={show} onChange={setShow} />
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
              <ul className="flex flex-col">
                {shown.map(({ pack, status }) => {
                  const isOpen = opened.has(pack.id);
                  const gained = overview.thisRun?.packs[pack.id];
                  const steps = Object.values(pack.steps);
                  return (
                    <li key={pack.id} className="flex flex-col">
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setOpened((set) => toggled(set, pack.id))}
                        className="flex w-full items-center gap-2 rounded-md py-1 pr-1 pl-5 text-left text-sm hover:bg-muted"
                      >
                        <ChevronRight
                          className={`size-4 shrink-0 text-muted-foreground transition-transform ${isOpen ? "rotate-90" : ""}`}
                        />
                        <Clipped text={pack.title} className="min-w-0 flex-1" />
                        <span className="hidden w-24 shrink-0 text-right text-muted-foreground tabular-nums sm:block">
                          {pack.assets
                            ? `${count(pack.assets)} ${pack.assets === 1 ? "asset" : "assets"}`
                            : ""}
                        </span>
                        <span className="hidden w-24 shrink-0 sm:block">
                          {status !== "waiting" && (
                            <ProgressBar
                              value={steps.reduce((n, s) => n + (s.done ?? 0), 0)}
                              max={steps.reduce((n, s) => n + applicable(s), 0)}
                              failed={status === "failed"}
                            />
                          )}
                        </span>
                        <span
                          className={`shrink-0 sm:w-40 ${status === "failed" ? "text-destructive" : "text-muted-foreground"}`}
                        >
                          {statusText(pack, status)}
                        </span>
                        <span className="shrink-0 text-right text-success tabular-nums sm:w-14">
                          {gained ? (
                            <Tip label={`${count(gained)} step results finished this run`}>
                              <span>+{count(gained)}</span>
                            </Tip>
                          ) : null}
                        </span>
                      </button>
                      {isOpen && (
                        <PackDetail pack={pack} running={running} act={act} onChanged={onChanged} />
                      )}
                    </li>
                  );
                })}
                {!shown.length && (
                  <li className="py-1 pl-11 text-sm text-muted-foreground">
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
}
