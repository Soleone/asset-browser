import { useState } from "react";
import { type MeshKind, type MeshQuality } from "@/api";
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
  least,
  usual,
  onChange,
}: {
  kind: MeshKind;
  least: number;
  usual: (quality: MeshQuality) => number | undefined;
  onChange: (value: Quality) => void;
}) {
  const [preset, setPreset] = useState<Preset>("standard");
  const { quality, triangles } = qualityPreset(preset, kind, least);
  const seconds = usual(quality);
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
          onChange(qualityPreset(next, kind, least));
        }}
      />
      <p className="text-xs text-muted-foreground tabular-nums">
        {preset === "draft"
          ? "A rough mesh, to try an idea."
          : `Full detail with ${triangles.toLocaleString()} triangles.`}
        {seconds !== undefined && ` Takes about ${elapsed(0, seconds * 1000)}.`}
      </p>
    </div>
  );
}
