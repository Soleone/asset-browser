import { useCallback, useEffect, useState } from "react";
import type { GenerationJob, GenerationSnapshot } from "@/api";

/** Sound jobs, live. Each stream holds one of the browser's few connections, so it opens only once it is needed. */
export function useSoundJobs(enabled: boolean) {
  const [state, setState] = useState<GenerationSnapshot | null>(null);
  const [connected, setConnected] = useState(true);
  const changeJobs = useCallback(
    (change: (jobs: GenerationJob[]) => GenerationJob[]) =>
      setState((current) => current && { ...current, jobs: change(current.jobs) }),
    [],
  );
  useEffect(() => {
    if (!enabled) return;
    const stream = new EventSource("/api/generate/events");
    stream.addEventListener("snapshot", (event: MessageEvent<string>) => {
      setConnected(true);
      setState(JSON.parse(event.data) as GenerationSnapshot);
    });
    stream.addEventListener("model", (event: MessageEvent<string>) => {
      const model = JSON.parse(event.data) as GenerationSnapshot["model"];
      setState((current) => current && { ...current, model });
    });
    stream.addEventListener("job", (event: MessageEvent<string>) => {
      const job = JSON.parse(event.data) as GenerationJob;
      changeJobs((jobs) => [job, ...jobs.filter(({ id }) => id !== job.id)].slice(0, 24));
    });
    stream.onerror = () => setConnected(false);
    return () => stream.close();
  }, [enabled, changeJobs]);
  return { state, connected, changeJobs };
}
