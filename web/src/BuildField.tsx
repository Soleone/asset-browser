import { FilterSelect } from "@/FilterSelect";

/** The animal a creature is built like. */
export function BuildField({
  builds,
  value,
  onChange,
}: {
  builds: string[];
  value: string;
  onChange: (build: string) => void;
}) {
  return (
    <div className="flex flex-col items-start gap-1.5 text-sm">
      <span className="font-medium">Built like a</span>
      <FilterSelect
        label="Built like a"
        value={value}
        onChange={onChange}
        items={builds.toSorted().map((build) => ({
          value: build,
          label: build[0].toUpperCase() + build.slice(1),
        }))}
      />
      <span className="text-xs text-muted-foreground">
        Sets its body, teeth and how it moves. Pick the closest one.
      </span>
    </div>
  );
}
