import { ScrollTextIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ImportOverview,
  type ImportQueue as Queue,
  loadImportDetails,
  loadImportQueue,
  redoImportStep,
  startImport,
  stopImport,
} from "@/api";
import { ImportPacks, Redo, StepRow, StepTable, count } from "@/ImportPacks";
import { ImportQueue, ImportRetry, type Shown, workingIds } from "@/ImportQueue";
import { ImportStatus, UsageRings } from "@/ImportStatus";
import { type ImportFeed, importing } from "@/import-job";
import { stepNames } from "@/Steps";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollingTabsContent, TabbedDialogContent } from "@/components/variants/dialog";

const clock = (time: number) => new Date(time).toTimeString().slice(0, 5);
// A line the log reads as trouble: a failure, an editor giving up or a pack left out. It stands out from the rest.
const trouble = / failed: |failed\b.*:| stops | stopped:|no longer on Fab|crashed /;

/** The import: what it does now and how far it has come, then its packs through three lenses (the line, what to retry, every pack) and its log. */
export function ImportDialog({
  feed,
  open,
  onOpenChange,
  onConnect,
}: {
  feed: ImportFeed;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Goes to where Fab is connected. */
  onConnect: () => void;
}) {
  const { job, log, canStage, connected } = feed;
  const state = job?.state;
  const [tab, setTab] = useState("queue");
  const [queue, setQueue] = useState<Queue>();
  const [overview, setOverview] = useState<ImportOverview>();
  const [troubleOnly, setTroubleOnly] = useState(false);
  const [stage, setStage] = useState(false);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [loadingDetails, setLoadingDetails] = useState(false);
  const logBox = useRef<HTMLDivElement>(null);
  const running = importing(feed);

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
    if (open) void refreshQueue();
  }, [open, state, refreshQueue]);
  useEffect(() => {
    if (!open) return;
    // A log line means a pack moved on, so the queue is read again once the lines settle.
    const settle = setTimeout(() => void refreshQueue(), 2000);
    return () => clearTimeout(settle);
  }, [open, log, refreshQueue]);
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
  const waiting = queuePacks?.filter((pack) => ["waiting", "interrupted"].includes(pack.phase));
  // A chosen pack may have been left out or imported since.
  const picked = waiting?.filter(({ id }) => chosen.has(id)).map(({ id }) => id) ?? [];
  const kept = new Set(queuePacks?.filter((pack) => pack.kept).map((pack) => pack.id));
  const shownLog = troubleOnly ? log.filter((line) => trouble.test(line)) : log;

  const start = (what: Parameters<typeof startImport>[0]) => () =>
    void act(async () => {
      await startImport(what);
      setChosen(new Set());
    });
  const controls = connected && (
    <span className="flex flex-wrap items-center gap-3">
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
        <>
          {canStage ? (
            <Button variant="outline" size="sm" onClick={start({ list: true })}>
              Look for new packs
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={onConnect}>
              Connect Fab
            </Button>
          )}
          {picked.length > 0 ? (
            <Button size="sm" onClick={start({ packs: picked })}>
              Import {count(picked.length)} {picked.length === 1 ? "pack" : "packs"}
            </Button>
          ) : (
            <>
              {/* A first import is about a few packs; everything at once is for a library that works. */}
              {canStage && tally("imported") && waiting && waiting.length > 0 && (
                <label className="flex items-center gap-2">
                  <Checkbox checked={stage} onCheckedChange={setStage} />
                  Download all {count(waiting.length)} waiting packs
                </label>
              )}
              <Button size="sm" onClick={start({ stage })}>
                Start
              </Button>
            </>
          )}
        </>
      )}
    </span>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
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
                chosen={chosen}
                onChoose={canStage && !running ? setChosen : undefined}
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
                        {line.replace(/^\S+ supplydrop: /, "")}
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
