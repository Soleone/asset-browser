import { useEffect, useState } from "react";
import { type Asset, type MeshJob, loadAsset, meshImageUrl, stopMesh } from "@/api";
import { Button } from "@/components/ui/button";
import { elapsed } from "@/FetchActivity";
import { Thumb } from "@/Thumb";

export type Reference = { src: string; label: string } & (
  | { image: string }
  | { imageData: string }
);

/** Every mesh job, newest first: what it does now, and what it made. */
export function MeshJobs({
  jobs,
  onReference,
  onReuse,
  onOpen,
  onError,
}: {
  jobs: MeshJob[];
  onReference: (job: MeshJob, reference: Reference) => void;
  onReuse: (job: MeshJob) => void;
  onOpen: (asset: Asset) => void;
  onError: (message: string) => void;
}) {
  const running = jobs.some((job) => !job.endedAt);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  if (!jobs.length)
    return (
      <p className="max-w-prose text-sm text-muted-foreground">
        Jobs appear here, including those started by the CLI. You can queue several and leave this
        page while they run.
      </p>
    );
  return (
    <ul className="flex flex-col divide-y border-y">
      {jobs.map((job) => {
        const images = job.results.flatMap((result) => ("image" in result ? [result.image] : []));
        const saved = job.results.find((result) => "path" in result);
        const settings = [
          job.kind === "character" ? "Character" : "Prop",
          job.pack ? (job.quality === "draft" ? "Draft" : "Standard") : "References",
          job.pack && job.triangles && `${job.triangles.toLocaleString()} triangles`,
          job.startedAt && elapsed(job.startedAt, job.endedAt ?? now),
        ].filter(Boolean);
        return (
          <li key={job.id} className="flex flex-col gap-3 py-3">
            <div className="flex min-w-0 items-start gap-3">
              {saved && <SavedMesh pack={saved.pack} path={saved.path} onOpen={onOpen} />}
              <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                <p className="line-clamp-2 wrap-anywhere font-medium">{job.prompt}</p>
                <p className="text-muted-foreground tabular-nums">{settings.join(" · ")}</p>
                {job.error ? (
                  <p role="alert" className="line-clamp-4 wrap-anywhere text-destructive">
                    {job.error}
                  </p>
                ) : (
                  (!job.endedAt || job.state === "stopped") && <p role="status">{job.progress}</p>
                )}
                {saved?.warnings?.map((warning) => (
                  <p key={warning} className="text-muted-foreground">
                    {warning}
                  </p>
                ))}
              </div>
              {job.endedAt ? (
                <Button variant="ghost" size="sm" onClick={() => onReuse(job)}>
                  Reuse
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={job.state === "stopping"}
                  onClick={() =>
                    void stopMesh(job.id).catch((problem: Error) => onError(problem.message))
                  }
                >
                  Stop
                </Button>
              )}
            </div>
            {images.length > 0 && (
              <div className="grid max-w-xl grid-cols-2 gap-2 sm:grid-cols-4">
                {images.map((image, index) => (
                  <button
                    key={image}
                    type="button"
                    aria-label={`Use reference ${index + 1}`}
                    onClick={() =>
                      onReference(job, {
                        image,
                        src: meshImageUrl(job.id, index),
                        label: `Reference ${index + 1}`,
                      })
                    }
                    className="overflow-hidden rounded-lg border bg-muted outline-offset-2 hover:border-ring focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <img
                      src={meshImageUrl(job.id, index)}
                      alt=""
                      className="aspect-square w-full object-contain"
                    />
                  </button>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function SavedMesh({
  pack,
  path,
  onOpen,
}: {
  pack: string;
  path: string;
  onOpen: (asset: Asset) => void;
}) {
  const [asset, setAsset] = useState<Asset | null>(null);
  useEffect(() => {
    let current = true;
    // A mesh deleted since then shows no picture.
    loadAsset(pack, path).then(
      (found) => current && setAsset(found),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [pack, path]);
  return (
    asset && (
      <button
        type="button"
        aria-label={`Open ${asset.name}`}
        onClick={() => onOpen(asset)}
        className="w-36 shrink-0 overflow-hidden rounded-lg border hover:border-ring"
      >
        <Thumb asset={asset} />
      </button>
    )
  );
}
