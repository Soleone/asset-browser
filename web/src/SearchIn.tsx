import { SHOWCASE } from "@/api";
import { Facet } from "@/Facet";

const textFields = [
  { value: "name", label: "Name" },
  { value: "caption", label: "Description" },
  { value: "tags", label: "Tags" },
  { value: "source", label: "Pack and details" },
];
const fields = SHOWCASE
  ? textFields
  : [...textFields, { value: "meaning", label: "Similar meaning" }];
export const SEARCH_ALL = fields.map((field) => field.value).join(",");
export const DEFAULT_IN = textFields.map((field) => field.value).join(",");

export function SearchIn({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Facet
      label="Search in"
      items={fields}
      value={value === DEFAULT_IN ? "" : value}
      onChange={onChange}
    />
  );
}
