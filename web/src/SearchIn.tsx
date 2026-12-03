import { SHOWCASE } from "@/api";
import { Select, SelectItem, SelectValue } from "@/components/ui/select";
import { AnchoredSelectContent, FixedSelectTrigger } from "@/components/variants/select";

const fields = [
  { value: "name", label: "Name" },
  { value: "caption", label: "Description" },
  { value: "tags", label: "Tags" },
  { value: "source", label: "Pack and details" },
  ...(SHOWCASE ? [] : [{ value: "meaning", label: "Similar meaning" }]),
];
const words = fields.filter((field) => field.value !== "meaning").map((field) => field.value);
/** Where words are searched until something else is chosen: every text, without similar-meaning matches. */
export const DEFAULT_IN = words.join(",");

function summary(chosen: string[]) {
  const text = words.every((field) => chosen.includes(field))
    ? "All text"
    : fields
        .filter((field) => field.value !== "meaning" && chosen.includes(field.value))
        .map((field) => field.label)
        .join(", ");
  if (!chosen.includes("meaning")) return text;
  return text ? `${text} + meaning` : "Meaning only";
}

/** Which parts of an asset the search looks in, as a comma-separated list. */
export function SearchIn({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const chosen = value.split(",");
  const label = summary(chosen);
  return (
    <Select
      multiple
      items={fields}
      value={chosen}
      onValueChange={(next) =>
        next.length > 0 &&
        onChange(
          fields
            .filter((f) => next.includes(f.value))
            .map((f) => f.value)
            .join(","),
        )
      }
    >
      <FixedSelectTrigger aria-label="Search in" className="w-36" title={label}>
        <SelectValue>{label}</SelectValue>
      </FixedSelectTrigger>
      <AnchoredSelectContent>
        {fields.map((field) => (
          <SelectItem key={field.value} value={field.value}>
            {field.label}
          </SelectItem>
        ))}
      </AnchoredSelectContent>
    </Select>
  );
}
