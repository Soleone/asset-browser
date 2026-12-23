import { ImageUp, X } from "lucide-react";
import { useState } from "react";
import {
  type Draft,
  type GenerationModel,
  type HumanAssembly,
  type MeshKind,
  type MeshSnapshot,
  createDraft,
  uploadedReference,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DirectionPreview } from "@/DirectionBar";
import { type Layer, type Library, approved, directionError, resolveDirection } from "@/direction";
import { usualSeconds } from "@/mesh-jobs";
import { ModelField } from "@/ModelField";
import { type Quality, QualityPicker, qualityPreset } from "@/QualityPicker";
import { Segments } from "@/Segments";
import { SizeField } from "@/SizeField";
import { IconButton } from "@/Tip";

const examples: Record<MeshKind, string> = {
  prop: "An old wooden treasure chest bound with rusted iron bands",
  character: "A wiry green-skinned goblin warrior with leather scraps",
};

/** The remembered model, or the first one offered once that was turned off. */
const chosenModel = (models: GenerationModel[], id: string) =>
  models.find((model) => model.on && model.id === id) ?? models.find(({ on }) => on) ?? models[0];

/** Describes a new asset. It starts drawing at once and then waits in the list beside it. */
export function AssetComposer({
  kind,
  library,
  onUpdateLibrary,
  state,
  onCreated,
}: {
  kind: MeshKind;
  library: Library;
  onUpdateLibrary: (next: Library) => void;
  state: MeshSnapshot;
  onCreated: (draft: Draft) => void;
}) {
  const limits = state.triangleLimits[kind];
  const medium = kind === "prop" ? "Prop" : "Character";
  const [prompt, setPrompt] = useState("");
  const [excluded, setExcluded] = useState<Layer[]>([]);
  const [override, setOverride] = useState<string>();
  const [picture, setPicture] = useState<{ src: string; data: string; name: string } | null>(null);
  const [imageModel, setImageModel] = useState(localStorage.getItem("imageModel") ?? "openai");
  const [meshModel, setMeshModel] = useState(localStorage.getItem("meshModel") ?? "trellis2");
  const [quality, setQuality] = useState<Quality>(qualityPreset("standard", kind, limits[0]));
  const [assembly, setAssembly] = useState<HumanAssembly>(() =>
    localStorage.getItem("humanAssembly") === "metahuman-garment"
      ? "metahuman-garment"
      : "freeform",
  );
  const [size, setSize] = useState<number | null>(null);
  const [style, setStyle] = useState<string | null>(null);
  const [auto, setAuto] = useState(false);
  const [check, setCheck] = useState(localStorage.getItem("checkAssets") !== "off");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const painter = chosenModel(state.models.image, imageModel);
  const builder = chosenModel(state.models.mesh, meshModel);
  const resolved = resolveDirection(library, medium, prompt, excluded);
  const hasDirection = !picture && (resolved.layers.length > 0 || override !== undefined);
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
        ...(kind === "prop" && { size }),
        ...(picture
          ? { imageData: picture.data }
          : {
              imageModel: painter.id,
              style: style ?? state.style,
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
  const choosePicture = (file?: File) => {
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) return setError("Choose a PNG up to 16 MiB.");
    setError("");
    const reader = new FileReader();
    reader.onloadend = () => {
      const src = typeof reader.result === "string" ? reader.result : "";
      try {
        setPicture({ src, data: uploadedReference(src), name: file.name });
      } catch (problem) {
        setError((problem as Error).message);
      }
    };
    reader.readAsDataURL(file);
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
          <span className="font-medium">
            {kind === "prop" ? "What should it be?" : "Who should it be?"}
          </span>
          <Textarea
            required
            rows={4}
            maxLength={2000}
            value={prompt}
            placeholder={examples[kind]}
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
            onUpdateLibrary={onUpdateLibrary}
          />
        )}

        {!picture && (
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
            <label className="flex w-fit cursor-pointer items-center gap-1.5 rounded-md text-sm underline-offset-4 hover:underline has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
              <ImageUp className="size-4 text-muted-foreground" aria-hidden />
              Use my own picture instead
              <input
                type="file"
                accept="image/png"
                className="sr-only"
                onChange={(event) => choosePicture(event.target.files?.[0])}
              />
            </label>
          </div>
        )}

        <ModelField
          label="Build it with"
          models={state.models.mesh}
          value={builder.id}
          onChange={(next) => {
            setMeshModel(next);
            localStorage.setItem("meshModel", next);
            if (!chosenModel(state.models.mesh, next).rough)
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

        {kind === "prop" && <SizeField value={size} onChange={setSize} />}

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
              Let ChatGPT check it against the description
            </label>
            <p className="pl-6 text-xs text-muted-foreground">
              {auto
                ? "It picks the picture and has others made when one is wrong. Sent to OpenAI."
                : "You see what it thinks of each picture and the game mesh. Sent to OpenAI."}
            </p>
          </div>
          <Button type="submit" size="lg" disabled={!prompt.trim() || directionInvalid}>
            {submitting ? "Starting…" : kind === "prop" ? "Create prop" : "Create character"}
          </Button>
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
