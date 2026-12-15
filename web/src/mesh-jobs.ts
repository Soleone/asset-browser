import { useCallback, useEffect, useState } from "react";
import { type MeshJob, type MeshSnapshot, loadMeshJobs } from "@/api";

export const activeMesh = (job: MeshJob) => !job.action && !job.endedAt;

/** Mesh jobs from this page, the CLI and collections. Jobs take minutes, so the page asks instead of listening. */
export function useMeshJobs(enabled: boolean) {
  const [state, setState] = useState<MeshSnapshot | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(
    () =>
      loadMeshJobs().then(
        (next) => {
          setState(next);
          setError("");
        },
        (problem: Error) => setError(problem.message),
      ),
    [],
  );
  const busy =
    state?.jobs.some((job) => !job.endedAt) ||
    state?.model === "loading" ||
    state?.model === "unloading";
  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const timer = setInterval(() => void refresh(), busy ? 2000 : 15_000);
    return () => clearInterval(timer);
  }, [enabled, busy, refresh]);
  return { state, error, refresh };
}

/** The middle build time of earlier jobs with the same kind and quality, in milliseconds. */
export function usualTime(jobs: MeshJob[], { kind, quality }: Pick<MeshJob, "kind" | "quality">) {
  const times = jobs
    .filter((job) => job.pack && !job.action && job.state === "done")
    .filter((job) => job.kind === kind && job.quality === quality)
    .flatMap((job) => (job.startedAt && job.endedAt ? [job.endedAt - job.startedAt] : []))
    .sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)];
}
