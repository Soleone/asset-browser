import { useState } from "react";
import { type MeshKind, type MeshQuality } from "@/api";
import { Input } from "@/components/ui/input";
import { elapsed } from "@/FetchActivity";
import { Segments } from "@/Segments";

export type Quality = { quality: MeshQuality; triangles: number };
type Preset = "draft" | "standard" | "high";

/** What a new asset starts with: the mesh model's detail and the triangles of the game mesh in one choice. */
export const qualityPreset = (preset: Preset, kind: MeshKind, least: number): Quality => ({
  quality: preset === "draft" ? "draft" : "standard",
  triangles: preset === "high" ? least * (kind === "prop" ? 4 : 2) : least,
});

export function QualityPicker({
  kind,
  limits,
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
  const [preset, setPreset] = useState<Preset>("standard");
  const seconds = usual(value.quality);
  return (
    <div className="flex flex-col gap-2">
      <Segments
        label="Quality"
        items={[
          { value: "draft", label: "Draft" },
          { value: "standard", label: "Standard" },
          { value: "high", label: "High" },
        ]}
        value={preset}
        onChange={(next) => {
          setPreset(next);
          onChange(qualityPreset(next, kind, limits[0]));
        }}
      >
        <label className="flex items-center justify-between gap-3 pt-2 pr-1 pb-1 pl-2 text-sm">
          Triangle budget
          <Input
            type="number"
            required
            min={limits[0]}
            max={limits[1]}
            className="w-28"
            value={value.triangles || ""}
            onChange={(event) => onChange({ ...value, triangles: Number(event.target.value) })}
          />
        </label>
      </Segments>
      <p className="text-xs text-muted-foreground tabular-nums">
        {preset === "draft" ? "A rough mesh, to try an idea." : "A mesh with full detail."}
        {seconds !== undefined && ` Takes about ${elapsed(0, seconds * 1000)}.`}
      </p>
    </div>
  );
}
