import { useEffect, useState } from "react";
import { SHOWCASE, stopFetch, type FetchJob, type FetchPhase } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { AnchoredDialogContent } from "@/components/variants/dialog";

export function useFetchActivity() {
  const [jobs, setJobs] = useState<FetchJob[]>([]);
  useEffect(() => {
    if (SHOWCASE) return;
    const stream = new EventSource("/api/fetch/events");
    stream.addEventListener("snapshot", (event: MessageEvent<string>) => {
      const snapshot: { jobs: FetchJob[] } = JSON.parse(event.data);
      setJobs(snapshot.jobs);
    });
    stream.addEventListener("job", (event: MessageEvent<string>) => {
      const next: FetchJob = JSON.parse(event.data);
      setJobs((previous) =>
        previous.some(({ id }) => id === next.id)
          ? previous.map((job) => (job.id === next.id ? next : job))
          : [next, ...previous].slice(0, 32),
      );
    });
    return () => stream.close();
  }, []);
  return jobs;
}

function activeFetch(job: FetchJob) {
  return job.state === "running" || job.state === "stopping";
}

export function phaseLabel(phase?: FetchPhase) {
  switch (phase?.name) {
    case "starting":
      return "Starting scratch editor";
    case "downloading":
      return "Downloading with Fab";
    case "dependencies":
      return "Reading dependencies";
    case "exporting":
      return "Exporting with legacy worker";
    case "moving":
      return `Moving into ${phase.folder}`;
    case "copying":
      return `Copying ${phase.files} files`;
    case "retaining":
      return "Saving the kept copy";
    case "rescanning":
      return "Rescanning the project editor";
    case "importing":
      return `Importing ${phase.files} generated assets`;
    case "done":
      return "Done";
    default:
      return "Waiting to start";
  }
}

