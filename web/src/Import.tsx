import { useCallback, useEffect, useRef, useState } from "react";
import {
  type Catalog,
  type Folder,
  type ImportJob,
  type ImportOverview,
  changeFolders,
  loadFolders,
  loadImport,
  redoImportStep,
  startImport,
  stopImport,
} from "@/api";
import { FilterSelect } from "@/FilterSelect";
import { stepNames } from "@/Steps";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AnchoredDialogContent } from "@/components/variants/dialog";

const ALL = "all";
const STAGE = "stage";
const count = (n = 0) => n.toLocaleString();
const clock = (time: number) => new Date(time).toTimeString().slice(0, 5);
const active = (job: ImportJob | null | undefined) =>
  job?.state === "running" || job?.state === "stopping";

function jobText(job: ImportJob | null) {
  if (!job) return "Not running from this page.";
  if (job.state === "running")
    return `Running since ${clock(job.startedAt)}${job.stage ? ", with downloads" : ""}.`;
  if (job.state === "stopping") return "Stopping…";
  const at = clock(job.endedAt ?? job.startedAt);
  if (job.state === "done") return `Finished at ${at}.`;
  if (job.state === "stopped") return `Stopped at ${at}.`;
  return `Failed at ${at}: ${job.error}`;
}

/** Starts and stops the import, follows its status and log as it runs, and redoes a step. */
export function ImportDialog({
  open,
  onOpenChange,
  catalog,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: Catalog;
}) {
  const [overview, setOverview] = useState<ImportOverview>();
  const [job, setJob] = useState<ImportJob | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [stage, setStage] = useState(false);
  const [pack, setPack] = useState(ALL);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folderPath, setFolderPath] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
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
    loadFolders().then(
      (found) => setFolders(found.folders),
      (failed: Error) => setError(failed.message),
    );
    const events = new EventSource("/api/import/events");
    events.addEventListener("job", (event) => {
      const next: ImportJob | null = JSON.parse(event.data);
      // The counts change most when a run ends, so they load again then.
      if (active({ state: lastState.current } as ImportJob) && !active(next)) void refresh();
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
    const id = setInterval(() => void refresh(), 30_000);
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
  const redo = (step: string) =>
    act(async () => {
      await redoImportStep(step, pack === ALL ? "" : pack);
      setConfirming(null);
      await refresh();
    });

  const changeFolder = (change: { add: string } | { remove: string }) =>
    act(async () => {
      setFolders((await changeFolders(change)).folders);
      setFolderPath("");
      setRemoving(null);
    });
  // A folder's packs are the folder itself and its subfolders.
  const folderAssets = (path: string) =>
    catalog.packs
      .filter((p) => p.pack === path || p.pack.startsWith(`${path}/`))
      .reduce((sum, p) => sum + p.assets, 0);

  const packs = overview?.packs.filter((p) => p.state !== "listing-only") ?? [];
  const failedPacks = packs.filter((p) => p.error);
  const packItems = [
    { value: ALL, label: "All packs" },
    ...catalog.packs.map((p) => ({ value: p.pack, label: p.title })),
  ];
  const packTitle = packItems.find((item) => item.value === pack)?.label;
  const rows: [string, string, Partial<Record<string, number>>][] = overview
    ? [
        [
          STAGE,
          "Downloaded and exported (packs)",
          {
            done: overview.summary.imported,
            missing: packs.filter((p) => p.state !== "imported" && !p.error).length,
            failed: failedPacks.length,
          },
        ],
        ...Object.entries(overview.steps).map(
          ([step, counts]): [string, string, Partial<Record<string, number>>] => [
            step,
            stepNames[step] ?? step,
            counts,
          ],
        ),
      ]
    : [];

  const confirmRow = rows.find(([step]) => step === confirming);
  const redoScope = ([step, , counts]: (typeof rows)[number]) => {
    if (pack !== ALL) return `for ${packTitle}`;
    if (step === STAGE)
      return `for all ${count(counts.done)} imported packs, downloading each again`;
    const total = Object.entries(counts)
      .filter(([state]) => state !== "none")
      .reduce((sum, [, n]) => sum + (n ?? 0), 0);
    return `for all ${count(total)} assets`;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AnchoredDialogContent className="sm:max-w-3xl">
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
              ? `Opens an Unreal editor to check your Fab library for new and updated packs, then downloads each pack not yet imported (${count(rows[0]?.[2].missing)} now) and exports its assets in scratch editors.`
              : "Opens no editor: only the packs already imported get their remaining steps."}
          </p>
        )}
        {error && <p className="text-destructive">{error}</p>}
        {running && job && job.status.length > 0 && (
          <pre className="overflow-x-auto rounded-md border p-2 text-xs">
            {job.status.join("\n")}
          </pre>
        )}
        <section className="flex flex-col gap-2 text-sm">
          <h3 className="font-medium">Folders</h3>
          <p className="text-muted-foreground">
            Sounds and pictures from these folders come in with each Start, besides Fab. Each
            subfolder is a pack. The files are only read, and only new or changed ones are
            converted.
          </p>
          {folders.map((folder) => (
            <div key={folder.path} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 break-all">
                {folder.path}
                <span className="text-muted-foreground">
                  {" "}
                  · {folder.found ? `${count(folderAssets(folder.path))} assets` : "not reachable"}
                </span>
              </span>
              {removing === folder.path ? (
                <>
                  <span>Remove its assets from the catalog? The folder stays.</span>
                  <Button size="sm" onClick={() => void changeFolder({ remove: folder.path })}>
                    Remove
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={running}
                  onClick={() => setRemoving(folder.path)}
                >
                  Remove
                </Button>
              )}
            </div>
          ))}
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (folderPath.trim()) void changeFolder({ add: folderPath.trim() });
            }}
          >
            <Input
              placeholder="A folder of sounds or pictures, e.g. D:\Downloads\Audio"
              value={folderPath}
              onChange={(event) => setFolderPath(event.target.value)}
            />
            <Button type="submit">Add</Button>
          </form>
        </section>
        {overview && (
          <section className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-medium">Steps</h3>
              <span className="flex items-center gap-2 text-sm text-muted-foreground">
                Redo applies to
                <FilterSelect items={packItems} value={pack} onChange={setPack} />
              </span>
            </div>
            <table className="w-full text-sm tabular-nums">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="font-normal">Step</th>
                  <th className="text-right font-normal">Done</th>
                  <th className="text-right font-normal">Not yet</th>
                  <th className="text-right font-normal">To redo</th>
                  <th className="text-right font-normal">Failed</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map(([step, name, counts]) => (
                  <tr key={step} className="border-t">
                    <td className="py-1">{name}</td>
                    <td className="text-right">{count(counts.done)}</td>
                    <td className="text-right">{count(counts.missing)}</td>
                    <td className="text-right">{count(counts.stale)}</td>
                    <td className={`text-right ${counts.failed ? "text-destructive" : ""}`}>
                      {count(counts.failed)}
                    </td>
                    <td className="py-1 text-right">
                      <Button
                        size="sm"
                        variant={confirming === step ? "secondary" : "ghost"}
                        disabled={running}
                        onClick={() => setConfirming(step)}
                      >
                        Redo
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {confirmRow && (
              <div className="flex flex-wrap items-center justify-end gap-2 text-sm">
                <span>
                  Redo “{confirmRow[1]}” {redoScope(confirmRow)}?
                </span>
                <Button size="sm" onClick={() => void redo(confirmRow[0])}>
                  Redo
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                  Cancel
                </Button>
              </div>
            )}
          </section>
        )}
        {overview && (
          <section className="flex flex-col gap-1 text-sm">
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
        {overview && failedPacks.length > 0 && (
          <section className="flex flex-col gap-1 text-sm">
            <h3 className="font-medium">Packs that failed</h3>
            <ul className="flex flex-col gap-1">
              {failedPacks.map((p) => (
                <li key={p.listingId}>
                  {p.title}
                  <p className="text-xs break-words text-muted-foreground">{p.error}</p>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="flex flex-col gap-1">
          <h3 className="font-medium">Log</h3>
          <div
            ref={logBox}
            className="max-h-72 overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap"
          >
            {log.length
              ? log.map((line, i) => <div key={i}>{line.replace(" asset-browser:", "")}</div>)
              : "Nothing logged yet."}
          </div>
        </section>
      </AnchoredDialogContent>
    </Dialog>
  );
}
