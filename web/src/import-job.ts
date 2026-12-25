import { useEffect, useState } from "react";
import type { ImportSnapshot } from "@/api";

const none = { connected: false, job: null, canStage: false, describes: false, log: [] };

/** The import, live: its run, its log and what the settings let it do. */
export function useImport(enabled: boolean) {
  const [state, setState] = useState<ImportSnapshot & { connected: boolean }>(none);
  useEffect(() => {
    if (!enabled) return;
    const events = new EventSource("/api/import/events");
    events.addEventListener("snapshot", (event) =>
      setState({ ...JSON.parse(event.data), connected: true }),
    );
    events.addEventListener("job", (event) => {
      const job = JSON.parse(event.data);
      setState((now) => ({ ...now, job }));
    });
    events.addEventListener("log", (event) => {
      const line = JSON.parse(event.data);
      setState((now) => ({ ...now, log: [...now.log.slice(-499), line] }));
    });
    events.onerror = () => setState((now) => ({ ...now, connected: false }));
    return () => events.close();
  }, [enabled]);
  return state;
}
export type ImportFeed = ReturnType<typeof useImport>;

export const importing = ({ job }: ImportFeed) =>
  job?.state === "running" || job?.state === "stopping";
