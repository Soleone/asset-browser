import { ArrowLeft, Check, ChevronRight, LoaderCircle } from "lucide-react";
import { Suspense, lazy, useEffect, useState } from "react";
import {
  type Asset,
  type Draft,
  type DraftStep,
  type DraftTake,
  type MeshSnapshot,
  changeDraft,
  deleteDraft,
  draftSteps,
  loadAsset,
  pickTake,
  runDraft,
  saveDraft,
  stopMesh,
  takeUrl,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { elapsed } from "@/FetchActivity";
import { FilterSelect } from "@/FilterSelect";
import { draftState, nextStep, pickedTake, reachedStep, usualSeconds } from "@/mesh-jobs";
import { ModelField } from "@/ModelField";
import { presetName, QualityPicker, TrianglesField } from "@/QualityPicker";

const TakeView = lazy(() => import("@/viewers/TakeView"));
const names: Record<DraftStep, string> = {
  image: "Picture",
  cutout: "Cutout",
  mesh: "Mesh",
  finish: "Game mesh",
};
// What goes on from a step that is done.
const onwards: Record<DraftStep, string> = {
  image: "Use this picture",
  cutout: "Build the mesh",
  mesh: "Finish this mesh",
  finish: "Save to pack",
};

/** One asset with its steps in a row: look at what a step made, pick or redo it, and go on. */
export function AssetPage({
  draft,
  state,
  refresh,
  onClose,
  onOpen,
}: {
  draft: Draft;
  state: MeshSnapshot;
  refresh: () => Promise<void>;
  onClose: () => void;
  onOpen: (asset: Asset) => void;
}) {
  const job = state.jobs.find((entry) => entry.draft === draft.id && !entry.endedAt);
  const working = job?.step && job.step !== "save" ? job.step : undefined;
  const [chosen, setChosen] = useState<DraftStep | null>(null);
  const [edits, setEdits] = useState({});
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const step = chosen ?? working ?? reachedStep(draft);
  const form = { ...draft, ...draft.settings, ...edits };
  const change = (next: Partial<typeof form>) => setEdits((previous) => ({ ...previous, ...next }));
  const limits = state.triangleLimits[draft.kind];
  const locked = sending || Boolean(job);
  const saved = draft.saved.find(({ take }) => take === draft.pick.finish);

  const act = async (work: () => Promise<unknown>) => {
    setError("");
    setSending(true);
    try {
      if (Object.keys(edits).length) await changeDraft(draft.id, edits);
      await work();
      setEdits({});
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      await refresh();
      setSending(false);
    }
  };
  const run = (from?: DraftStep, through?: boolean) => {
    setChosen(null);
    void act(() => runDraft(draft.id, from, through));
  };
  const open = nextStep(draft);
  const takes = draft.takes[step];
  const current = pickedTake(draft, step);
  // Takes made from an earlier pick aren't choices now; picking that one again brings them back.
  const before = draftSteps[draftSteps.indexOf(step) - 1];
  const choices = before ? takes.filter((take) => take.from === draft.pick[before]) : takes;
  const least = limits[0];

  return (
    <div className="flex flex-col gap-5">
      <header className="flex items-start gap-3">
        <Button variant="ghost" size="icon" aria-label="Back to all assets" onClick={onClose}>
          <ArrowLeft />
        </Button>
        <h1 className="line-clamp-2 min-w-0 flex-1 pt-0.5 text-lg font-semibold text-balance">
          {draft.prompt}
        </h1>
        {job ? (
          <Button
            variant="outline"
            disabled={job.state === "stopping"}
            onClick={() => void act(() => stopMesh(job.id))}
          >
            Stop
          </Button>
        ) : deleting ? (
          <div className="flex items-center gap-2 text-sm">
            <span>
              {draft.saved.length ? "Delete its steps? The pack keeps the mesh." : "Delete it?"}
            </span>
            <Button variant="outline" onClick={() => setDeleting(false)}>
              Keep
            </Button>
            <Button
              variant="destructive"
              onClick={() => void act(() => deleteDraft(draft.id).then(onClose))}
            >
              Delete
            </Button>
          </div>
        ) : (
          <Button variant="ghost" onClick={() => setDeleting(true)}>
            Delete
          </Button>
        )}
      </header>

      <nav aria-label="Steps" className="flex items-center gap-1 overflow-x-auto p-1">
        {draftSteps.map((name, index) => {
          const take = pickedTake(draft, name);
          return (
            <div key={name} className="flex min-w-40 flex-1 items-center gap-1">
              {index > 0 && (
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <button
                type="button"
                disabled={!take && working !== name}
                aria-current={step === name ? "step" : undefined}
                onClick={() => setChosen(name)}
                className="flex min-w-0 flex-1 items-center gap-3 rounded-xl p-2 text-left text-sm transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 disabled:hover:bg-transparent aria-[current=step]:bg-accent"
              >
                <span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted">
                  {working === name ? (
                    <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden />
                  ) : take?.picture ? (
                    <img
                      src={takeUrl(draft.id, take.id, "picture")}
                      alt=""
                      className="size-full object-contain"
                    />
                  ) : (
                    take && <Check className="size-4" aria-hidden />
                  )}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium">{names[name]}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {working === name ? "Working" : take ? madeWith(take, state) : "Not made yet"}
                  </span>
                </span>
              </button>
            </div>
          );
        })}
      </nav>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section aria-label={names[step]} className="flex min-w-0 flex-col gap-3">
          {job && current && <Progress text={job.progress} since={job.startedAt} />}
          {step === "image" && choices.length > 1 ? (
            <ul className="grid gap-3 sm:grid-cols-2">
              {choices.map((take) => (
                <li key={take.id}>
                  <TakeButton
                    draft={draft}
                    take={take}
                    label={madeWith(take, state)}
                    disabled={locked}
                    onPick={() => void act(() => pickTake(draft.id, step, take.id))}
                    picked={take.id === current?.id}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <>
              <div className="grid aspect-square max-h-[70vh] w-full place-items-center overflow-hidden rounded-xl bg-muted">
                {current?.scene ? (
                  <Suspense fallback={<LoaderCircle className="motion-safe:animate-spin" />}>
                    <TakeView url={takeUrl(draft.id, current.id, "scene")} />
                  </Suspense>
                ) : current ? (
                  <img
                    src={takeUrl(draft.id, current.id, "picture")}
                    alt={names[step]}
                    className="size-full object-contain"
                  />
                ) : job ? (
                  <Progress text={job.progress} since={job.startedAt} />
                ) : (
                  <p className="text-sm text-muted-foreground">Nothing made yet</p>
                )}
              </div>
              {choices.length > 1 && (
                <ul className="flex flex-wrap gap-2">
                  {choices.map((take, index) => (
                    <li key={take.id}>
                      <Button
                        variant={take.id === current?.id ? "secondary" : "outline"}
                        aria-pressed={take.id === current?.id}
                        disabled={locked}
                        onClick={() => void act(() => pickTake(draft.id, step, take.id))}
                      >
                        {step === "mesh" && `Take ${index + 1}, `}
                        {madeWith(take, state)}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>

        <aside className="flex flex-col gap-6 rounded-xl border bg-card p-4">
          {!job && draft.error && (
            <p role="alert" className="line-clamp-6 wrap-anywhere text-sm text-destructive">
              {draft.error.message}
            </p>
          )}
          {current && (
            <div className="flex flex-col gap-2">
              {step === "finish" ? (
                saved ? (
                  <Button
                    size="lg"
                    variant="outline"
                    onClick={() =>
                      void loadAsset(saved.pack, saved.path).then(onOpen, (problem: Error) =>
                        setError(problem.message),
                      )
                    }
                  >
                    Open in Browse
                  </Button>
                ) : (
                  <Button
                    size="lg"
                    disabled={locked}
                    onClick={() => void act(() => saveDraft(draft.id))}
                  >
                    {onwards.finish}
                  </Button>
                )
              ) : (
                <>
                  <Button
                    size="lg"
                    disabled={locked}
                    onClick={() =>
                      open ? run() : setChosen(draftSteps[draftSteps.indexOf(step) + 1])
                    }
                  >
                    {open
                      ? onwards[step]
                      : `Go to ${names[draftSteps[draftSteps.indexOf(step) + 1]].toLowerCase()}`}
                  </Button>
                  {open && (
                    <Button variant="ghost" disabled={locked} onClick={() => run(undefined, true)}>
                      Do the rest and save it
                    </Button>
                  )}
                </>
              )}
              {current.warnings?.map((warning) => (
                <p key={warning} className="text-sm text-muted-foreground">
                  {warning}
                </p>
              ))}
            </div>
          )}

          <fieldset disabled={locked} className="flex min-w-0 flex-col gap-5">
            {step === "image" && (
              <>
                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  Description
                  <Textarea
                    rows={4}
                    maxLength={2000}
                    value={form.prompt}
                    onChange={(event) => change({ prompt: event.target.value })}
                  />
                </label>
                <label className="flex flex-col gap-1.5 text-sm font-medium">
                  Style
                  <Input
                    maxLength={500}
                    value={form.style}
                    onChange={(event) => change({ style: event.target.value })}
                  />
                </label>
                <ModelField
                  label="Draw with"
                  models={state.models.image}
                  value={form.imageModel}
                  onChange={(imageModel) =>
                    change({
                      imageModel,
                      takes: state.models.image.find(({ id }) => id === imageModel)?.takes,
                    })
                  }
                />
                <div className="flex items-center gap-2">
                  <FilterSelect
                    label="How many pictures"
                    value={String(form.takes)}
                    onChange={(count) => change({ takes: Number(count) })}
                    items={Array.from(
                      {
                        length:
                          state.models.image.find(({ id }) => id === form.imageModel)?.most ?? 1,
                      },
                      (_, i) => ({
                        value: String(i + 1),
                        label: i ? `${i + 1} pictures` : "1 picture",
                      }),
                    )}
                  />
                  <Button variant="outline" onClick={() => run("image")}>
                    {takes.length ? "Draw more" : "Draw"}
                  </Button>
                </div>
              </>
            )}
            {step === "cutout" && (
              <p className="text-sm text-muted-foreground">
                Only this part becomes a mesh. If a piece is missing, pick or draw another picture.
              </p>
            )}
            {step === "mesh" && (
              <>
                <ModelField
                  label="Build with"
                  models={state.models.mesh}
                  value={form.meshModel}
                  note={
                    form.meshModel !== state.loadedModel || state.model === "off"
                      ? "It has to load first, which takes a minute or two."
                      : undefined
                  }
                  onChange={(meshModel) => change({ meshModel })}
                />
                <QualityPicker
                  kind={draft.kind}
                  limits={limits}
                  value={form}
                  usual={(quality) =>
                    usualSeconds(state.drafts, "mesh", { model: form.meshModel, quality })
                  }
                  onChange={({ quality, triangles }) => change({ quality, triangles })}
                />
                <Button variant="outline" onClick={() => run("mesh")}>
                  Build another take
                </Button>
              </>
            )}
            {step === "finish" && (
              <>
                <TrianglesField
                  limits={limits}
                  value={form.triangles}
                  onChange={(triangles) => change({ triangles })}
                />
                {draft.kind === "prop" && (
                  <label className="flex items-center gap-3 text-sm">
                    Height in meters
                    <Input
                      type="number"
                      min={0.01}
                      max={100}
                      step="any"
                      className="w-28"
                      value={form.height || ""}
                      onChange={(event) => change({ height: Number(event.target.value) })}
                    />
                  </label>
                )}
                <p className="text-xs text-muted-foreground">
                  Made from the same mesh, so this needs no AI model.{" "}
                  {presetName(draft.kind, least, form)} quality.
                </p>
                <Button
                  variant="outline"
                  disabled={current?.triangles === form.triangles && !("height" in edits)}
                  onClick={() => run("finish")}
                >
                  Remake the game mesh
                </Button>
              </>
            )}
          </fieldset>
          {error && (
            <p role="alert" className="wrap-anywhere text-sm text-destructive">
              {error}
            </p>
          )}
          {draftState(draft, state.jobs) === "saved" && (
            <p className="text-sm text-muted-foreground">
              Saved. Change any step to save another version.
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}

function madeWith(take: DraftTake, { models }: MeshSnapshot) {
  if (take.triangles) return `${take.triangles.toLocaleString()} triangles`;
  if (take.model === "supplied") return "Your picture";
  const model = [...models.image, ...models.mesh].find(({ id }) => id === take.model)?.label;
  if (!model) return take.model ?? "Background removed";
  return take.quality === "draft" ? `${model}, draft` : model;
}

function Progress({ text, since }: { text: string; since?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <p role="status" className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
      <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden />
      {text}
      {since && (
        <span className="ml-auto pl-3 text-muted-foreground tabular-nums">
          {elapsed(since, now)}
        </span>
      )}
    </p>
  );
}

function TakeButton({
  draft,
  take,
  label,
  picked,
  disabled,
  onPick,
}: {
  draft: Draft;
  take: DraftTake;
  label: string;
  picked: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={picked}
      disabled={disabled}
      onClick={onPick}
      className="group flex w-full flex-col gap-1.5 text-left text-sm outline-none"
    >
      <span className="relative block aspect-square w-full overflow-hidden rounded-xl bg-muted ring-1 ring-transparent transition-shadow group-hover:ring-ring group-focus-visible:ring-3 group-focus-visible:ring-ring group-aria-pressed:ring-2 group-aria-pressed:ring-primary">
        <img
          src={takeUrl(draft.id, take.id, "picture")}
          alt=""
          className="size-full object-contain"
        />
        {picked && (
          <span className="absolute top-2 right-2 grid size-6 place-items-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-4" aria-hidden />
          </span>
        )}
      </span>
      <span className="text-xs text-muted-foreground">{label}</span>
    </button>
  );
}
