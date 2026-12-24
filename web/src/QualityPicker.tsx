import { useId, useState } from "react";
import { type MeshKind, type MeshQuality } from "@/api";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { elapsed } from "@/FetchActivity";
import { Segments } from "@/Segments";

export type Quality = { quality: MeshQuality; triangles: number };
export type Preset = "draft" | "standard" | "high";
const meaning: Record<Preset, string> = {
  draft: "A rough mesh, to try an idea.",
  standard: "Full detail, right for most assets.",
  high: "Full detail, for what is seen up close.",
};

/** What a new asset starts with: the mesh model's detail and the triangles of the game mesh in one choice. */
export const qualityPreset = (preset: Preset, kind: MeshKind, least: number): Quality => ({
  quality: preset === "draft" ? "draft" : "standard",
  triangles: least * { draft: 1, standard: 2, high: kind === "prop" ? 4 : 3 }[preset],
});

export function QualityPicker({
  kind,
  limits,
  value,
  rough,
  usual,
  onChange,
}: {
  kind: MeshKind;
  limits: [number, number];
  value: Quality;
  /** Whether the mesh model has the mode Draft needs. */
  rough: boolean;
  usual: (quality: MeshQuality) => number | undefined;
  onChange: (value: Quality) => void;
}) {
  const budget = useId();
  const [preset, setPreset] = useState<Preset>("standard");
  const seconds = usual(value.quality);
  return (
    <div className="flex flex-col gap-1.5">
      <Segments
        label="Quality"
        items={[
          { value: "draft", label: "Draft", disabled: !rough },
          { value: "standard", label: "Standard" },
          { value: "high", label: "High" },
        ]}
        value={preset}
        onChange={(next) => {
          setPreset(next);
          onChange(qualityPreset(next, kind, limits[0]));
        }}
      />
      <InputGroup>
        <InputGroupAddon>
          <label htmlFor={budget}>Triangle budget</label>
        </InputGroupAddon>
        <InputGroupInput
          id={budget}
          type="number"
          required
          min={limits[0]}
          max={limits[1]}
          value={value.triangles || ""}
          onChange={(event) => onChange({ ...value, triangles: Number(event.target.value) })}
        />
      </InputGroup>
      <p className="text-xs text-muted-foreground tabular-nums">
        {meaning[preset]}
        {seconds !== undefined && ` Takes about ${elapsed(0, seconds * 1000)}.`}
      </p>
    </div>
  );
}
