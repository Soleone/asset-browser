import { useCallback, useSyncExternalStore } from "react";
import {
  SHOWCASE,
  type FetchJob,
  type GenerationJob,
  type GenerationSnapshot,
  type ImportJob,
  type ImportSnapshot,
} from "@/api";

export type ImportFeed = ImportSnapshot & { connected: boolean };
type ImportSummary = {
  connected: boolean;
  describes: boolean;
  imported: number;
  folderFiles: number;
  endedAt: number | undefined;
};

const EMPTY_FETCH: FetchJob[] = [];
const EMPTY_IMPORT: ImportFeed = {
  connected: false,
  job: null,
  canStage: false,
  describes: false,
  log: [],
};
const EMPTY_IMPORT_SUMMARY: ImportSummary = {
  connected: false,
  describes: false,
  imported: 0,
  folderFiles: 0,
  endedAt: undefined,
};
const EMPTY_SOUND = { state: null as GenerationSnapshot | null, connected: true };

let fetchJobs: FetchJob[] = EMPTY_FETCH;
let importFeed: ImportFeed = EMPTY_IMPORT;
let importSummary: ImportSummary = EMPTY_IMPORT_SUMMARY;
let soundFeed = EMPTY_SOUND;

const fetchListeners = new Set<() => void>();
const importListeners = new Set<() => void>();
const importJobListeners = new Set<() => void>();
const importSummaryListeners = new Set<() => void>();
const soundListeners = new Set<() => void>();

let stream: EventSource | null = null;
let subscribers = 0;

function notify(listeners: Set<() => void>) {
  for (const listener of listeners) listener();
}

function summarizeImport(feed: ImportFeed): ImportSummary {
  const { job } = feed;
  const imported = job?.live?.imported ?? 0;
  const folderFiles = job?.live ? job.live.folders.files - job.live.folders.waiting : 0;
  const endedAt = job?.endedAt;
  if (
    importSummary.connected === feed.connected &&
    importSummary.describes === feed.describes &&
    importSummary.imported === imported &&
    importSummary.folderFiles === folderFiles &&
    importSummary.endedAt === endedAt
  ) {
    return importSummary;
  }
  return {
    connected: feed.connected,
    describes: feed.describes,
    imported,
    folderFiles,
    endedAt,
  };
}

function updateImport(next: ImportFeed, jobChanged = false) {
  importFeed = next;
  notify(importListeners);
  if (jobChanged) notify(importJobListeners);
  const nextSummary = summarizeImport(next);
  if (nextSummary !== importSummary) {
    importSummary = nextSummary;
    notify(importSummaryListeners);
  }
}

function connect() {
  if (SHOWCASE || stream) return;
  const events = new EventSource("/api/events");
  stream = events;
  events.addEventListener("fetch:snapshot", (event: MessageEvent<string>) => {
    const snapshot: { jobs: FetchJob[] } = JSON.parse(event.data);
    fetchJobs = snapshot.jobs;
    notify(fetchListeners);
  });
  events.addEventListener("fetch:job", (event: MessageEvent<string>) => {
    const next: FetchJob = JSON.parse(event.data);
    fetchJobs = fetchJobs.some(({ id }) => id === next.id)
      ? fetchJobs.map((job) => (job.id === next.id ? next : job))
      : [next, ...fetchJobs].slice(0, 32);
    notify(fetchListeners);
  });
  events.addEventListener("import:snapshot", (event: MessageEvent<string>) => {
    updateImport({ ...JSON.parse(event.data), connected: true }, true);
  });
  events.addEventListener("import:job", (event: MessageEvent<string>) => {
    const job = JSON.parse(event.data);
    updateImport({ ...importFeed, job }, true);
  });
  events.addEventListener("import:log", (event: MessageEvent<string>) => {
    const line = JSON.parse(event.data);
    updateImport({ ...importFeed, log: [...importFeed.log.slice(-499), line] });
  });
  events.addEventListener("sound:snapshot", (event: MessageEvent<string>) => {
    soundFeed = { state: JSON.parse(event.data) as GenerationSnapshot, connected: true };
    notify(soundListeners);
  });
  events.addEventListener("sound:job", (event: MessageEvent<string>) => {
    const job = JSON.parse(event.data) as GenerationJob;
    if (!soundFeed.state) return;
    soundFeed = {
      ...soundFeed,
      state: {
        ...soundFeed.state,
        jobs: [job, ...soundFeed.state.jobs.filter(({ id }) => id !== job.id)].slice(0, 24),
      },
    };
    notify(soundListeners);
  });
  events.onerror = () => {
    if (importFeed.connected) updateImport({ ...importFeed, connected: false });
    if (soundFeed.connected) {
      soundFeed = { ...soundFeed, connected: false };
      notify(soundListeners);
    }
  };
}

function subscribeChannel(listeners: Set<() => void>, enabled: boolean) {
  return (listener: () => void) => {
    if (!enabled || SHOWCASE) return () => {};
    listeners.add(listener);
    subscribers++;
    connect();
    return () => {
      listeners.delete(listener);
      if (--subscribers === 0 && stream) {
        stream.close();
        stream = null;
      }
    };
  };
}

export function useFetchJobs() {
  return useSyncExternalStore(
    useCallback((listener) => subscribeChannel(fetchListeners, true)(listener), []),
    () => fetchJobs,
  );
}

export function useImportFeed(enabled = true) {
  return useSyncExternalStore(
    useCallback((listener) => subscribeChannel(importListeners, enabled)(listener), [enabled]),
    () => (enabled ? importFeed : EMPTY_IMPORT),
  );
}

export function useImportJob(enabled = true): ImportJob | null {
  return useSyncExternalStore(
    useCallback((listener) => subscribeChannel(importJobListeners, enabled)(listener), [enabled]),
    () => (enabled ? importFeed.job : null),
  );
}

export function useImportSummary(enabled = true) {
  return useSyncExternalStore(
    useCallback(
      (listener) => subscribeChannel(importSummaryListeners, enabled)(listener),
      [enabled],
    ),
    () => (enabled ? importSummary : EMPTY_IMPORT_SUMMARY),
  );
}

export function useSoundJobs(enabled: boolean) {
  const { state, connected } = useSyncExternalStore(
    useCallback((listener) => subscribeChannel(soundListeners, enabled)(listener), [enabled]),
    () => (enabled ? soundFeed : EMPTY_SOUND),
  );
  const changeJobs = useCallback((change: (jobs: GenerationJob[]) => GenerationJob[]) => {
    if (!soundFeed.state) return;
    soundFeed = { ...soundFeed, state: { ...soundFeed.state, jobs: change(soundFeed.state.jobs) } };
    notify(soundListeners);
  }, []);
  return { state, connected, changeJobs };
}
