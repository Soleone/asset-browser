import { X } from "lucide-react";
import { useState } from "react";
import {
  type Draft,
  type HumanAssembly,
  type MeshKind,
  type MeshSnapshot,
  createDraft,
} from "@/api";
import { BuildField } from "@/BuildField";
import { HeadsField } from "@/HeadsField";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DirectionPreview } from "@/DirectionBar";
import {
  type Brief,
  type Layer,
  type Library,
  type Medium,
  approved,
  directionError,
  resolveDirection,
  selected,
} from "@/direction";
import { startNote } from "@/loaded-model";
import { chosenModel, usualSeconds } from "@/mesh-jobs";
import { ModelField } from "@/ModelField";
import { type OwnPicture, PictureInput } from "@/PictureInput";
import { type Quality, QualityPicker, qualityPreset } from "@/QualityPicker";
import { Segments } from "@/Segments";
import { SizeField, eitherOf } from "@/SizeField";
import { IconButton } from "@/Tip";

const wording: Record<
  MeshKind,
  { medium: Medium; question: string; example: string; create: string }
> = {
  prop: {
    medium: "Prop",
    question: "What should it be?",
    example: "An old wooden treasure chest bound with rusted iron bands",
    create: "Create prop",
  },
  character: {
    medium: "Character",
    question: "Who should it be?",
    example: "A wiry green-skinned goblin warrior with leather scraps",
    create: "Create character",
  },
  creature: {
    medium: "Creature",
    question: "What animal should it be?",
    example: "A gaunt grey wolf with a scarred muzzle and matted fur",
    create: "Create creature",
  },
};

