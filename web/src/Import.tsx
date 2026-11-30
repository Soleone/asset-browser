import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ImportJob,
  type ImportOverview,
  loadImport,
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
  if (job.state === "done") return `Finished at ${at}, after ${took}.`;
  if (job.state === "stopped") return `Stopped at ${at}, after ${took}.`;
  return `Failed at ${at}: ${job.error}`;
}

/** Starts and stops the import, shows what this run added and every pack's status, and redoes a step. */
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
  const lastState = useRef<string | undefined>(undefined);
  const logBox = useRef<HTMLDivElement>(null);
  const running = active(job);

  const refresh = useCallback(
    () =>
      loadImport().then(
        (found) => {
          setOverview(found);
          setLog(found.log);
        },
        (failed: Error) => setError(failed.message),
      ),
    [],
  );
  useEffect(() => {
    if (!open) return;
    void refresh();
    const events = new EventSource("/api/import/events");
    events.addEventListener("job", (event) => {
      const next: ImportJob | null = JSON.parse(event.data);
      // A run that starts or ends changes the counts at once, so they load again then.
      if (active({ state: lastState.current } as ImportJob) !== active(next)) void refresh();
      lastState.current = next?.state;
      setJob(next);
    });
    events.addEventListener("log", (event) =>
      setLog((lines) => [...lines.slice(-499), JSON.parse(event.data)]),
    );
    return () => events.close();
  }, [open, refresh]);
  useEffect(() => {
    if (!open || !running) return;
    const id = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(id);
  }, [open, running, refresh]);
  useEffect(() => {
    logBox.current?.scrollTo({ top: logBox.current.scrollHeight });
  }, [log]);

  const act = async (action: () => Promise<unknown>) => {
    try {
      setError("");
      await action();
    } catch (failed) {
      setError((failed as Error).message);
    }
  };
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
  const thisRun = overview?.thisRun;
  const gains: [string, number][] = thisRun
    ? [
        ...(thisRun.finished ? [["packs finished", thisRun.finished] as [string, number]] : []),
        ...(thisRun.imported
          ? [[`packs ${STAGE_NAME.toLowerCase()}`, thisRun.imported] as [string, number]]
          : []),
        ...Object.entries(thisRun.steps).map(([step, n]): [string, number] => [
          stepNames[step] ?? step,
          n,
        ]),
      ]
    : [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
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
          <p className={`flex-1 ${job?.state === "failed" ? "text-destructive" : ""}`}>
            {jobText(job)}
          </p>
          {overview?.canStage && !running && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={stage} onCheckedChange={setStage} />
              Download packs from Fab
            </label>
          )}
          {running ? (
            <Button
              variant="outline"
              disabled={job?.state === "stopping"}
              onClick={() => void act(stopImport)}
            >
              Stop
            </Button>
          ) : (
            <Button onClick={() => void act(() => startImport(stage))}>Start</Button>
          )}
        </div>
        {overview?.canStage && !running && (
          <p className="text-sm text-muted-foreground">
            {stage
              ? `Opens an Unreal editor to check your Fab library for new and updated packs, then downloads each pack not yet imported (${count(notImported)} now) and exports its assets in scratch editors.`
              : "Opens no editor: only the packs already imported get their remaining steps."}
          </p>
        )}
        {error && <p className="text-destructive">{error}</p>}
        {job && thisRun && (
          <section className="flex min-w-0 flex-col gap-3 rounded-lg border p-3">
            <h3 className="font-medium">This run</h3>
            {gains.length ? (
              <div className="flex flex-wrap gap-x-8 gap-y-3">
                {gains.map(([label, n]) => (
                  <div key={label} className="flex flex-col">
                    <span className="text-xl font-semibold text-success tabular-nums">
                      +{count(n)}
                    </span>
                    <span className="text-xs text-muted-foreground">{label}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {running ? "Nothing finished yet." : "Nothing new this run."}
              </p>
            )}
            {running && job.status.length > 0 && (
              <ul className="flex flex-col font-mono text-xs whitespace-pre-wrap text-muted-foreground">
                {job.status.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}
          </section>
        )}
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
                gained={thisRun?.imported}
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
                <StepRow
                  key={step}
                  name={stepNames[step] ?? step}
                  states={states}
                  gained={thisRun?.steps[step]}
                >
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
