import { X } from "lucide-react";
import { useState } from "react";
import { type MeshKind, type MeshSnapshot, type PlannedAsset, createDraft, planSet } from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { type Library, selected } from "@/direction";
import { chosenModel, usualSeconds } from "@/mesh-jobs";
import { ModelField } from "@/ModelField";
import { PackField, usePackTarget } from "@/PackTarget";
import { type Quality, QualityPicker, qualityPreset } from "@/QualityPicker";
import { eitherOf } from "@/SizeField";
import { IconButton } from "@/Tip";

const examples: Record<MeshKind, string> = {
  prop: "Dungeon keys, one per faction: thieves, church, crown and miners",
  character: "Guards of a sunken city, from recruit to captain",
  creature: "What lives in a flooded cave, from harmless to deadly",
};

/** Describes several assets at once: a language model plans them, the user corrects the list, and all are made. */
export function SetComposer({
  kind,
  library,
  state,
  onCreated,
  onChooseAgent,
}: {
  kind: MeshKind;
  library: Library;
  state: MeshSnapshot;
  onCreated: () => void;
  onChooseAgent: () => void;
}) {
  const least = state.triangleLimits[kind][0];
  const [brief, setBrief] = useState("");
  const [count, setCount] = useState("");
  const [style, setStyle] = useState<string | null>(null);
  const [assets, setAssets] = useState<PlannedAsset[]>([]);
  const [imageModel, setImageModel] = useState(() => chosenModel(state.models, "image").id);
  const [meshModel, setMeshModel] = useState(() => chosenModel(state.models, "mesh").id);
  const [quality, setQuality] = useState<Quality>(qualityPreset("standard", kind, least));
  const [working, setWorking] = useState<"plan" | "make">();
  const [error, setError] = useState("");
  const pack = usePackTarget();
  const project = selected(library.Project);
  const effectiveStyle = style ?? (project ? "" : state.style);
  const painter = chosenModel(state.models, "image", imageModel);
  const builder = chosenModel(state.models, "mesh", meshModel);
  const planned = assets.length > 0;

  const plan = async () => {
    const made = await planSet({
      kind,
      brief,
      count: count ? Number(count) : undefined,
      project: project?.id,
    });
    setAssets(made.assets);
    if (made.style) setStyle(made.style);
  };
  const make = async () => {
    const target = await pack.resolve();
    // One that has started leaves the list, so after an error only the others are asked for again.
    for (const { glows: _, ...asset } of assets) {
      await createDraft({
        kind,
        ...asset,
        ...quality,
        imageModel: painter.id,
        meshModel: builder.id,
        project: project?.id,
        ...(!project?.style && { style: effectiveStyle.trim() }),
        pack: target,
        auto: true,
        check: true,
      });
      setAssets((left) => left.slice(1));
    }
    setBrief("");
  };
  const submit = async () => {
    setError("");
    setWorking(planned ? "make" : "plan");
    try {
      await (planned ? make() : plan());
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setWorking(undefined);
      onCreated();
    }
  };

  return (
    <form
      className="rounded-xl border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!working) void submit();
      }}
    >
      <fieldset disabled={Boolean(working)} className="flex min-w-0 flex-col gap-6">
        {!planned ? (
          <>
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium">What belongs to the set?</span>
              <Textarea
                required
                rows={4}
                maxLength={16000}
                value={brief}
                placeholder={examples[kind]}
                onChange={(event) => setBrief(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium">How many</span>
              <Input
                type="number"
                min={1}
                max={32}
                placeholder="As many as you list"
                value={count}
                onChange={(event) => setCount(event.target.value)}
              />
            </label>
            <div className="flex flex-col gap-2">
              <Button type="submit" size="lg" disabled={!brief.trim() || !state.plannedBy.length}>
                {working ? "Planning…" : "Plan the set"}
              </Button>
              {state.plannedBy.length ? (
                <p className="text-xs text-muted-foreground">
                  {eitherOf(state.plannedBy)} writes a list for you to correct. Nothing is made yet.
                </p>
              ) : (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  An agent writes the list, such as Codex or Claude Code.
                  <Button type="button" variant="outline" size="sm" onClick={onChooseAgent}>
                    Choose an agent
                  </Button>
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <ul aria-label="The set" className="flex flex-col gap-3">
              {assets.map((asset, index) => (
                <li key={index} className="flex items-start gap-1">
                  <Textarea
                    required
                    aria-label={`Asset ${index + 1}`}
                    rows={3}
                    maxLength={2000}
                    value={asset.prompt}
                    onChange={(event) =>
                      setAssets(assets.with(index, { ...asset, prompt: event.target.value }))
                    }
                  />
                  <IconButton
                    label="Leave this one out"
                    onClick={() => setAssets(assets.toSpliced(index, 1))}
                  >
                    <X />
                  </IconButton>
                </li>
              ))}
            </ul>
            {project?.style ? (
              <p className="text-sm text-muted-foreground">Drawn in the style of {project.name}.</p>
            ) : (
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="font-medium">Art style (optional)</span>
                <Input
                  maxLength={500}
                  value={effectiveStyle}
                  placeholder="Hand-painted, chunky shapes, muted colors"
                  onChange={(event) => setStyle(event.target.value)}
                />
              </label>
            )}
            <ModelField
              label="Draw them with"
              models={state.models.image}
              value={painter.id}
              onChange={setImageModel}
            />
            <ModelField
              label="Build them with"
              models={state.models.mesh}
              value={builder.id}
              onChange={(next) => {
                setMeshModel(next);
                setQuality(qualityPreset("standard", kind, least));
              }}
            />
            <QualityPicker
              // Another mesh model starts at Standard again.
              key={builder.id}
              kind={kind}
              limits={state.triangleLimits[kind]}
              value={quality}
              rough={Boolean(builder.rough)}
              usual={(level) =>
                usualSeconds(state.drafts, "mesh", { model: builder.id, quality: level })
              }
              onChange={setQuality}
            />
            <PackField choice={pack} />
            <div className="flex flex-col gap-2">
              <Button type="submit" size="lg">
                {working
                  ? "Starting…"
                  : `Make ${assets.length} ${kind}${assets.length > 1 ? "s" : ""}`}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setAssets([])}>
                Plan again
              </Button>
              <p className="text-xs text-muted-foreground">
                Each is drawn, built, checked and saved to the pack without stopping. One that fails
                its check stays under Failed. Pictures are sent to {eitherOf(state.checkedBy)} for
                the check.
              </p>
            </div>
          </>
        )}
      </fieldset>
      {(error || pack.error) && (
        <p role="alert" className="mt-3 wrap-anywhere text-sm text-destructive">
          {error || pack.error}
        </p>
      )}
    </form>
  );
}
