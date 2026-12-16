import { Box, LoaderCircle, PersonStanding } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  type Draft,
  type MeshJob,
  type MeshKind,
  type MeshSnapshot,
  stopMesh,
  takeUrl,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type DraftState,
  activeMesh,
  draftState,
  draftTitle,
  nextStep,
  pickedTake,
} from "@/mesh-jobs";

const PAGE = 24;
const filters = [
  { value: "all", label: "All" },
  { value: "waiting", label: "Waiting for you" },
  { value: "working", label: "Working" },
  { value: "saved", label: "In a pack" },
] as const;

/** What an asset wants from the user, in a few words. */
function status(draft: Draft, state: DraftState, job?: MeshJob) {
  if (state === "working") return job?.progress ?? "Queued";
  if (draft.error) return "Failed";
  if (pickedTake(draft, "finish")?.review?.ok === false)
    return state === "saved" ? "In the pack, failed the check" : "Failed the check";
  if (state === "saved") return "In the pack";
  const next = nextStep(draft);
  return (
    {
      image: "Not drawn yet",
      cutout: "Pick a picture",
      mesh: "Build the mesh",
      finish: "Check the mesh",
    }[next as "image"] ?? "Ready to save"
  );
}

function AssetPicture({ draft }: { draft: Draft }) {
  const take = pickedTake(draft, "cutout") ?? pickedTake(draft, "image");
  const Icon = draft.kind === "prop" ? Box : PersonStanding;
  return take ? (
    <img
      src={takeUrl(draft.id, take.id, "picture")}
      alt=""
      loading="lazy"
      className="size-full object-contain"
    />
  ) : (
    <Icon className="size-10 text-muted-foreground/50" strokeWidth={1.25} aria-hidden />
  );
}

/** Every asset made here, newest first, with the ones that need the user one click away. */
export function AssetGrid({
  kind,
  state,
  onOpen,
  onError,
  children,
}: {
  kind: MeshKind;
  /** Sits beside the filters. */
  children: ReactNode;
  state: MeshSnapshot;
  onOpen: (id: string) => void;
  onError: (message: string) => void;
}) {
  const [filter, setFilter] = useState<(typeof filters)[number]["value"]>("all");
  const [shown, setShown] = useState(PAGE);
  const assets = state.drafts
    .filter((draft) => draft.kind === kind)
    .map((draft) => ({ draft, at: draftState(draft, state.jobs) }));
  const matching = assets.filter(({ at }) => filter === "all" || at === filter);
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
                <span className="text-muted-foreground tabular-nums">
                  {value === "all" ? assets.length : assets.filter(({ at }) => at === value).length}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {children}
      </div>
      {matching.length === 0 ? (
        <p className="max-w-prose py-12 text-sm text-muted-foreground">
          {assets.length
            ? "Nothing here right now."
            : `Describe your first ${kind}. You get pictures to pick from, then a mesh to look at, and you save it to a pack once you like it.`}
        </p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-4 gap-y-5">
          {matching.slice(0, shown).map(({ draft, at }) => {
            const job = state.jobs.find((entry) => entry.draft === draft.id && !entry.endedAt);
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
                      {status(draft, at, job)}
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
