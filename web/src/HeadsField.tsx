import { Segments } from "@/Segments";

/** How many heads a creature gets. */
export function HeadsField({
  counts,
  value,
  onChange,
}: {
  counts: number[];
  value: number;
  onChange: (heads: number) => void;
}) {
  return (
    <div className="flex flex-col items-start gap-1.5 text-sm">
      <span className="font-medium">Heads</span>
      <Segments
        label="Heads"
        items={counts.map((count) => ({ value: String(count), label: String(count) }))}
        value={String(value)}
        onChange={(count) => onChange(Number(count))}
      />
      {value > 1 && (
        <span className="text-xs text-muted-foreground">
          The picture shows one. The others are copied from it, and each moves by itself.
        </span>
      )}
    </div>
  );
}
