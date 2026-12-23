import { useEffect, useState } from "react";
import {
  type Asset,
  type MasterResult,
  generatedMesh,
  loadMaster,
  startMaster,
  stopMesh,
  refreshedPreview,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

export function MeshDelivery({
  asset,
  min,
  max,
  onPreview,
}: {
  asset: Asset;
  min: number;
  max: number;
  onPreview: (asset: Asset) => void;
}) {
  const [result, setResult] = useState<MasterResult>();
  const [job, setJob] = useState<string>();
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [triangles, setTriangles] = useState(String(max));
  const [direct, setDirect] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const target = Number(triangles);
  const busy = Boolean(progress);

  async function start(action: "inspect" | "export" | "purge" | "preview") {
    setConfirm(false);
    setError("");
    setProgress("Queued");
    try {
      const request =
        action === "export"
          ? startMaster(asset, action, target, direct ? "direct" : "grid")
          : startMaster(asset, action);
      setJob((await request).job.id);
    } catch (problem) {
      setError((problem as Error).message);
      setProgress("");
    }
  }

  useEffect(() => {
    if (!job) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll(id: string) {
      try {
        const {
          jobs: [current],
        } = await loadMaster(id, controller.signal);
        if (!current) throw new Error("Check the master again to see the current export.");
        if (!current.endedAt) {
          setProgress(current.progress);
          timer = setTimeout(() => void poll(id), 1500);
          return;
        }
        if (current.state !== "done") throw new Error(current.error ?? current.progress);
        const result = current.results[0];
        if ("previewRig" in result) {
          const updated = await refreshedPreview(asset);
          if (!controller.signal.aborted) onPreview(updated);
        } else setResult(result);
      } catch (problem) {
        if (controller.signal.aborted) return;
        setError((problem as Error).message);
      }
      setProgress("");
      setJob(undefined);
    }
    void poll(job);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [job, asset, onPreview]);

  const active = result?.delivery;
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-sm">
      <h3 className="font-medium">Game mesh</h3>
      {generatedMesh(asset)?.kind === "character" && asset.metadata.previewRig !== "manny" && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void start("preview")}>
          Prepare animation preview
        </Button>
      )}
      {active && (
        <p>
          {active.triangles.toLocaleString()} triangles · {active.route ?? "grid"}
          {result?.reused && " · reused saved export"}
        </p>
      )}
      {active?.warnings?.map((warning) => (
        <p key={warning}>{warning}</p>
      ))}
      {result?.available === false && <p>No local master. Fetch still uses the saved FBX.</p>}
      {!result && !busy && (
        <Button size="sm" variant="outline" onClick={() => void start("inspect")}>
          Check local master
        </Button>
      )}
      {result?.available && (
        <>
          <p className="text-muted-foreground">
            Rebuild the FBX without AI. The Browse preview and existing Unreal imports stay
            unchanged.
          </p>
          <label>
            Target triangles ({min.toLocaleString()} to {max.toLocaleString()})
            <Input
              disabled={busy}
              type="number"
              min={min}
              max={max}
              value={triangles}
              onChange={(e) => setTriangles(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-2">
            <Checkbox disabled={busy} checked={direct} onCheckedChange={setDirect} />
            Direct simplification (experimental, may tear thin surfaces)
          </label>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={busy || !Number.isInteger(target) || target < min || target > max}
              onClick={() => void start("export")}
            >
              Update FBX
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setTriangles(String(min));
                setDirect(false);
              }}
            >
              Use default target
            </Button>
          </div>
          {result.bytes !== undefined && (
            <p>Local master and exports: {(result.bytes / 1048576).toFixed(1)} MiB</p>
          )}
          {confirm && (
            <p>
              Delete the master and all cached exports? Only the active FBX and Browse files will
              remain. This cannot be undone.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={confirm ? "destructive" : "ghost"}
              disabled={busy}
              onClick={() => (confirm ? void start("purge") : setConfirm(true))}
            >
              {confirm ? "Delete permanently" : "Remove local master"}
            </Button>
            {confirm && (
              <Button variant="outline" size="sm" onClick={() => setConfirm(false)}>
                Cancel
              </Button>
            )}
          </div>
        </>
      )}
      {busy && <p role="status">{progress}</p>}
      {job && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void stopMesh(job).catch((problem: Error) => setError(problem.message))}
        >
          Stop
        </Button>
      )}
      {error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