/** Describes a new asset. It starts drawing at once and then waits in the list beside it. */
export function AssetComposer({
  kind,
  library,
  onSaveBrief,
  state,
  onCreated,
}: {
  kind: MeshKind;
  library: Library;
  onSaveBrief: (layer: Layer, draft: Brief) => Promise<void>;
  state: MeshSnapshot;
  onCreated: (draft: Draft) => void;
}) {
  const limits = state.triangleLimits[kind];
  const { medium, question, example, create: createLabel } = wording[kind];
  const [prompt, setPrompt] = useState("");
  const [excluded, setExcluded] = useState<Layer[]>([]);
  const [override, setOverride] = useState<string>();
  const [picture, setPicture] = useState<OwnPicture | null>(null);
  const [imageModel, setImageModel] = useState(() => chosenModel(state.models, "image").id);
  const [meshModel, setMeshModel] = useState(() => chosenModel(state.models, "mesh").id);
  const [quality, setQuality] = useState<Quality>(qualityPreset("standard", kind, limits[0]));
  const [assembly, setAssembly] = useState<HumanAssembly>(() =>
    localStorage.getItem("humanAssembly") === "metahuman-garment"
      ? "metahuman-garment"
      : "freeform",
  );
  const [build, setBuild] = useState(Object.keys(state.creatureBuilds)[0]);
  const [heads, setHeads] = useState(1);
  const [size, setSize] = useState<number | null>(null);
  const [style, setStyle] = useState<string | null>(null);
  const [auto, setAuto] = useState(false);
  const [check, setCheck] = useState(localStorage.getItem("checkAssets") !== "off");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const manyHeaded = !state.oneHeaded.includes(state.creatureBuilds[build]);
  const painter = chosenModel(state.models, "image", imageModel);
  const builder = chosenModel(state.models, "mesh", meshModel);
  // The first model it needs before it stops. OpenAI draws elsewhere.
  const needs =
    !picture && painter.id !== "openai" ? painter.id : picture || auto ? builder.id : undefined;
  const resolved = resolveDirection(library, medium, prompt, excluded);
  const hasDirection = !picture && (resolved.layers.length > 0 || override !== undefined);
  const project = picture || excluded.includes("Project") ? undefined : selected(library.Project);
  const directionInvalid =
    hasDirection && prompt.trim()
      ? Boolean(directionError({ medium, raw: prompt, effective: override ?? resolved.effective }))
      : false;

  const create = async () => {
    setError("");
    setSubmitting(true);
    try {
      const direction = hasDirection ? approved({ ...resolved, override }) : undefined;
      const { draft } = await createDraft({
        kind,
        prompt,
        ...quality,
        meshModel: builder.id,
        auto,
        check,
        ...(kind === "character" && { assembly }),
        ...(kind === "creature" && { build, ...(manyHeaded && { heads }) }),
        ...(kind !== "character" || assembly === "freeform" ? { size } : {}),
        ...(picture
          ? { imageData: picture.data }
          : {
              imageModel: painter.id,
              project: project?.id,
              ...(!project?.style && { style: style ?? state.style }),
              ...(direction && { direction }),
            }),
      });
      setPrompt("");
      setExcluded([]);
      setOverride(undefined);
      setSize(null);
      setPicture(null);
      onCreated(draft);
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
          <span className="font-medium">{question}</span>
          <Textarea
            required
            rows={4}
            maxLength={2000}
            value={prompt}
            placeholder={example}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </label>

        {!picture && (
          <DirectionPreview
            library={library}
            medium={medium}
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
        )}

        {project?.style && (
          <p className="text-sm text-muted-foreground">Drawn in the style of {project.name}.</p>
        )}
        {!picture && !project?.style && (
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-medium">Style</span>
            <Input
              required
              maxLength={500}
              value={style ?? state.style}
              onChange={(event) => setStyle(event.target.value)}
            />
          </label>
        )}

        {picture ? (
          <div className="flex items-center gap-3">
            <img src={picture.src} alt="" className="size-20 rounded-lg bg-muted object-contain" />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-medium">Your picture</p>
              <p className="truncate text-muted-foreground">{picture.name}</p>
            </div>
            <IconButton label="Remove picture" onClick={() => setPicture(null)}>
              <X />
            </IconButton>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <ModelField
              label="Draw it with"
              models={state.models.image}
              value={painter.id}
              onChange={(next) => {
                setImageModel(next);
                localStorage.setItem("imageModel", next);
              }}
            />
            <PictureInput onChoose={setPicture} onError={setError}>
              Use my own picture instead
            </PictureInput>
          </div>
        )}

        <ModelField
          label="Build it with"
          models={state.models.mesh}
          value={builder.id}
          onChange={(next) => {
            setMeshModel(next);
            localStorage.setItem("meshModel", next);
            if (!chosenModel(state.models, "mesh", next).rough)
              setQuality(qualityPreset("standard", kind, limits[0]));
          }}
        />

        <QualityPicker
          // Another set of choices starts at Standard again.
          key={String(builder.rough)}
          kind={kind}
          limits={limits}
          value={quality}
          rough={Boolean(builder.rough)}
          usual={(level) =>
            usualSeconds(state.drafts, "mesh", { model: builder.id, quality: level })
          }
          onChange={setQuality}
        />

        {kind === "character" && (
          <Segments
            label="Human assembly"
            items={[
              { value: "freeform", label: "Freeform" },
              { value: "metahuman-garment", label: "MH Garment" },
            ]}
            value={assembly}
            onChange={(next) => {
              setAssembly(next);
              localStorage.setItem("humanAssembly", next);
            }}
          />
        )}

        {kind === "creature" && (
          <BuildField
            builds={Object.keys(state.creatureBuilds)}
            value={build}
            onChange={(picked) => {
              setBuild(picked);
              setHeads(picked === "hydra" ? 3 : 1);
            }}
          />
        )}
        {kind === "creature" && manyHeaded && (
          <HeadsField counts={state.headCounts} value={heads} onChange={setHeads} />
        )}

        {(kind !== "character" || assembly === "freeform") && (
          <SizeField kind={kind} value={size} estimatedBy={state.checkedBy} onChange={setSize} />
        )}

        <div className="flex flex-col gap-3">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={auto} onCheckedChange={setAuto} />
            Build it in one go, without stopping for me
          </label>
          <div className="flex flex-col gap-1">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={check}
                onCheckedChange={(on) => {
                  setCheck(on);
                  localStorage.setItem("checkAssets", on ? "on" : "off");
                }}
              />
              Have it checked against the description
            </label>
            <p className="pl-6 text-xs text-muted-foreground">
              {auto
                ? "The check picks the picture and has others made when one is wrong."
                : "You see what the check says about each picture and the game mesh."}{" "}
              Sent to {eitherOf(state.checkedBy)}.
            </p>
          </div>
          <Button type="submit" size="lg" disabled={!prompt.trim() || directionInvalid}>
            {submitting ? "Starting…" : createLabel}
          </Button>
          {needs && <p className="text-xs text-muted-foreground">{startNote(state, needs)}</p>}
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
