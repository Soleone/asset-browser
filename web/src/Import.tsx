import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ImportJob,
  type ImportOverview,
  type ImportSnapshot,
  loadImportDetails,
  redoImportStep,
  startImport,
  stopImport,
} from "@/api";
import { ImportPacks, Redo, STAGE_NAME, StepRow, count } from "@/ImportPacks";
import { stepNames } from "@/Steps";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AnchoredDialogContent } from "@/components/variants/dialog";

const clock = (time: number) => new Date(time).toTimeString().slice(0, 5);
const active = (job: ImportJob | null | undefined) =>
  job?.state === "running" || job?.state === "stopping";
const duration = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

function jobText(job: ImportJob | null) {
  if (!job) return "Not running from this page.";
  if (job.state === "running")
    return `Running since ${clock(job.startedAt)}${job.stage ? ", with downloads" : ""}, for ${duration(Date.now() - job.startedAt)}.`;
  if (job.state === "stopping") return "Stopping…";
  const at = clock(job.endedAt ?? job.startedAt);
  const took = duration((job.endedAt ?? job.startedAt) - job.startedAt);
  if (job.state === "done") {
    if (job.fab === "failed")
      return `Other import steps ended at ${at}. Fab downloads stopped early.`;
    if (job.fab === "partial")
      return `Finished at ${at}, after ${took}, with Fab packs left out or waiting to retry.`;
    return `Finished at ${at}, after ${took}.`;
  }
  if (job.state === "stopped") return `Stopped at ${at}, after ${took}.`;
  return `Failed at ${at}: ${job.error}`;
}

