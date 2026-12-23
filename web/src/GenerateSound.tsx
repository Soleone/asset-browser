import { Check } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  type GenerationInput,
  type GenerationJob,
  type GenerationSnapshot,
  type GenerationTake,
  deleteCustomSound,
  discardGeneration,
  pickGenerationTake,
  setGenerationModel,
  startGeneration,
  stopGeneration,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { DirectionPreview } from "@/DirectionBar";
import { type Layer, type Library, approved, directionError, resolveDirection } from "@/direction";
import { ModelControl } from "@/ModelControl";
import { PackField, usePackTarget } from "@/PackTarget";
import { SoundView } from "@/viewers/SoundView";

const guide =
  "https://github.com/Soleone/asset-browser/blob/main/audio/README.md#sound-generation-spike";

/** Text to sound takes; the ones picked are saved to a custom pack. */
export function GenerateSound({
  initial,
  library,
  onUpdateLibrary,
  waiting,
  onBrowse,
  onChange,
}: {
  initial: Partial<GenerationInput>;
  library: Library;
  onUpdateLibrary: (next: Library) => void;
  /** Meshes or motions are using the GPU. */
  waiting: boolean;
  onBrowse: (pack: string, kind: string) => void;
  onChange: () => void;
}) {
  const choice = usePackTarget(initial.pack);
  const [prompt, setPrompt] = useState(initial.prompt ?? "");
  const [excluded, setExcluded] = useState<Layer[]>([]);
  const [override, setOverride] = useState<string>();
  const [duration, setDuration] = useState(String(initial.duration ?? 3));
  const [takes, setTakes] = useState("1");
  const [seed, setSeed] = useState("");
  const [stereo, setStereo] = useState(initial.stereo ?? false);
  const [state, setState] = useState<GenerationSnapshot | null>(null);
  const [selected, setSelected] = useState<string>();
  const batch = useRef<Promise<string | undefined>>(undefined);
  const [error, setError] = useState("");
  const [connected, setConnected] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [modelAction, setModelAction] = useState<"loading" | "unloading">();
  const changeModel = async (load: boolean, signal?: AbortSignal) => {
    setModelAction(load ? "loading" : "unloading");
    setError("");
    try {
      await setGenerationModel(load, signal);
    } catch (problem) {
      if (!signal?.aborted) setError((problem as Error).message);
    } finally {
      if (!signal?.aborted) setModelAction(undefined);
    }
  };
  const warmOnOpen = useEffectEvent((signal: AbortSignal) => {
    if (!waiting) void changeModel(true, signal);
  });
  useEffect(() => {
    const controller = new AbortController();
    const stream = new EventSource("/api/generate/events");
    let firstSnapshot = true;
    stream.addEventListener("snapshot", (event: MessageEvent<string>) => {
      const snapshot = JSON.parse(event.data) as GenerationSnapshot;
      setConnected(true);
      setState(snapshot);
      if (firstSnapshot && !snapshot.setup && snapshot.model === "off") {
        warmOnOpen(controller.signal);
      }
      firstSnapshot = false;
    });
    stream.addEventListener("model", (event: MessageEvent<string>) => {
      const model = JSON.parse(event.data) as GenerationSnapshot["model"];
      setState((current) => current && { ...current, model });
    });
    stream.addEventListener("job", (event: MessageEvent<string>) => {
      const job = JSON.parse(event.data) as GenerationJob;
      setState(
        (current) =>
          current && {
            ...current,
            jobs: [job, ...current.jobs.filter(({ id }) => id !== job.id)].slice(0, 24),
          },
      );
    });
    stream.onerror = () => setConnected(false);
    const discardBatch = () => {
      void batch.current?.then((id) => (id ? discardGeneration(id) : undefined)).catch(() => {});
    };
    window.addEventListener("pagehide", discardBatch);
    return () => {
      controller.abort();
      stream.close();
      window.removeEventListener("pagehide", discardBatch);
      discardBatch();
    };
  }, []);
  const job = state?.jobs.find(({ id }) => id === selected);
  const running = Boolean(job && !job.endedAt);
  const closest = job?.results.reduce<GenerationTake | undefined>(
    (best, take) => (take.match !== undefined && take.match > (best?.match ?? -1) ? take : best),
    undefined,
  );
  const locked =
    waiting ||
    submitting ||
    running ||
    !choice.packs ||
    !state ||
    Boolean(state.setup) ||
    !connected;

  const resolved = resolveDirection(library, "Sound", prompt, excluded);
  const hasDirection = resolved.layers.length > 0 || override !== undefined;
  const directionInvalid =
    hasDirection && prompt.trim()
      ? Boolean(
          directionError({
            medium: "Sound",
            raw: prompt,
            effective: override ?? resolved.effective,
          }),
        )
      : false;

  const submit = async () => {
    if (locked || directionInvalid) return;
    setError("");
    setSubmitting(true);
    let direction;
    try {
      direction = hasDirection ? approved({ ...resolved, override }) : undefined;
    } catch (problem) {
      setError((problem as Error).message);
      setSubmitting(false);
      return;
    }
    const starting = choice.resolve().then((pack) =>
      startGeneration(
        {
          pack,
          prompt,
          duration: Number(duration),
          takes: Number(takes),
          ...(seed && { seed: Number(seed) }),
          stereo,
          ...(direction && { direction }),
        },
        selected,
      ),
    );
    batch.current = starting.then(
      ({ job }) => job.id,
      () => selected,
    );
    try {
      const { job } = await starting;
      setSelected(job.id);
      setExcluded([]);
      setOverride(undefined);
      setState(
        (current) =>
          current &&
          (current.jobs.some(({ id }) => id === job.id)
            ? current
            : { ...current, jobs: [job, ...current.jobs] }),
      );
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setSubmitting(false);
    }
  };
  const problem = error || choice.error || job?.error;

  if (state?.setup) {
    return (
      <p className="text-sm">
        Set up Stable Audio 3 Medium to generate sounds.{" "}
        <a href={guide} target="_blank" rel="noreferrer" className="underline underline-offset-4">
          Setup guide
        </a>
      </p>
    );
  }
  return (
    <div className="grid items-start gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4">
          <label className="flex flex-col gap-1.5 text-sm">
            Description
            <Textarea
              required
              maxLength={2000}
              value={prompt}
              placeholder="A heavy iron key turns, then a steel bolt snaps back."
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
            />
          </label>
          <DirectionPreview
            library={library}
            medium="Sound"
            snapshot={resolved}
            excluded={excluded}
            override={override}
            onToggleLayer={(layer, include) =>
              setExcluded((prev) =>
                include ? prev.filter((item) => item !== layer) : [...prev, layer],
              )
            }
            onOverride={setOverride}
            onUpdateLibrary={onUpdateLibrary}
          />
          <div className="grid grid-cols-3 gap-3">
            <label className="flex flex-col gap-1.5 text-sm">
              Seconds
              <Input
                type="number"
                required
                min={0.5}
                max={30}
                step="any"
                value={duration}
                onChange={(event) => setDuration(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Takes
              <Input
                type="number"
                required
                min={1}
                max={4}
                value={takes}
                onChange={(event) => setTakes(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Seed
              <Input
                type="number"
                min={0}
                max={4294967295}
                placeholder="Random"
                value={seed}
                onChange={(event) => setSeed(event.target.value)}
              />
            </label>
          </div>
          <label className="flex items-center justify-between gap-3 text-sm">
            <span className="flex flex-col gap-0.5">
              Stereo
              <span className="text-muted-foreground">
                For music and ambience. Sounds that come from a place in the world need mono.
              </span>
            </span>
            <Switch checked={stereo} onCheckedChange={setStereo} />
          </label>
          <PackField choice={choice} />
        </fieldset>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          {running && job ? (
            <Button
              variant="outline"
              disabled={job.state === "stopping"}
              onClick={() =>
                void stopGeneration(job.id).catch((problem: Error) => setError(problem.message))
              }
            >
              Stop
            </Button>
          ) : (
            <Button type="submit" disabled={locked || !prompt.trim()}>
              Generate sound
            </Button>
          )}
          <p role="status" className="text-sm text-muted-foreground">
            {waiting
              ? "Available once the other jobs are done."
              : submitting
                ? "Starting…"
                : connected
                  ? running && job?.progress
                  : "Reconnecting…"}
          </p>
        </div>
        {problem && (
          <p role="alert" className="mt-3 wrap-anywhere text-sm text-destructive">
            {problem}
          </p>
        )}
      </form>
      <section aria-label="Generated takes" className="flex min-w-0 flex-col gap-3">
        <ModelControl
          name="Stable Audio 3"
          state={modelAction ?? state?.model ?? "off"}
          disabled={
            !state ||
            waiting ||
            !connected ||
            submitting ||
            state.jobs.some(({ endedAt }) => !endedAt)
          }
          onChange={(load) => void changeModel(load)}
        />
        {job?.results.length ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
              <p>Takes you don't pick are discarded when you generate again or leave.</p>
              {job.results.some((take) => take.path) && (
                <Button variant="outline" size="sm" onClick={() => onBrowse(job.pack, "sound")}>
                  Show in Browse
                </Button>
              )}
            </div>
            <ul className="flex flex-col divide-y border-y">
              {job.results.map(
                (take, index) =>
                  take.id && (
                    <li key={take.id} className="flex min-w-0 flex-col gap-1.5 py-3">
                      <p className="flex flex-wrap justify-between gap-x-3 text-sm">
                        <span className="wrap-anywhere font-medium">
                          {take.path ?? `Take ${index + 1}`}
                        </span>
                        {take === closest && <span>Closest to your description</span>}
                        <span className="text-muted-foreground tabular-nums">Seed {take.seed}</span>
                      </p>
                      <SoundView
                        src={take.preview}
                        compact
                        action={
                          <PickTake
                            take={take}
                            id={take.id}
                            job={job.id}
                            number={index + 1}
                            onPick={(saved) => {
                              setState(
                                (current) =>
                                  current && {
                                    ...current,
                                    jobs: current.jobs.map((entry) =>
                                      entry.id === job.id
                                        ? {
                                            ...entry,
                                            results: entry.results.map((result) =>
                                              result.id === saved.id ? saved : result,
                                            ),
                                          }
                                        : entry,
                                    ),
                                  },
                              );
                              onChange();
                            }}
                          />
                        }
                      />
                    </li>
                  ),
              )}
            </ul>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            Takes appear here to play and compare. Pick the ones to save to your pack.
          </p>
        )}
      </section>
    </div>
  );
}

function PickTake({
  take,
  id,
  job,
  number,
  onPick,
}: {
  take: GenerationTake;
  id: string;
  job: string;
  number: number;
  onPick: (take: GenerationTake) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const pick = async () => {
    setPending(true);
    setError("");
    try {
      const saved = await pickGenerationTake(job, id);
      onPick(saved.take);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setPending(false);
    }
  };
  return take.path ? (
    <span role="status" className="flex items-center gap-1 text-sm text-muted-foreground">
      <Check className="size-4" aria-hidden /> Saved
    </span>
  ) : (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={pending}
        aria-label={`Pick take ${number}`}
        onClick={() => void pick()}
      >
        {pending ? "Saving…" : "Pick"}
      </Button>
      {error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
    </>
  );
}

export function CustomSoundDelete({
  asset,
  onDeleted,
}: {
  asset: { pack: string; path: string };
  onDeleted: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const remove = async () => {
    setPending(true);
    try {
      await deleteCustomSound(asset);
      onDeleted();
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setPending(false);
    }
  };
  if (!confirm)
    return (
      <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}>
        Delete sound
      </Button>
    );
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-sm">
      <p className="wrap-anywhere">Permanently delete {asset.path} from disk?</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" size="sm" disabled={pending} onClick={() => void remove()}>
          Delete from disk
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() => {
            setConfirm(false);
            setError("");
          }}
        >
          Cancel
        </Button>
      </div>
      {error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
