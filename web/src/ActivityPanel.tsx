import {
  Activity,
  AudioLines,
  Box,
  Download,
  FolderDown,
  Import,
  PawPrint,
  PersonStanding,
  Waves,
  X,
} from "lucide-react";
import { useState } from "react";
import {
  type FetchJob,
  type GenerationJob,
  type MeshSnapshot,
  SHOWCASE,
  changeLoaded,
  changeModel,
  stopFetch,
  stopGeneration,
  stopImport,
  stopMesh,
} from "@/api";
import { AssetPicture } from "@/AssetGrid";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { elapsed } from "@/FetchActivity";
import { type ActivityEntry, activity, byModel, isGeneration } from "@/activity";
import { Switch } from "@/components/ui/switch";
import { useImportJob } from "@/import-job";
import { JobLine, JobSteps, Ticking } from "@/JobProgress";
import { jobTime, roughly, thisTurn, timeLeft, timeTaken, waitText } from "@/job-time";
import { modelLabel, usualLoad } from "@/loaded-model";
import { IconButton, Tip } from "@/Tip";

const icons = {
  prop: Box,
  character: PersonStanding,
  creature: PawPrint,
  motion: Waves,
  sound: AudioLines,
  fetch: FolderDown,
  import: Import,
  model: Download,
};
const stops = {
  sound: stopGeneration,
  fetch: stopFetch,
  import: () => stopImport(),
  model: (id: string) => changeModel("cancel", id.slice("model:".length)),
};

/** What is running, queued or recently finished across the app. */
export function ActivityPanel({
  state,
  sounds,
  fetches,
  onOpen,
  refresh,
}: {
  state: MeshSnapshot | null;
  sounds: GenerationJob[];
  fetches: FetchJob[];
  onOpen: (target: NonNullable<ActivityEntry["opens"]>) => Promise<void> | void;
  refresh: () => Promise<void>;
}) {
  const importJob = useImportJob(!SHOWCASE);
  const { running, queued, finished } = activity(state, sounds, fetches, importJob);
  const [open, setOpen] = useState(false);
  const [seenAt, setSeenAt] = useState(() => Number(localStorage.getItem("activitySeenAt") ?? 0));
  const [error, setError] = useState("");
  const working = running.length + queued.length;
  const isNew = ({ endedAt = 0 }: ActivityEntry) => endedAt > seenAt;
  const fresh = finished.filter(isNew).length;
  // Drawing online, adding, importing and downloading don't need the GPU, so what waits for it only depends on this one.
  const generating = running.find(({ id }) => id === state?.loaded.running);
  const shown = generating ?? running.find(isGeneration);

  const change = (next: boolean) => {
    setOpen(next);
    setError("");
    // Jobs of the CLI take a while to show up otherwise.
    if (next) return void refresh();
    // Results stay marked as new while the panel shows them.
    localStorage.setItem("activitySeenAt", String(Date.now()));
    setSeenAt(Date.now());
  };
  const show = async (target: NonNullable<ActivityEntry["opens"]>) => {
    try {
      await onOpen(target);
      change(false);
    } catch (problem) {
      setError((problem as Error).message);
    }
  };
  const stop = (entry: ActivityEntry) =>
    void (stops[entry.medium as keyof typeof stops] ?? stopMesh)(entry.id).then(
      refresh,
      (problem: Error) => setError(problem.message),
    );
  // Those that wait go first, so none of them starts in between.
  const stopAll = async () => {
    setError("");
    try {
      for (const entry of [...queued, ...running])
        if (isGeneration(entry) && entry.state !== "stopping")
          await (entry.medium === "sound" ? stopGeneration : stopMesh)(entry.id);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      await refresh();
    }
  };
  const row = (entry: ActivityEntry) => (
    <ActivityRow
      key={entry.id}
      entry={entry}
      isNew={isNew(entry)}
      state={state}
      generating={generating}
      onOpen={entry.opens && (() => void show(entry.opens!))}
      onStop={() => stop(entry)}
    />
  );

  return (
    <Popover open={open} onOpenChange={change}>
      <Tip label="Activity">
        <PopoverTrigger render={<Button variant="ghost" size={working ? "default" : "icon"} />}>
          <span className="relative">
            <Activity aria-label="Activity" />
            {fresh > 0 && !open && (
              <span
                role="img"
                aria-label={`${fresh} new`}
                className="absolute -top-1 -right-1 size-2 rounded-full bg-primary"
              />
            )}
          </span>
          {working > 0 && (
            <span aria-label={`${working} running or queued`} className="tabular-nums">
              {working}
              {shown && (
                <Ticking>
                  {(now) => {
                    const time = timeLeft(jobTime(shown.steps, now));
                    return time && ` · ${time}`;
                  }}
                </Ticking>
              )}
            </span>
          )}
        </PopoverTrigger>
      </Tip>
      <PopoverContent
        align="end"
        className="max-h-[70vh] w-96 max-w-[calc(100vw-1.5rem)] overflow-y-auto"
      >
        <PopoverTitle className="sr-only">Activity</PopoverTitle>
        {error && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {error}
          </p>
        )}
        {!working && !finished.length && (
          <p className="p-1.5 text-muted-foreground">
            Nothing is running. What you generate, import, add to a project or download shows up
            here.
          </p>
        )}
        <ActivityGroup title="Working" note={<AllDone entries={[...running, ...queued]} />}>
          {running.map(row)}
        </ActivityGroup>
        <ActivityGroup title="Up next">
          {state && new Set(queued.flatMap(({ model }) => model ?? [])).size > 1
            ? [
                <GroupSwitch key="group" state={state} refresh={refresh} onError={setError} />,
                ...byModel(queued).flatMap(({ model, entries }) => [
                  <ModelRow
                    key={`${entries[0]!.id} model`}
                    state={state}
                    model={model}
                    id={entries[0]!.id}
                  />,
                  ...entries.map(row),
                ]),
              ]
            : queued.map(row)}
        </ActivityGroup>
        {[...running, ...queued].filter(isGeneration).length > 1 && (
          <Button variant="outline" size="sm" onClick={() => void stopAll()}>
            Stop everything that is generated
          </Button>
        )}
        <ActivityGroup title="Finished">{finished.map(row)}</ActivityGroup>
      </PopoverContent>
    </Popover>
  );
}

