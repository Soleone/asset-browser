import type { Draft, FetchJob, GenerationJob, JobStep, MeshJob, MeshSnapshot } from "@/api";
import { fetchSummary } from "@/FetchActivity";
import type { GeneratePlace } from "@/Generate";
import { usualTotal } from "@/job-time";
import { draftState, draftStatus, draftTitle, motionStatus } from "@/mesh-jobs";

/** One line of the Activity panel. */
export type ActivityEntry = {
  id: string;
  medium: "prop" | "character" | "creature" | "motion" | "sound" | "fetch";
  title: string;
  /** Its progress, or once ended what it needs from the user. */
  status: string;
  state: GenerationJob["state"];
  queuedAt?: number;
  startedAt?: number;
  endedAt?: number;
  /** The model it waits for. */
  model?: string;
  /** What a running job does. */
  steps?: JobStep[];
  /** Waits for the GPU, also between its steps. */
  waits?: boolean;
  /** How many seconds the waiting jobs before it take, and it itself. Unknown before each of their steps ran once. */
  ahead?: number;
  takes?: number;
  draft?: Draft;
  /** Where its result is: a place in Generate, an asset in a pack, or the details of fetches. */
  opens?: Partial<GeneratePlace> | { pack: string; path: string } | "fetches";
};

const RECENT = 10;

function meshEntry(
  job: MeshJob,
  { drafts, motions, jobs }: MeshSnapshot,
): ActivityEntry | undefined {
  const entry = {
    id: job.id,
    medium: job.kind,
    title: job.prompt,
    status: job.error ?? job.progress,
    state: job.state,
    queuedAt: job.queuedAt,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    steps: job.steps,
  };
  if (job.motion) {
    const motion = motions.find(({ id }) => id === job.motion);
    if (!motion) return;
    const status = job.state === "done" ? motionStatus(motion) : entry.status;
    return { ...entry, medium: "motion", status, opens: { tab: "motion", motion: motion.id } };
  }
  if (job.draft) {
    const draft = drafts.find(({ id }) => id === job.draft);
    if (!draft) return;
    const status =
      job.state === "done" ? draftStatus(draft, draftState(draft, jobs)) : entry.status;
    const opens = { tab: draft.kind, asset: draft.id };
    return { ...entry, medium: draft.kind, title: draftTitle(draft), status, draft, opens };
  }
  // Exports and previews show their result in the asset's details, so they only matter here while they run.
  if (job.action) return job.endedAt ? undefined : { ...entry, medium: "prop" };
  const saved = job.results.find((result) => "pack" in result);
  return { ...entry, opens: saved && { pack: saved.pack, path: saved.path } };
}

function soundEntry(job: GenerationJob): ActivityEntry {
  const [take] = job.results;
  // Only takes to pick from have an id. The CLI saves its takes right away.
  const picked = job.results.filter(({ id, path }) => id && path).length;
  const saved = take?.path && !take.id ? { pack: job.pack, path: take.path } : undefined;
  return {
    id: job.id,
    medium: "sound",
    title: job.prompt,
    status: job.error ?? (picked ? `${picked} in a pack` : job.progress),
    state: job.state,
    queuedAt: job.queuedAt,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    steps: job.steps,
    opens: saved ?? { tab: "sound" },
  };
}

function fetchEntry(job: FetchJob): ActivityEntry {
  const names = job.picked.slice(0, 2).join(", ");
  const more = job.picked.length > 2 ? ` and ${job.picked.length - 2} more` : "";
  return {
    id: job.id,
    medium: "fetch",
    title: job.download ? job.packs[0]! : names + more,
    status: job.state === "queued" ? "Queued" : fetchSummary(job),
    state: job.state,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    opens: "fetches",
  };
}

/** Everything the server works on by where it stands. Fetches wait in a line of their own, newest first, after the rest. */
export function activity(
  meshes: MeshSnapshot | null,
  sounds: GenerationJob[],
  fetches: FetchJob[],
) {
  const entries = [
    ...sounds.map(soundEntry),
    ...(meshes?.jobs ?? [])
      // Opening an asset's details inspects its master, which is over in a moment.
      .filter(({ action }) => action !== "inspect")
      .flatMap((job) => meshEntry(job, meshes!) ?? []),
    ...fetches.toReversed().map(fetchEntry),
  ];
  const active = entries.filter(({ endedAt }) => !endedAt);
  let ahead: number | undefined = 0;
  const order = new Map(
    meshes?.loaded.order.map(({ id, model, steps, later }, at) => {
      const turn = usualTotal(steps);
      const place = { at, model, ahead, waits: true, takes: usualTotal([...steps, ...later]) };
      ahead = ahead === undefined || !turn ? undefined : ahead + turn;
      return [id, place];
    }),
  );
  const at = ({ id }: ActivityEntry) => order.get(id)?.at ?? Infinity;
  const queued = active
    .filter(({ state, startedAt }) => state === "queued" || (state === "stopping" && !startedAt))
    .map((entry) => ({ takes: usualTotal(entry.steps), ...entry, ...order.get(entry.id) }))
    .sort((a, b) => at(a) - at(b) || (a.queuedAt ?? Infinity) - (b.queuedAt ?? Infinity) || 0);
  // An asset or motion counts once: by the job that works on it, otherwise by its last one.
  const seen = new Set(active.map(subject));
  const finished = entries
    .filter(({ endedAt }) => endedAt)
    .sort((a, b) => b.endedAt! - a.endedAt!)
    .filter((entry) => !seen.has(subject(entry)) && seen.add(subject(entry)))
    .slice(0, RECENT);
  const waiting = new Set(queued.map(({ id }) => id));
  const running = active
    .filter(({ id }) => !waiting.has(id))
    .map((entry) => ({ ...entry, ...order.get(entry.id) }));
  return { running, queued, finished };
}

const subject = ({ id, opens }: ActivityEntry) =>
  typeof opens === "object" && "tab" in opens ? (opens.asset ?? opens.motion ?? id) : id;

/** Waiting jobs in runs that share a model, in the order they run. */
export function byModel(queued: ActivityEntry[]) {
  const runs: { model?: string; entries: ActivityEntry[] }[] = [];
  for (const entry of queued) {
    const last = runs.at(-1);
    if (last && last.model === entry.model) last.entries.push(entry);
    else runs.push({ model: entry.model, entries: [entry] });
  }
  return runs;
}
