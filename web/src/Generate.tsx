import { Check, LoaderCircle, Power, Square } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  type CustomPack,
  type GenerationInput,
  type GenerationJob,
  type GenerationSnapshot,
  type GenerationTake,
  createCustomPack,
  deleteCustomSound,
  discardGeneration,
  loadCustomPacks,
  pickGenerationTake,
  setGenerationModel,
  startGeneration,
  stopGeneration,
} from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AnchoredDialogContent } from "@/components/variants/dialog";
import { FilterSelect } from "@/FilterSelect";
import { IconButton } from "@/Tip";
import { SoundView } from "@/viewers/SoundView";

const NEW_PACK = "new";
const guide =
  "https://github.com/Soleone/asset-browser/blob/main/audio/README.md#sound-generation-spike";

export function GenerateDialog({
  initial,
  onClose,
  onBrowse,
  onChange,
}: {
  initial: Partial<GenerationInput>;
  onClose: () => void;
  onBrowse: (pack: string) => void;
  onChange: () => void;
}) {
  const [packs, setPacks] = useState<CustomPack[] | null>(null);
  const [pack, setPack] = useState(initial.pack ?? localStorage.getItem("generatedPack") ?? "");
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState(initial.prompt ?? "");
  const [duration, setDuration] = useState(String(initial.duration ?? 3));
  const [takes, setTakes] = useState("1");
  const [seed, setSeed] = useState("");
  const [state, setState] = useState<GenerationSnapshot | null>(null);
  const [selected, setSelected] = useState<string>();
  const batch = useRef<Promise<string | undefined>>(undefined);
  const [editing, setEditing] = useState(true);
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
  const warmOnOpen = useEffectEvent((signal: AbortSignal) => changeModel(true, signal));
  useEffect(() => {
    const controller = new AbortController();
    void loadCustomPacks(controller.signal).then(
      (set) => setPacks(set.packs),
      (problem: Error) => {
        if (!controller.signal.aborted) setError(problem.message);
      },
    );
    const stream = new EventSource("/api/generate/events");
    let firstSnapshot = true;
    stream.addEventListener("snapshot", (event: MessageEvent<string>) => {
      const snapshot = JSON.parse(event.data) as GenerationSnapshot;
      setConnected(true);
      setState(snapshot);
      if (firstSnapshot && !snapshot.setup && snapshot.model === "off") {
        void warmOnOpen(controller.signal);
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
  const model = modelAction ?? state?.model;
  const modelReady = model === "ready";
  const modelChanging = model === "loading" || model === "unloading";
  const target =
    pack === NEW_PACK || packs?.some((entry) => entry.pack === pack)
      ? pack
      : (packs?.[0]?.pack ?? NEW_PACK);
  const locked = submitting || running || !packs || !state || !!state.setup || !connected;
  const reviewing = Boolean(job?.endedAt && job.results.length && !editing);

  const submit = async () => {
    if (locked) return;
    setError("");
    setSubmitting(true);
    const starting = (async () => {
      let id = target;
      if (target === NEW_PACK) {
        const { pack: created } = await createCustomPack(name.trim());
        id = created.pack;
        setPacks((previous) => [...(previous ?? []), created]);
        setName("");
      }
      setPack(id);
      localStorage.setItem("generatedPack", id);
      return startGeneration(
        {
          pack: id,
          prompt,
          duration: Number(duration),
          takes: Number(takes),
          ...(seed && { seed: Number(seed) }),
        },
        selected,
      );
    })();
    batch.current = starting.then(
      ({ job }) => job.id,
      () => selected,
    );
    try {
      const { job } = await starting;
      setSelected(job.id);
      setEditing(false);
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

  return (
    <Dialog open onOpenChange={(open) => open || onClose()}>
      <AnchoredDialogContent className="sm:max-w-lg">
        <DialogHeader>
          <div className="flex min-h-7 items-center gap-2">
            <DialogTitle>Generate sound</DialogTitle>
            {state &&
              !state.setup &&
              (modelChanging ? (
                <span
                  className="grid size-7 place-items-center text-muted-foreground"
                  role="status"
                >
                  <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden />
                  <span className="sr-only">
                    {model === "loading" ? "Loading sound model" : "Unloading sound model"}
                  </span>
                </span>
              ) : (
                <IconButton
                  size="icon-sm"
                  label={modelReady ? "Unload sound model" : "Load sound model"}
                  disabled={!connected || submitting || state.jobs.some(({ endedAt }) => !endedAt)}
                  onClick={() => void changeModel(!modelReady)}
                >
                  {modelReady ? <Square /> : <Power />}
                </IconButton>
              ))}
          </div>
          <DialogDescription>
            Pick the takes you want to save. Unpicked takes are discarded when you close or generate
            again.
          </DialogDescription>
        </DialogHeader>
        {state?.setup && (
          <p className="text-sm">
            Set up Stable Audio 3 Medium to generate sounds.{" "}
            <a
              href={guide}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4"
            >
              Setup guide
            </a>
          </p>
        )}
        {!connected && (
          <p role="status" className="text-sm text-muted-foreground">
            Reconnecting to the generation service…
          </p>
        )}
        {!state?.setup && !reviewing && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <fieldset disabled={locked} className="flex min-w-0 flex-col gap-3">
              {packs && packs.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span>Custom pack</span>
                  <FilterSelect
                    label="Custom pack"
                    value={target}
                    onChange={setPack}
                    items={[
                      ...packs.map(({ pack, title }) => ({ value: pack, label: title })),
                      { value: NEW_PACK, label: "New pack…" },
                    ]}
                  />
                </div>
              )}
              {packs && target === NEW_PACK && (
                <label className="flex flex-col gap-1.5 text-sm">
                  New pack name
                  <Input
                    required
                    maxLength={64}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
              )}
              <label className="flex flex-col gap-1.5 text-sm">
                Prompt
                <Textarea
                  required
                  maxLength={2000}
                  value={prompt}
                  placeholder="A heavy iron key turns, then a steel bolt snaps back."
                  onChange={(event) => setPrompt(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1.5 text-sm">
                  Duration (seconds)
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
              </div>
              <details className="text-sm">
                <summary className="cursor-pointer text-muted-foreground">More options</summary>
                <label className="mt-2 flex flex-col gap-1.5">
                  Seed (optional)
                  <Input
                    type="number"
                    min={0}
                    max={4294967295}
                    placeholder="Random"
                    value={seed}
                    onChange={(event) => setSeed(event.target.value)}
                  />
                </label>
              </details>
            </fieldset>
            <DialogFooter>
              <p role="status" className="mr-auto self-center text-sm text-muted-foreground">
                {submitting
                  ? "Starting…"
                  : !state || !packs
                    ? "Loading…"
                    : !editing && job?.progress}
              </p>
              {running && job ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={job.state === "stopping"}
                  onClick={() =>
                    void stopGeneration(job.id).catch((problem: Error) => setError(problem.message))
                  }
                >
                  Stop
                </Button>
              ) : (
                <>
                  {editing && !!job?.results.length && (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={submitting}
                      onClick={() => setEditing(false)}
                    >
                      Back to takes
                    </Button>
                  )}
                  <Button type="submit" disabled={locked || !prompt.trim()}>
                    Generate
                  </Button>
                </>
              )}
            </DialogFooter>
          </form>
        )}
        {(error || job?.error) && (
          <p role="alert" className="wrap-anywhere text-sm text-destructive">
            {error || job?.error}
          </p>
        )}
        {job && job.results.length > 0 && (reviewing || running) && (
          <section className="flex flex-col gap-3 border-t pt-3" aria-label="Generated takes">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">Generated takes</h3>
              <div className="flex flex-wrap gap-1.5">
                {reviewing && (
                  <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                    New generation
                  </Button>
                )}
                {job.results.some((take) => take.path) && (
                  <Button variant="outline" size="sm" onClick={() => onBrowse(job.pack)}>
                    Show in Browse
                  </Button>
                )}
              </div>
            </div>
            <ul className="flex flex-col gap-3">
              {job.results.map(
                (take, index) =>
                  take.id && (
                    <li
                      key={take.id}
                      className="flex min-w-0 flex-col gap-1.5 rounded-lg border p-3"
                    >
                      <p className="wrap-anywhere text-sm font-medium">
                        {take.path ?? `Take ${index + 1}`}
                      </p>
                      <p className="text-xs text-muted-foreground tabular-nums">Seed {take.seed}</p>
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
          </section>
        )}
      </AnchoredDialogContent>
    </Dialog>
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
