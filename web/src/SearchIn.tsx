import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const fields = [
  { value: "name", label: "Name" },
  { value: "caption", label: "Description" },
  { value: "tags", label: "Tags" },
  { value: "source", label: "Pack and details" },
  { value: "meaning", label: "Similar meaning" },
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
  return (
    <Select
      multiple
      items={fields}
      value={value.split(",")}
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
      <SelectTrigger aria-label="Search in">
        <SelectValue>{(chosen: string[]) => summary(chosen)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {fields.map((field) => (
          <SelectItem key={field.value} value={field.value}>
            {field.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
