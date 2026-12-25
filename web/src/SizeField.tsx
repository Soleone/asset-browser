import type { MeshKind } from "@/api";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group";

const either = new Intl.ListFormat("en", { type: "disjunction" });
/** "Claude or ChatGPT", for the models that can be asked. */
export const eitherOf = (names: string[]) => either.format(names);

/** The longest side of a prop or creature, or the height of a character. Typed in centimeters, kept in meters, and null to have it estimated. */
export function SizeField({
  kind,
  value,
  made,
  estimatedBy,
  onChange,
}: {
  kind: MeshKind;
  value?: number | null;
  /** Width, depth and height of the game mesh on screen. */
  made?: number[];
  estimatedBy: string[];
  onChange: (meters: number | null) => void;
}) {
  const nobody = !estimatedBy.length;
  const needed = nobody && kind !== "character";
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium">{kind === "character" ? "Height" : "Longest side"}</span>
      <InputGroup>
        <InputGroupInput
          type="number"
          required={needed}
          min={0.1}
          max={10000}
          step="any"
          placeholder={needed ? undefined : nobody ? "180" : "Estimated"}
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
          : needed
            ? "Needed, as no agent is chosen that could estimate it."
            : nobody
              ? "Leave it empty for 180 cm."
              : `Leave it empty to have ${eitherOf(estimatedBy)} estimate it from the picture.`}
      </span>
    </label>
  );
}
