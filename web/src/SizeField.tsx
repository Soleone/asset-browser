import type { MeshKind } from "@/api";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group";

/** The longest side of a prop or creature, or the height of a character. Typed in centimeters, kept in meters, and null to have it estimated. */
export function SizeField({
  kind,
  value,
  made,
  onChange,
}: {
  kind: MeshKind;
  value?: number | null;
  /** Width, depth and height of the game mesh on screen. */
  made?: number[];
  onChange: (meters: number | null) => void;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium">{kind === "character" ? "Height" : "Longest side"}</span>
      <InputGroup>
        <InputGroupInput
          type="number"
          min={0.1}
          max={10000}
          step="any"
          placeholder="Estimated"
          value={value ? Math.round(value * 10000) / 100 : ""}
          onChange={(event) => onChange(Number(event.target.value) / 100 || null)}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText>cm</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
      <span className="text-xs text-muted-foreground tabular-nums">
        {value && made
          ? `Now ${made.join(" × ")} cm: width, depth, height.`
          : "Leave it empty to have ChatGPT estimate it from the picture."}
      </span>
    </label>
  );
}