/** When everything that is generated is done, unless that can't be told. */
function AllDone({ entries }: { entries: ActivityEntry[] }) {
  const jobs = entries.filter(isGeneration);
  if (jobs.length < 2) return null;
  return (
    <Ticking>
      {(now) => {
        let total = 0;
        for (const { state, waits, steps, takes } of jobs) {
          const { left, over } = jobTime(steps, now);
          const needs = waits || state === "queued" ? takes : left;
          if (needs === undefined || over) return null;
          total += needs;
        }
        return total > 0 && `All done in about ${roughly(total)}`;
      }}
    </Ticking>
  );
}

function ActivityGroup({
  title,
  note,
  children,
}: {
  title: string;
  note?: React.ReactNode;
  children: React.ReactNode[];
}) {
  if (!children.length) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <div className="flex justify-between gap-3 px-1.5 text-xs font-medium text-muted-foreground">
        <h3>{title}</h3>
        <span className="tabular-nums">{note}</span>
      </div>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

/** Whether jobs that share a model run together, and what that saves. */
function GroupSwitch({
  state: { loaded },
  refresh,
  onError,
}: {
  state: MeshSnapshot;
  refresh: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const saves = loaded.savesSeconds > 0 && elapsed(0, loaded.savesSeconds * 1000);
  return (
    <li>
      <label className="flex items-center justify-between gap-3 p-1.5">
        <span className="flex flex-col">
          Group by model
          {saves && (
            <span className="text-xs text-muted-foreground">
              {loaded.grouped ? "Saves" : "Would save"} about {saves} of loading
            </span>
          )}
        </span>
        <Switch
          checked={loaded.grouped}
          onCheckedChange={(grouped) =>
            void changeLoaded({ grouped }).then(refresh, (problem: Error) =>
              onError(problem.message),
            )
          }
        />
      </label>
    </li>
  );
}

/** Heads the waiting jobs that share a model. */
function ModelRow({ state, model, id }: { state: MeshSnapshot; model?: string; id: string }) {
  const loads = state.loaded.order.find((job) => job.id === id)?.loads;
  const time = model && usualLoad(state.loaded, model);
  return (
    <li className="flex justify-between gap-3 border-t px-1.5 pt-2 pb-1 text-xs text-muted-foreground">
      <span className="font-medium">{model ? modelLabel(state, model) : "Without a model"}</span>
      {model && <span>{loads ? `Loads${time ? ` in ${time}` : " first"}` : "Loaded"}</span>}
    </li>
  );
}

function ActivityRow({
  entry,
  isNew,
  state,
  generating,
  onOpen,
  onStop,
}: {
  entry: ActivityEntry;
  isNew: boolean;
  state: MeshSnapshot | null;
  /** The job that has the GPU. */
  generating?: ActivityEntry;
  onOpen?: () => void;
  onStop: () => void;
}) {
  const Icon = icons[entry.medium];
  return (
    <li>
      <div className="flex items-center gap-1 rounded-md hover:bg-muted">
        <button
          type="button"
          disabled={!onOpen}
          onClick={onOpen}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md p-1.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md bg-muted">
            {entry.draft ? (
              <AssetPicture draft={entry.draft} />
            ) : (
              <Icon className="size-5 text-muted-foreground" strokeWidth={1.5} aria-hidden />
            )}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium">{entry.title}</span>
            {entry.state === "running" && isGeneration(entry) && !entry.waits ? (
              <span className="text-xs">
                <JobLine {...entry} />
              </span>
            ) : (
              <span
                className={`truncate text-xs tabular-nums ${entry.state === "failed" ? "text-destructive" : "text-muted-foreground"}`}
              >
                <EntryStatus entry={entry} generating={generating} />
              </span>
            )}
          </span>
          {isNew && (
            <span role="img" aria-label="New" className="size-2 shrink-0 rounded-full bg-primary" />
          )}
        </button>
        {!entry.endedAt && (
          <IconButton
            label={entry.state === "queued" ? "Remove from queue" : "Stop"}
            variant="ghost"
            disabled={entry.state === "stopping"}
            onClick={onStop}
          >
            <X />
          </IconButton>
        )}
      </div>
      {state && entry.state === "running" && entry.steps && entry.steps.length > 1 && (
        <div className="pt-1 pr-10 pb-2 pl-14.5">
          <JobSteps steps={entry.steps} state={state} />
        </div>
      )}
    </li>
  );
}

function EntryStatus({ entry, generating }: { entry: ActivityEntry; generating?: ActivityEntry }) {
  const { state, status, steps, waits, startedAt, endedAt } = entry;
  if (state === "done" && steps?.some((step) => step.endedAt))
    return `${status} · ${timeTaken(steps)}`;
  if ((state === "queued" || (state === "running" && waits)) && isGeneration(entry))
    return (
      <Ticking>
        {(now) => waitText(generating && jobTime(thisTurn(generating.steps), now), entry) ?? status}
      </Ticking>
    );
  if (!startedAt || endedAt) return status;
  return (
    <>
      {status} · <Ticking>{(now) => elapsed(startedAt, now)}</Ticking>
    </>
  );
}
