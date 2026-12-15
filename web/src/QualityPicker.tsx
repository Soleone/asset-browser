import { type MeshKind, type MeshQuality } from "@/api";
import { Input } from "@/components/ui/input";
import { elapsed } from "@/FetchActivity";

export type Quality = { quality: MeshQuality; triangles: number };

/** A preset sets both what the mesh model spends on the surface and how many triangles the game mesh keeps. */
const presets = (kind: MeshKind, least: number) =>
  [
    { label: "Draft", about: "Rough surface, to try an idea", quality: "draft", triangles: least },
    { label: "Standard", about: "Full detail", quality: "standard", triangles: least },
    {
      label: "High",
      about: "Full detail, rounder shapes",
      quality: "standard",
      triangles: least * (kind === "prop" ? 4 : 2),
    },
  ] satisfies (Quality & { label: string; about: string })[];

export const presetName = (kind: MeshKind, least: number, { quality, triangles }: Quality) =>
  presets(kind, least).find((item) => item.quality === quality && item.triangles === triangles)
    ?.label ?? (quality === "draft" ? "Custom draft" : "Custom");

export function QualityPicker({
  kind,
  limits: [least, most],
  value,
  usual,
  onChange,
}: {
  kind: MeshKind;
  limits: [number, number];
  value: Quality;
  usual: (quality: MeshQuality) => number | undefined;
  onChange: (value: Quality) => void;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="mb-2 text-sm font-medium">Quality</legend>
      <div className="grid grid-cols-3 gap-2">
        {presets(kind, least).map((preset) => {
          const seconds = usual(preset.quality);
          return (
            <label
              key={preset.label}
              className="flex cursor-pointer flex-col gap-0.5 rounded-lg border bg-background p-2.5 text-sm transition-colors hover:border-ring has-checked:border-primary has-checked:bg-accent has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
            >
              <input
                type="radio"
                name="quality"
                className="sr-only"
                checked={value.quality === preset.quality && value.triangles === preset.triangles}
                onChange={() => onChange(preset)}
              />
              <span className="font-medium">{preset.label}</span>
              <span className="tabular-nums">{preset.triangles.toLocaleString()} triangles</span>
              <span className="text-xs text-muted-foreground">
                {preset.about}
                {seconds !== undefined && `, about ${elapsed(0, seconds * 1000)}`}
              </span>
            </label>
          );
        })}
      </div>
      <TrianglesField
        limits={[least, most]}
        value={value.triangles}
        onChange={(triangles) => onChange({ quality: value.quality, triangles })}
      />
    </fieldset>
  );
}

export function TrianglesField({
  limits: [least, most],
  value,
  onChange,
}: {
  limits: [number, number];
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="flex items-center gap-3 text-sm">
      Triangles
      <Input
        type="number"
        required
        min={least}
        max={most}
        className="w-28"
        value={value || ""}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="text-xs text-muted-foreground tabular-nums">
        {least.toLocaleString()} to {most.toLocaleString()}
      </span>
    </label>
  );
}
