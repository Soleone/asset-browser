import { ImageUp, X } from "lucide-react";
import { useState } from "react";
import {
  type Draft,
  type MeshKind,
  type MeshSnapshot,
  createDraft,
  uploadedReference,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { usualSeconds } from "@/mesh-jobs";
import { ModelField } from "@/ModelField";
import { PackField, usePackTarget } from "@/PackTarget";
import { type Quality, QualityPicker } from "@/QualityPicker";
import { IconButton } from "@/Tip";

const examples: Record<MeshKind, string> = {
  prop: "An old wooden treasure chest bound with rusted iron bands",
  character: "A wiry green-skinned goblin warrior with leather scraps",
};

/** Describes a new asset. It starts drawing at once and then waits in the list beside it. */
export function AssetComposer({
  kind,
  state,
  onCreated,
}: {
  kind: MeshKind;
  state: MeshSnapshot;
  onCreated: (draft: Draft) => void;
}) {
  const choice = usePackTarget();
  const limits = state.triangleLimits[kind];
  const [prompt, setPrompt] = useState("");
  const [picture, setPicture] = useState<{ src: string; data: string; name: string } | null>(null);
  const [imageModel, setImageModel] = useState(localStorage.getItem("imageModel") ?? "openai");
  const [quality, setQuality] = useState<Quality>({ quality: "standard", triangles: limits[0] });
  const [height, setHeight] = useState("1");
  const [style, setStyle] = useState<string | null>(null);
  const [auto, setAuto] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const packStyle = state.drafts.find((draft) => draft.pack === choice.target)?.style;
  const painter = state.models.image.find(({ id }) => id === imageModel) ?? state.models.image[0];

  const create = async () => {
    setError("");
    setSubmitting(true);
    try {
      const { draft } = await createDraft({
        kind,
        prompt,
        ...quality,
        auto,
        pack: await choice.resolve(),
        ...(kind === "prop" && { height: Number(height) }),
        ...(style?.trim() && { style }),
        ...(picture ? { imageData: picture.data } : { imageModel: painter.id }),
      });
      setPrompt("");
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
        if (!submitting && choice.packs) void create();
      }}
    >
      <fieldset disabled={submitting} className="flex min-w-0 flex-col gap-6">
        <label className="flex flex-col gap-2 text-sm font-medium">
          {kind === "prop" ? "What should it be?" : "Who should it be?"}
          <Textarea
            required
            rows={4}
            maxLength={2000}
            value={prompt}
            placeholder={examples[kind]}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </label>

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

        <QualityPicker
          kind={kind}
          limits={limits}
          value={quality}
          usual={(level) =>
            usualSeconds(state.drafts, "mesh", { model: "trellis2", quality: level })
          }
          onChange={setQuality}
        />

        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-4">
            <PackField choice={choice} />
            {kind === "prop" && (
              <label className="flex flex-col gap-1.5 text-sm">
                Height in meters
                <Input
                  type="number"
                  required
                  min={0.01}
                  max={100}
                  step="any"
                  className="w-28"
                  value={height}
                  onChange={(event) => setHeight(event.target.value)}
                />
              </label>
            )}
          </div>
          {!picture && (
            <label className="flex flex-col gap-1.5 text-sm">
              Style of this pack
              <Input
                maxLength={500}
                value={style ?? packStyle ?? ""}
                placeholder="Dark fantasy dungeon, weathered"
                onChange={(event) => setStyle(event.target.value)}
              />
            </label>
          )}
        </div>

        <div className="flex flex-col gap-3">
          <Button type="submit" size="lg" disabled={!prompt.trim() || !choice.packs}>
            {submitting ? "Starting…" : kind === "prop" ? "Create prop" : "Create character"}
          </Button>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={auto} onCheckedChange={setAuto} />
            Don't stop for me, save the result to the pack
          </label>
        </div>
      </fieldset>
      {(error || choice.error) && (
        <p role="alert" className="mt-3 wrap-anywhere text-sm text-destructive">
          {error || choice.error}
        </p>
      )}
    </form>
  );
}
