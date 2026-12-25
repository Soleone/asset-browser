import { Box, LoaderCircle, PawPrint, PersonStanding } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  type Draft,
  type MeshKind,
  type MeshSnapshot,
  SHOWCASE,
  retryDraft,
  stopMesh,
  takeUrl,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  activeMesh,
  draftFailed,
  draftMatches,
  draftState,
  draftStatus,
  draftTitle,
  pickedTake,
} from "@/mesh-jobs";

const PAGE = 24;
const filters = [
  { value: "all", label: "All" },
  { value: "waiting", label: "Waiting for you" },
  { value: "working", label: "Working" },
  { value: "saved", label: "In a pack" },
  { value: "failed", label: "Failed" },
] as const;

export function AssetPicture({ draft }: { draft: Draft }) {
  const take = pickedTake(draft, "cutout") ?? pickedTake(draft, "image");
  const Icon = { prop: Box, character: PersonStanding, creature: PawPrint }[draft.kind];
  return take ? (
    <img
      src={takeUrl(draft.id, take.id, "picture")}
      alt=""
      loading="lazy"
      decoding="async"
      className="size-full object-contain"
    />
  ) : (
    <Icon
      className="size-1/2 max-h-10 max-w-10 text-muted-foreground/50"
      strokeWidth={1.25}
      aria-hidden
    />
  );
}

/** Every asset made here, newest first, with the ones that need the user one click away. */
export function AssetGrid({
  kind,
  state,
  onOpen,
  onError,
  refresh,
  children,
}: {
  kind: MeshKind;
  /** Sits beside the filters. */
  children: ReactNode;
  state: MeshSnapshot;
  onOpen: (id: string) => void;
  onError: (message: string) => void;
  refresh: () => Promise<void>;
}) {
  const [filter, setFilter] = useState<(typeof filters)[number]["value"]>("all");
  const [words, setWords] = useState("");
  const [retrying, setRetrying] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const activeByDraft = new Map<string, (typeof state.jobs)[number]>();
  for (const job of state.jobs) {
    if (job.draft && !job.endedAt && !activeByDraft.has(job.draft))
      activeByDraft.set(job.draft, job);
  }
  const assets = state.drafts
    .filter((draft) => draft.kind === kind && draftMatches(draft, words.trim()))
    .map((draft) => ({ draft, at: draftState(draft, state.jobs) }));
  const counts: Record<(typeof filters)[number]["value"], number> = {
    all: assets.length,
    waiting: 0,
    working: 0,
    saved: 0,
    failed: 0,
  };
  const matching: typeof assets = [];
  for (const entry of assets) {
    counts[entry.at]++;
    const failed = draftFailed(entry.draft, entry.at);
    if (failed) counts.failed++;
    if (filter === "all" || (filter === "failed" ? failed : entry.at === filter))
      matching.push(entry);
  }
  const retryAll = async () => {
    onError("");
    setRetrying(true);
    try {
      for (const { draft } of matching) await retryDraft(draft.id);
    } catch (problem) {
      onError((problem as Error).message);
    } finally {
      await refresh();
      setRetrying(false);
    }
  };
  const others = state.jobs.filter((job) => activeMesh(job) && !job.draft);
  return (
    <div className="flex flex-col gap-4">
      {others.length > 0 && (
        <ul className="flex flex-col gap-2">
          {others.map((job) => (
            <li
              key={job.id}
              className="flex items-center gap-3 rounded-lg bg-muted px-3 py-2 text-sm"
            >
              <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden />
              <p className="min-w-0 flex-1 truncate">{job.prompt}</p>
              <p role="status" className="shrink-0 text-muted-foreground">
                {job.progress}
              </p>
              <Button
                variant="ghost"
                size="sm"
                disabled={job.state === "stopping"}
                onClick={() =>
                  void stopMesh(job.id).catch((problem: Error) => onError(problem.message))
                }
              >
                Stop
              </Button>
            </li>
          ))}
        </ul>
      )}
      {/* The demo has a handful, which need no filters. */}
      {!SHOWCASE && (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <Tabs
            value={filter}
            onValueChange={(next) => {
              setFilter(next as typeof filter);
              setShown(PAGE);
            }}
          >
            <TabsList aria-label="Which assets to show">
              {filters.map(({ value, label }) => (
                <TabsTrigger key={value} value={value}>
                  {label}
                  <span className="text-muted-foreground tabular-nums">{counts[value]}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <div className="flex flex-wrap items-center gap-2">
            {filter === "failed" && matching.length > 0 && (
              <Button size="sm" disabled={retrying} onClick={() => void retryAll()}>
                {matching.length === 1 ? "Try it again" : `Try all ${matching.length} again`}
              </Button>
            )}
            <Input
              type="search"
              aria-label="Find an asset"
              placeholder="Find"
              className="w-40"
              value={words}
              onChange={(event) => {
                setWords(event.target.value);
                setShown(PAGE);
              }}
            />
            {children}
          </div>
        </div>
      )}
      {matching.length === 0 ? (
        <p className="max-w-prose py-12 text-sm text-muted-foreground">
          {assets.length || words
            ? "Nothing here right now."
            : `Describe your first ${kind}. You get pictures to pick from, then a mesh to look at, and you save it to a pack once you like it.`}
        </p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-4 gap-y-5">
          {matching.slice(0, shown).map(({ draft, at }) => {
            const job = activeByDraft.get(draft.id);
            return (
              <li key={draft.id}>
                <button
                  type="button"
                  onClick={() => onOpen(draft.id)}
                  className="group flex w-full flex-col gap-2 rounded-xl text-left outline-none"
                >
                  <span className="grid aspect-square w-full place-items-center overflow-hidden rounded-xl bg-muted ring-1 ring-transparent transition-shadow group-hover:ring-ring group-focus-visible:ring-3 group-focus-visible:ring-ring">
                    <AssetPicture draft={draft} />
                  </span>
                  <span className="flex flex-col gap-0.5 px-0.5 text-sm">
                    <span className="line-clamp-2 font-medium">{draftTitle(draft)}</span>
                    <span
                      className={`flex items-center gap-1.5 text-xs ${draft.error && at !== "working" ? "text-destructive" : at === "waiting" ? "text-foreground" : "text-muted-foreground"}`}
                    >
                      {at === "working" ? (
                        <LoaderCircle className="size-3 motion-safe:animate-spin" aria-hidden />
                      ) : (
                        at === "waiting" && (
                          <span
                            aria-hidden
                            className={`size-1.5 rounded-full ${draft.error ? "bg-destructive" : "bg-warning"}`}
                          />
                        )
                      )}
                      {draftStatus(draft, at, job)}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {matching.length > shown && (
        <Button variant="outline" onClick={() => setShown((count) => count + PAGE)}>
          Show {Math.min(PAGE, matching.length - shown)} more
        </Button>
      )}
    </div>
  );
}
