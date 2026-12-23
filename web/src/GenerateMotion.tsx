import { Check, LoaderCircle, TriangleAlert } from "lucide-react";
import { Suspense, lazy, useState } from "react";
import {
  type Asset,
  type MeshJob,
  type Motion,
  type MotionTake,
  createMotion,
  deleteMotion,
  loadAsset,
  moreMotionTakes,
  motionTakeUrl,
  saveMotionTake,
  stopMesh,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { DirectionPreview, DirectionProvenance } from "@/DirectionBar";
import {
  type Brief,
  type Layer,
  type Library,
  approved,
  directionError,
  resolveDirection,
} from "@/direction";
import { startNote } from "@/loaded-model";
import { motionStatus, type useMeshJobs } from "@/mesh-jobs";
import { MotionProgress } from "@/MotionProgress";
import { PackField, usePackTarget } from "@/PackTarget";
import { Segments } from "@/Segments";

const MotionView = lazy(() => import("@/viewers/MotionView"));
const guide = "https://github.com/Soleone/asset-browser/blob/main/motion/README.md";

/** Describe a motion on the left; every motion made so far on the right, one of them open with its takes playing. */
export function GenerateMotion({
  library,
  onSaveBrief,
  meshes: { state, error: offline, refresh },
  visible,
  chosen,
  onChoose,
  onOpen,
  onChange,
}: {
  library: Library;
  onSaveBrief: (layer: Layer, draft: Brief) => Promise<void>;
  meshes: ReturnType<typeof useMeshJobs>;
  /** The takes only play while they can be seen. */
  visible: boolean;
  chosen?: string;
  onChoose: (id: string) => void;
  onOpen: (asset: Asset) => void;
  onChange: () => void;
}) {
  if (!state) return offline && <p role="alert">{offline}</p>;
  if (state.setup || !state.models.motion[0]?.installed) {
    return (
      <p className="max-w-prose text-sm">
        {state.setup ?? "Set up Kimodo to make motion for UE5 Manny."}{" "}
        <a href={guide} target="_blank" rel="noreferrer" className="underline underline-offset-4">
          Setup guide
        </a>
      </p>
    );
  }
  const open = state.motions.find(({ id }) => id === chosen) ?? state.motions[0];
  return (
    <div className="grid items-start gap-8 lg:grid-cols-[24rem_minmax(0,1fr)]">
      <MotionForm
        library={library}
        onSaveBrief={onSaveBrief}
        note={startNote(state, "kimodo")}
        onCreated={(id) => {
          onChoose(id);
          void refresh();
        }}
      />
      <section aria-label="Motions" className="flex min-w-0 flex-col gap-6">
        {offline && (
          <p role="alert" className="wrap-anywhere text-sm text-destructive">
            {offline}
          </p>
        )}
        {open ? (
          <>
            {visible && (
              <OpenMotion
                key={open.id}
                motion={open}
                motions={state.motions}
                loadSeconds={state.loaded.loadSeconds.kimodo}
                job={state.jobs.find((job) => job.motion === open.id && !job.endedAt)}
                refresh={refresh}
                onOpen={onOpen}
                onChange={onChange}
              />
            )}
            {state.motions.length > 1 && (
              <ul aria-label="All motions" className="flex flex-col divide-y border-y">
                {state.motions.map((motion) => (
                  <li key={motion.id}>
                    <button
                      type="button"
                      aria-current={motion.id === open.id}
                      onClick={() => onChoose(motion.id)}
                      className="flex w-full items-baseline justify-between gap-4 px-2 py-2.5 text-left text-sm hover:bg-muted aria-current:bg-muted"
                    >
                      <span className="min-w-0 truncate">{motion.prompt}</span>
                      <span className="shrink-0 text-muted-foreground">
                        {motionStatus(
                          motion,
                          state.jobs.find((job) => job.motion === motion.id && !job.endedAt),
                        )}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <p className="max-w-prose py-12 text-sm text-muted-foreground">
            Describe your first motion. You get a few takes on Manny to compare, and save the ones
            you like to a pack.
          </p>
        )}
      </section>
    </div>
  );
}

const choices = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ value: `${from + i}`, label: `${from + i}` }));

function MotionForm({
  library,
  onSaveBrief,
  note,
  onCreated,
}: {
  library: Library;
  onSaveBrief: (layer: Layer, draft: Brief) => Promise<void>;
  /** What it waits for before it starts. */
  note: string;
  onCreated: (id: string) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [excluded, setExcluded] = useState<Layer[]>([]);
  const [override, setOverride] = useState<string>();
  const [duration, setDuration] = useState("4");
  const [loop, setLoop] = useState(false);
  const [takes, setTakes] = useState("3");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const resolved = resolveDirection(library, "Motion", prompt, excluded);
  const hasDirection = resolved.layers.length > 0 || override !== undefined;
  const directionInvalid =
    hasDirection && prompt.trim()
      ? Boolean(
          directionError({
            medium: "Motion",
            raw: prompt,
            effective: override ?? resolved.effective,
          }),
        )
      : false;
  const create = async () => {
    setError("");
    setSubmitting(true);
    try {
      const direction = hasDirection ? approved({ ...resolved, override }) : undefined;
      const { motion } = await createMotion({
        prompt,
        duration: Number(duration),
        loop,
        takes: Number(takes),
        ...(direction && { direction }),
      });
      setPrompt("");
      setExcluded([]);
      setOverride(undefined);
      onCreated(motion.id);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <form
      className="rounded-xl border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!submitting) void create();
      }}
    >
      <fieldset disabled={submitting} className="flex min-w-0 flex-col gap-6">
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium">What should they do?</span>
          <Textarea
            required
            rows={4}
            maxLength={500}
            value={prompt}
            placeholder="A tired traveler walks slowly forward and looks to the left"
            onChange={(event) => setPrompt(event.target.value)}
          />
          <span className="text-muted-foreground">One motion, in one sentence.</span>
        </label>
        <DirectionPreview
          library={library}
          medium="Motion"
          snapshot={resolved}
          excluded={excluded}
          override={override}
          onToggleLayer={(layer, include) =>
            setExcluded((prev) =>
              include ? prev.filter((item) => item !== layer) : [...prev, layer],
            )
          }
          onOverride={setOverride}
          onSaveBrief={onSaveBrief}
        />
        <Segments label="Seconds" items={choices(2, 6)} value={duration} onChange={setDuration} />
        <label className="flex items-center justify-between gap-4 text-sm">
          <span className="flex flex-col gap-1.5">
            <span className="font-medium">Loop</span>
            <span className="text-muted-foreground">
              For a walk or an idle. Keeps the part that repeats best, so it comes out shorter.
            </span>
          </span>
          <Switch checked={loop} onCheckedChange={setLoop} />
        </label>
        <Segments label="Takes" items={choices(1, 4)} value={takes} onChange={setTakes} />
        <div className="flex flex-col gap-2">
          <Button type="submit" size="lg" disabled={!prompt.trim() || directionInvalid}>
            {submitting ? "Starting…" : "Create motion"}
          </Button>
          <p className="text-xs text-muted-foreground">{note}</p>
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="mt-3 wrap-anywhere text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

/** Every take of a motion playing side by side, each saved on its own. */
function OpenMotion({
  motion,
  motions,
  loadSeconds,
  job,
  refresh,
  onOpen,
  onChange,
}: {
  motion: Motion;
  /** Every motion, for how long they usually take. */
  motions: Motion[];
  /** How long the model took to load last time. */
  loadSeconds?: number;
  job?: MeshJob;
  refresh: () => Promise<void>;
  onOpen: (asset: Asset) => void;
  onChange: () => void;
}) {
  const choice = usePackTarget();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const act = (work: () => Promise<unknown>) => {
    setError("");
    return work()
      .catch((problem: Error) => setError(problem.message))
      .then(refresh);
  };
  const save = async (take: MotionTake) => {
    setSaving(take.id);
    await act(async () => {
      await saveMotionTake(motion.id, take.id, await choice.resolve());
      onChange();
    });
    setSaving(undefined);
  };
  const problem = error || choice.error || motion.error;
  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex max-w-prose min-w-0 flex-col gap-1">
          <h2 className="wrap-anywhere font-medium">{motion.prompt}</h2>
          <p className="text-sm text-muted-foreground">
            {motion.loop ? `Loop from ${motion.duration} seconds` : `${motion.duration} seconds`}
          </p>
          <DirectionProvenance direction={motion.direction} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {job ? (
            <>
              <p
                role="status"
                className={
                  job.phases
                    ? "sr-only"
                    : "flex items-center gap-2 text-sm text-muted-foreground tabular-nums"
                }
              >
                <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden />
                {job.progress}
              </p>
              <Button
                variant="outline"
                disabled={job.state === "stopping"}
                onClick={() => void act(() => stopMesh(job.id))}
              >
                Stop
              </Button>
            </>
          ) : deleting ? (
            <>
              <p className="text-sm">Delete every take? Saved ones stay in their pack.</p>
              <Button variant="ghost" onClick={() => setDeleting(false)}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={() => void act(() => deleteMotion(motion.id))}>
                Delete
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => void act(() => moreMotionTakes(motion.id))}>
                {motion.takes.length ? "More takes" : "Try again"}
              </Button>
              <Button variant="ghost" onClick={() => setDeleting(true)}>
                Delete
              </Button>
            </>
          )}
        </div>
      </header>
      {job?.phases && (
        <MotionProgress job={job} phases={job.phases} motions={motions} loadSeconds={loadSeconds} />
      )}
      {problem && (
        <p role="alert" className="wrap-anywhere text-sm text-destructive">
          {problem}
        </p>
      )}
      {motion.takes.length > 0 && (
        <>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-4">
            {motion.takes.map((take, index) => {
              const { saved } = take;
              return (
                <li key={take.id} className="flex flex-col gap-2 text-sm">
                  <div className="aspect-square overflow-hidden rounded-xl bg-muted">
                    <Suspense fallback={null}>
                      <MotionView url={motionTakeUrl(motion.id, take.id)} />
                    </Suspense>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-medium">Take {index + 1}</p>
                    {saved ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          void loadAsset(saved.pack, saved.path).then(onOpen, (failure: Error) =>
                            setError(failure.message),
                          )
                        }
                      >
                        <Check aria-hidden />
                        Open in Browse
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Save take ${index + 1}`}
                        disabled={saving !== undefined || !choice.packs}
                        onClick={() => void save(take)}
                      >
                        {saving === take.id ? "Saving…" : "Save"}
                      </Button>
                    )}
                  </div>
                  {take.warnings.map((warning) => (
                    <p key={warning} className="flex items-start gap-1.5 text-muted-foreground">
                      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                      {warning}
                    </p>
                  ))}
                </li>
              );
            })}
          </ul>
          <div className="max-w-80">
            <PackField choice={choice} />
          </div>
        </>
      )}
    </div>
  );
}
