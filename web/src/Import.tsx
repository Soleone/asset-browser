import { ScrollTextIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ImportJob,
  type ImportOverview,
  type ImportQueue as Queue,
  type ImportSnapshot,
  loadImportDetails,
  loadImportQueue,
  redoImportStep,
  startImport,
  stopImport,
} from "@/api";
import { ImportPacks, Redo, StepRow, StepTable, count } from "@/ImportPacks";
import { ImportQueue, ImportRetry, type Shown, workingIds } from "@/ImportQueue";
import { ImportStatus, UsageRings } from "@/ImportStatus";
import { stepNames } from "@/Steps";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollingTabsContent, TabbedDialogContent } from "@/components/variants/dialog";

const clock = (time: number) => new Date(time).toTimeString().slice(0, 5);
const active = (job: ImportJob | null | undefined) =>
  job?.state === "running" || job?.state === "stopping";
// A line the log reads as trouble: a failure, an editor giving up or a pack left out. It stands out from the rest.
const trouble = / failed: |failed\b.*:| stops | stopped:|no longer on Fab|crashed /;

/** The import: what it does now and how far it has come, then its packs through three lenses (the line, what to retry, every pack) and its log. */
export function ImportDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [tab, setTab] = useState("queue");
  const [queue, setQueue] = useState<Queue>();
  const [overview, setOverview] = useState<ImportOverview>();
  const [job, setJob] = useState<ImportJob | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [troubleOnly, setTroubleOnly] = useState(false);
  const [stage, setStage] = useState(false);
  const [error, setError] = useState("");
  const [canStage, setCanStage] = useState(false);
  const [connected, setConnected] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const logBox = useRef<HTMLDivElement>(null);
  const running = active(job);

  const refreshQueue = useCallback(async () => setQueue(await loadImportQueue()), []);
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
    void refreshQueue();
    // A log line means a pack moved on, so the queue is read again once the lines settle.
    let settle: ReturnType<typeof setTimeout> | undefined;
    const events = new EventSource("/api/import/events");
    events.addEventListener("snapshot", (event) => {
      const snapshot: ImportSnapshot = JSON.parse(event.data);
      setJob(snapshot.job);
      setCanStage(snapshot.canStage);
      setLog(snapshot.log);
      setConnected(true);
    });
    events.addEventListener("job", (event) => setJob(JSON.parse(event.data)));
    events.addEventListener("log", (event) => {
      setLog((lines) => [...lines.slice(-499), JSON.parse(event.data)]);
      clearTimeout(settle);
      settle = setTimeout(() => void refreshQueue(), 2000);
    });
    events.onerror = () => setConnected(false);
    return () => {
      clearTimeout(settle);
      events.close();
    };
  }, [open, refreshQueue]);
  useEffect(() => {
    if (tab === "log") logBox.current?.scrollIntoView({ block: "end" });
  }, [log, tab, troubleOnly]);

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
  const openTab = (next: string) => {
    setTab(next);
    if (next === "packs" && !overview && !loadingDetails) void act(refresh);
  };
  const pick = (phase: Shown) => {
    if (phase === "imported") return openTab("packs");
    setTab(phase === "retry" || phase === "left-out" ? "retry" : "queue");
    requestAnimationFrame(() => document.getElementById(`queue-${phase}`)?.scrollIntoView());
  };

  const packs = overview?.packs.filter((p) => p.state !== "listing-only") ?? [];
  const totalOf = (states: Partial<Record<string, number>>) =>
    Object.entries(states)
      .filter(([state]) => state !== "none")
      .reduce((n, [, k]) => n + (k ?? 0), 0);
  const quota = (running && job?.live?.quota) || queue?.quota || {};
  const working = workingIds(running ? job?.live : undefined);
  // A pack an editor or the catalog has shows only under Working, not as the failure of its last try.
  const queuePacks = queue?.packs.map((pack) =>
    working.has(pack.id) ? { ...pack, phase: "waiting" as const, error: null } : pack,
  );
  const tally = (...phases: string[]) =>
    queuePacks?.filter((pack) => phases.includes(pack.phase)).length || "";
  const kept = new Set(queuePacks?.filter((pack) => pack.kept).map((pack) => pack.id));
  const shownLog = troubleOnly ? log.filter((line) => trouble.test(line)) : log;

  const controls = connected && (
    <span className="flex items-center gap-3">
      {canStage && !running && (
        <label className="flex items-center gap-2">
          <Checkbox checked={stage} onCheckedChange={setStage} />
          Download packs from Fab
        </label>
      )}
      {running ? (
        <Button
          variant="outline"
          size="sm"
          disabled={job?.state === "stopping"}
          onClick={() => void act(stopImport)}
        >
          Stop
        </Button>
      ) : (
        <Button size="sm" onClick={() => void act(() => startImport(stage))}>
          Start
        </Button>
      )}
    </span>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setConnected(false);
        onOpenChange(next);
      }}
    >
      <TabbedDialogContent className="sm:max-w-4xl">
        <div className="flex items-center gap-2 pr-8">
          <DialogHeader className="flex-1">
            <DialogTitle>Import</DialogTitle>
          </DialogHeader>
          <UsageRings quota={quota} />
        </div>
        <DialogDescription className="sr-only">
          Runs every import step still missing, with the lanes and limits from the settings file.
        </DialogDescription>
        <ImportStatus
          job={connected ? job : null}
          packs={queuePacks}
          controls={controls}
          onPick={pick}
        />
        {error && <p className="text-destructive">{error}</p>}
        <Tabs value={tab} onValueChange={openTab} className="min-h-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <TabsList>
              <TabsTrigger value="queue">
                Queue <Tally n={tally("waiting", "interrupted")} />
              </TabsTrigger>
              <TabsTrigger value="retry">
                Retry <Tally n={tally("retry", "left-out")} />
              </TabsTrigger>
              <TabsTrigger value="packs">Packs</TabsTrigger>
            </TabsList>
            <Button
              size="sm"
              variant={tab === "log" ? "secondary" : "ghost"}
              aria-pressed={tab === "log"}
              onClick={() => openTab(tab === "log" ? "queue" : "log")}
            >
              <ScrollTextIcon />
              Log
            </Button>
          </div>
          <ScrollingTabsContent value="queue">
            {queue ? (
              <ImportQueue
                packs={queuePacks!}
                live={running ? job?.live : undefined}
                now={job?.updatedAt ?? 0}
                act={act}
                onChanged={refreshQueue}
              />
            ) : (
              <p className="text-muted-foreground">Loading the queue…</p>
            )}
          </ScrollingTabsContent>
          <ScrollingTabsContent value="retry">
            {queue ? (
              <ImportRetry packs={queuePacks!} act={act} onChanged={refreshQueue} />
            ) : (
              <p className="text-muted-foreground">Loading the queue…</p>
            )}
          </ScrollingTabsContent>
          <ScrollingTabsContent value="packs">
            <div className="flex flex-col gap-6">
              <section className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-muted-foreground">
                  {overview ? `Counted at ${clock(overview.at)}` : "Counting the catalog…"}
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={loadingDetails}
                  onClick={() => void act(refresh)}
                >
                  {loadingDetails ? "Counting…" : "Count again"}
                </Button>
              </section>
              {overview && (
                <section className="flex min-w-0 flex-col gap-2">
                  <h3 className="font-medium">Steps</h3>
                  <StepTable>
                    {packs.length > 0 && (
                      <StepRow
                        step="stage"
                        states={{
                          done: overview.summary.imported,
                          missing: packs.filter((p) => ["waiting", "interrupted"].includes(p.phase))
                            .length,
                          failed: overview.summary.failed,
                        }}
                      >
                        <Redo
                          what={`the import of all ${count(overview.summary.imported)} imported packs, downloading and exporting each again`}
                          disabled={running}
                          onRedo={redoAll("stage")}
                        />
                      </StepRow>
                    )}
                    {Object.entries(overview.steps)
                      .filter(([, states]) => totalOf(states))
                      .map(([step, states]) => (
                        <StepRow key={step} step={step} states={states}>
                          <Redo
                            what={`“${stepNames[step] ?? step}” for all ${count(totalOf(states))} assets`}
                            disabled={running}
                            onRedo={redoAll(step)}
                          />
                        </StepRow>
                      ))}
                  </StepTable>
                </section>
              )}
              {overview && (
                <ImportPacks
                  overview={overview}
                  kept={kept}
                  working={working}
                  running={running}
                  act={act}
                  onChanged={refresh}
                />
              )}
            </div>
          </ScrollingTabsContent>
          <ScrollingTabsContent value="log">
            <div className="flex flex-col gap-2">
              <label className="flex items-center gap-2 text-muted-foreground">
                <Checkbox checked={troubleOnly} onCheckedChange={setTroubleOnly} />
                Failures only
              </label>
              <div className="font-mono text-xs break-words whitespace-pre-wrap">
                {shownLog.length
                  ? shownLog.map((line, i) => (
                      <p key={i} className={trouble.test(line) ? "" : "text-muted-foreground"}>
                        {line.replace(/^\S+ asset-browser: /, "")}
                      </p>
                    ))
                  : "Nothing logged yet."}
                <div ref={logBox} />
              </div>
            </div>
          </ScrollingTabsContent>
        </Tabs>
      </TabbedDialogContent>
    </Dialog>
  );
}

function Tally({ n }: { n: number | "" }) {
  return <span className="font-normal text-muted-foreground tabular-nums">{n}</span>;
}
