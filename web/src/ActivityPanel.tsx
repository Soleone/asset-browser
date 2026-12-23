import {
  Activity,
  AudioLines,
  Box,
  FolderDown,
  PawPrint,
  PersonStanding,
  Waves,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { stopFetch, stopGeneration, stopMesh } from "@/api";
import { AssetPicture } from "@/AssetGrid";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { elapsed } from "@/FetchActivity";
import type { ActivityEntry, activity } from "@/activity";
import { IconButton, Tip } from "@/Tip";

const icons = {
  prop: Box,
  character: PersonStanding,
  creature: PawPrint,
  motion: Waves,
  sound: AudioLines,
  fetch: FolderDown,
};
const stops = { sound: stopGeneration, fetch: stopFetch };

/** What is being generated or fetched, what comes next and what is ready, from anywhere in the app. */
export function ActivityPanel({
  jobs: { running, queued, finished },
  onOpen,
  refresh,
}: {
  jobs: ReturnType<typeof activity>;
  onOpen: (target: NonNullable<ActivityEntry["opens"]>) => Promise<void> | void;
  refresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [seenAt, setSeenAt] = useState(() => Number(localStorage.getItem("activitySeenAt") ?? 0));
  const [error, setError] = useState("");
  const working = running.length + queued.length;
  const isNew = ({ endedAt = 0 }: ActivityEntry) => endedAt > seenAt;
  const fresh = finished.filter(isNew).length;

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
  const row = (entry: ActivityEntry) => (
    <ActivityRow
      key={entry.id}
      entry={entry}
      isNew={isNew(entry)}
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
            Nothing is running. What you generate, add to a project or download shows up here.
          </p>
        )}
        <ActivityGroup title="Working">{running.map(row)}</ActivityGroup>
        <ActivityGroup title="Up next">{queued.map(row)}</ActivityGroup>
        <ActivityGroup title="Finished">{finished.map(row)}</ActivityGroup>
      </PopoverContent>
    </Popover>
  );
}

function ActivityGroup({ title, children }: { title: string; children: React.ReactNode[] }) {
  if (!children.length) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h3 className="px-1.5 text-xs font-medium text-muted-foreground">{title}</h3>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

function ActivityRow({
  entry,
  isNew,
  onOpen,
  onStop,
}: {
  entry: ActivityEntry;
  isNew: boolean;
  onOpen?: () => void;
  onStop: () => void;
}) {
  const Icon = icons[entry.medium];
  return (
    <li className="flex items-center gap-1 rounded-md hover:bg-muted">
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
          <span
            className={`truncate text-xs ${entry.state === "failed" ? "text-destructive" : "text-muted-foreground"}`}
          >
            {entry.status}
            {entry.startedAt && !entry.endedAt && <Elapsed since={entry.startedAt} />}
          </span>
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
    </li>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="tabular-nums"> · {elapsed(since, now)}</span>;
}