export function elapsed(start: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

const sizeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
export function size(bytes: number) {
  return bytes >= 1e9
    ? `${sizeFormat.format(bytes / 1e9)} GB`
    : `${sizeFormat.format(bytes / 1e6)} MB`;
}

export function downloadLabel(phase?: FetchPhase) {
  if (phase?.name !== "downloading") return undefined;
  if (phase.bytes === undefined)
    return phase.totalBytes ? `Estimated download: ${size(phase.totalBytes)}` : undefined;
  return `${size(phase.bytes)} added to Fab cache${phase.totalBytes ? ` · ${size(phase.totalBytes)} estimated download` : ""}${phase.bytesPerSecond ? ` · ${size(phase.bytesPerSecond)}/s` : ""}`;
}

function description(job: FetchJob) {
  const source = job.source === "cli" ? "CLI" : "Browser";
  if (job.download) return `${source} · Download for later`;
  const names = job.picked.slice(0, 3).join(", ");
  return `${source} · ${names}${job.picked.length > 3 ? ` and ${job.picked.length - 3} more` : ""}`;
}

export function fetchSummary(job: FetchJob) {
  if (job.download) {
    const title = job.packs[0];
    if (job.state === "done") return `${title}: Ready to fetch`;
    if (job.state === "failed") return `${title}: Download failed`;
    if (job.state === "stopped") return `${title}: Download stopped`;
    if (job.state === "stopping") return `${title}: Stopping download`;
    return `${title}: ${phaseLabel(job.phases.at(-1))}`;
  }
  if (job.state === "done") {
    const files = job.result?.copied?.reduce((sum, entry) => sum + entry.files, 0) ?? 0;
    const imported = job.result?.imported?.length ?? 0;
    const summary = imported ? `${imported} ${imported === 1 ? "asset" : "assets"} imported` : "";
    const results = [files || !imported ? `${files} files copied` : "", summary].filter(Boolean);
    return `Added to ${job.project}: ${results.join(", ")}${job.result?.warning ? " (warning)" : ""}`;
  }
  if (job.state === "failed") return `Adding to ${job.project} failed`;
  if (job.state === "stopped") return `Stopped adding to ${job.project}`;
  if (job.state === "stopping") return `Stopping fetch for ${job.project}`;
  return `${job.project}: ${phaseLabel(job.phases.at(-1))}`;
}

function RunningFetch({ job }: { job: FetchJob }) {
  const [now, setNow] = useState(Date.now);
  const [request, setRequest] = useState<{ id: string; error?: string }>();
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const phase = job.phases.at(-1);
  const transfer = downloadLabel(phase);
  const stopping = job.state === "stopping" || (request?.id === job.id && !request.error);
  const stop = async () => {
    setRequest({ id: job.id });
    try {
      await stopFetch(job.id);
    } catch (error) {
      setRequest({ id: job.id, error: (error as Error).message });
    }
  };
  return (
    <section aria-label="Running fetch" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-medium wrap-anywhere">{job.project ?? job.packs[0]}</h3>
          <p className="text-sm wrap-anywhere text-muted-foreground">{description(job)}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={
            stopping ||
            ["copying", "retaining", "rescanning", "importing"].includes(phase?.name ?? "")
          }
          onClick={() => void stop()}
        >
          {stopping ? "Stopping…" : "Stop"}
        </Button>
      </div>
      <p className="text-sm wrap-anywhere">
        <span className="font-medium">{phaseLabel(phase)}</span>
        {phase?.title && ` · ${phase.title}`}{" "}
        {phase && (
          <span className="text-muted-foreground tabular-nums">
            · {elapsed(phase.startedAt, now)}
          </span>
        )}
      </p>
      {transfer && <p className="text-xs text-muted-foreground tabular-nums">{transfer}</p>}
      {request?.id === job.id && request.error && (
        <p role="status" className="text-sm text-destructive">
          {request.error}
        </p>
      )}
      <FetchLog job={job} />
    </section>
  );
}

function FetchLog({ job }: { job: FetchJob }) {
  return job.progress.length ? (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer py-1">Progress log ({job.progress.length})</summary>
      <pre className="max-h-48 overflow-auto rounded-md border p-2 wrap-anywhere whitespace-pre-wrap">
        {job.progress.join("\n")}
      </pre>
    </details>
  ) : null;
}

export function FetchActivity({
  jobs,
  open,
  onOpenChange,
}: {
  jobs: FetchJob[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const running = jobs.find(activeFetch);
  const queued = jobs.filter((job) => job.state === "queued").reverse();
  const finished = jobs
    .filter((job) => job.endedAt !== undefined)
    .sort((a, b) => b.endedAt! - a.endedAt!)
    .slice(0, 5);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AnchoredDialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Fetch activity</DialogTitle>
          <DialogDescription>
            Project adds and pack downloads from the browser and CLI.
          </DialogDescription>
        </DialogHeader>
        {running ? (
          <RunningFetch key={running.id} job={running} />
        ) : (
          <p className="text-sm text-muted-foreground">No fetch is running.</p>
        )}
        {queued.length > 0 && (
          <section aria-label="Queued fetches" className="flex flex-col gap-2">
            <Separator />
            <h3 className="text-sm font-medium">Queued ({queued.length})</h3>
            <ol className="flex flex-col gap-2">
              {queued.map((job) => (
                <li key={job.id} className="text-sm wrap-anywhere">
                  {job.project ?? job.packs[0]}{" "}
                  <span className="text-muted-foreground">· {description(job)}</span>
                </li>
              ))}
            </ol>
          </section>
        )}
        {finished.length > 0 && (
          <section aria-label="Recent fetches" className="flex flex-col gap-2">
            <Separator />
            <h3 className="text-sm font-medium">Recent</h3>
            <ul className="flex flex-col gap-3">
              {finished.map((job) => (
                <li key={job.id} className="flex flex-col gap-1 text-sm wrap-anywhere">
                  <div className="flex flex-wrap items-center gap-2">
                    <span>{fetchSummary(job)}</span>
                    <Badge variant={job.state === "failed" ? "destructive" : "secondary"}>
                      {job.state === "done"
                        ? "Done"
                        : job.state === "failed"
                          ? "Failed"
                          : "Stopped"}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">{description(job)}</p>
                  {job.result?.imported?.map(({ to, nanite }) => (
                    <p key={to} className="text-xs text-muted-foreground">
                      {to}
                      {nanite !== undefined && ` · Nanite ${nanite ? "on" : "off"}`}
                    </p>
                  ))}
                  {job.result?.linked?.map((skeleton) => (
                    <p key={skeleton} className="text-xs text-muted-foreground">
                      Your characters can now play clips on {skeleton}
                    </p>
                  ))}
                  {(job.error || job.result?.warning) && (
                    <p className="text-xs text-muted-foreground">
                      {job.error ?? job.result?.warning}
                    </p>
                  )}
                  <FetchLog job={job} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </AnchoredDialogContent>
    </Dialog>
  );
}
