import { Slider } from "@/components/ui/slider";

/** How many heads a creature gets, folded away since most have one. */
export function HeadsField({
  counts,
  value,
  onChange,
}: {
  counts: number[];
  value: number;
  onChange: (heads: number) => void;
}) {
  // Not every count exists, so it goes on to the next one that does.
  const pick = (next: number) =>
    onChange(
      next > value
        ? counts.find((count) => count >= next)!
        : counts.findLast((count) => count <= next)!,
    );
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">
        More options
        {value > 1 && <span className="font-normal text-muted-foreground"> · {value} heads</span>}
      </summary>
      <div className="mt-3 flex flex-col gap-1.5">
        <div className="flex items-center gap-3">
          <span id="heads-label">Heads</span>
          <Slider
            aria-labelledby="heads-label"
            className="max-w-40 flex-1"
            min={counts[0]}
            max={counts.at(-1)}
            value={[value]}
            onValueChange={(next) => pick([next].flat()[0])}
          />
          <span className="tabular-nums">{value}</span>
        </div>
        {value > 1 && (
          <span className="text-xs text-muted-foreground">
            The picture shows one. The others are copied from it, and each moves by itself.
          </span>
        )}
      </div>
    </details>
  );
}