/** Live import controls, with catalog totals and per-pack actions on demand. */
export function ImportDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [overview, setOverview] = useState<ImportOverview>();
  const [job, setJob] = useState<ImportJob | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [stage, setStage] = useState(false);
  const [error, setError] = useState("");
  const [canStage, setCanStage] = useState(false);
  const [connected, setConnected] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const logBox = useRef<HTMLDivElement>(null);
  const running = active(job);

  const refresh = useCallback(async () => {
    setLoadingDetails(true);
    try {
      setOverview(await loadImportDetails());
    } finally {
      setLoadingDetails(false);
    }
  }, []);
  useEffect(() => {
    if (!open) return;
    const events = new EventSource("/api/import/events");
    events.addEventListener("snapshot", (event) => {
      const snapshot: ImportSnapshot = JSON.parse(event.data);
      setJob(snapshot.job);
      setCanStage(snapshot.canStage);
      setLog(snapshot.log);
      setConnected(true);
    });
    events.addEventListener("job", (event) => setJob(JSON.parse(event.data)));
    events.addEventListener("log", (event) =>
      setLog((lines) => [...lines.slice(-499), JSON.parse(event.data)]),
    );
    events.onerror = () => setConnected(false);
    return () => events.close();
  }, [open]);
  useEffect(() => {
    logBox.current?.scrollTo({ top: logBox.current.scrollHeight });
  }, [log]);

  const act = useCallback(async (action: () => Promise<unknown>) => {
    try {
      setError("");
      await action();
    } catch (failed) {
      setError((failed as Error).message);
    }
  }, []);
  const redoAll = (step: string) => () =>
    act(async () => {
      await redoImportStep(step, "");
      await refresh();
    });

  const packs = overview?.packs.filter((p) => p.state !== "listing-only") ?? [];
  const failedPacks = packs.filter((p) => p.error).length;
  const notImported = packs.filter((p) => p.state !== "imported" && !p.error).length;
  const totalOf = (states: Partial<Record<string, number>>) =>
    Object.entries(states)
      .filter(([state]) => state !== "none")
      .reduce((n, [, k]) => n + (k ?? 0), 0);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setConnected(false);
        onOpenChange(next);
      }}
    >
      <AnchoredDialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Import</DialogTitle>
          <DialogDescription>
            Runs every import step still missing, like asset-browser import, with the lanes and
            limits from the settings file. Stop keeps what is done; a pack that was downloading
            starts over on the next run.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-3">
          <p
            className={`basis-full sm:flex-1 ${job?.state === "failed" ? "text-destructive" : ""}`}
          >
            {connected ? jobText(job) : "Connecting to import progress…"}
          </p>
          {connected && canStage && !running && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={stage} onCheckedChange={setStage} />
              Download packs from Fab
            </label>
          )}
          {running ? (
            <Button
              variant="outline"
              disabled={!connected || job?.state === "stopping"}
              onClick={() => void act(stopImport)}
            >
              Stop
            </Button>
          ) : (
            <Button disabled={!connected} onClick={() => void act(() => startImport(stage))}>
              Start
            </Button>
          )}
        </div>
        {connected && canStage && !running && (
          <p className="text-sm text-muted-foreground">
            {stage
              ? "Checks your Fab library for new and updated packs, then downloads and exports pending packs in scratch editors."
              : "Opens no editor: only the packs already imported get their remaining steps."}
          </p>
        )}
        {error && <p className="text-destructive">{error}</p>}
        {job && job.status.length > 0 && (
          <section className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <h3 className="font-medium">This run</h3>
              {job.updatedAt && (
                <p className="text-xs text-muted-foreground tabular-nums">
                  {running ? "Updated" : "Last update"}{" "}
                  {new Date(job.updatedAt).toLocaleTimeString()}
                </p>
              )}
            </div>
            <ul className="flex flex-col text-sm wrap-break-word whitespace-pre-wrap text-muted-foreground tabular-nums">
              {job.status.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </section>
        )}
        <section className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-medium">Catalog details</h3>
            <p className="text-sm text-muted-foreground">
              {overview
                ? `Snapshot at ${clock(overview.at)}`
                : "Load catalog totals, pack status, and vision quota."}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={loadingDetails}
            onClick={() => void act(refresh)}
          >
            {loadingDetails ? "Loading…" : overview ? "Refresh details" : "Load details"}
          </Button>
        </section>
        {overview && (
          <section className="flex min-w-0 flex-col gap-2">
            <h3 className="font-medium">Steps</h3>
            {packs.length > 0 && (
              <StepRow
                name={STAGE_NAME}
                states={{
                  done: overview.summary.imported,
                  missing: notImported,
                  failed: failedPacks,
                }}
              >
                <Redo
                  what={`“${STAGE_NAME}” for all ${count(overview.summary.imported)} imported packs, downloading each again`}
                  disabled={running}
                  onRedo={redoAll("stage")}
                />
              </StepRow>
            )}
            {Object.entries(overview.steps)
              .filter(([, states]) => totalOf(states))
              .map(([step, states]) => (
                <StepRow key={step} name={stepNames[step] ?? step} states={states}>
                  <Redo
                    what={`“${stepNames[step] ?? step}” for all ${count(totalOf(states))} assets`}
                    disabled={running}
                    onRedo={redoAll(step)}
                  />
                </StepRow>
              ))}
          </section>
        )}
        {overview && (
          <ImportPacks overview={overview} running={running} act={act} onChanged={refresh} />
        )}
        {overview && (
          <section className="flex min-w-0 flex-col gap-1 text-sm">
            <h3 className="font-medium">Vision quota</h3>
            {overview.vision.map(({ analyzer, pause }) => {
              const windows = overview.quota[analyzer.split(":")[0]];
              return (
                <p key={analyzer}>
                  {analyzer}:{" "}
                  {windows
                    ? windows
                        .map(
                          (w) =>
                            `${w.name} ${Math.round(w.used)}% used, resets ${clock(w.resetAt)}`,
                        )
                        .join("; ")
                    : "usage unknown"}
                  {pause && (
                    <span className="text-muted-foreground">
                      {" "}
                      · {pause.resetAt ? `waits until ${clock(pause.resetAt)}` : "stopped"}:{" "}
                      {pause.reason}
                    </span>
                  )}
                </p>
              );
            })}
          </section>
        )}
        <details className="flex flex-col gap-1">
          <summary className="font-medium">Log</summary>
          <div
            ref={logBox}
            className="max-h-72 overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap"
          >
            {log.length
              ? log.map((line, i) => <div key={i}>{line.replace(" asset-browser:", "")}</div>)
              : "Nothing logged yet."}
          </div>
        </details>
      </AnchoredDialogContent>
    </Dialog>
  );
}
