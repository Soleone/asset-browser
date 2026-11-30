import type { Asset, StepState } from "@/api";
import { Tip } from "@/Tip";

export const stepNames: Record<string, string> = {
  render: "Rendered",
  label: "Described from its picture",
  embed: "Searchable by meaning",
  similar: "Compared by sound",
  listen: "Captioned from its audio",
};
const waiting: Partial<Record<StepState, string>> = { missing: "not yet", stale: "to redo" };

const applicable = (asset: Asset) =>
  Object.entries(asset.steps).filter(([, step]) => step.state !== "none");

// Done is filled green, failed red, and a step still to run is an empty ring.
const dot = (state: StepState) =>
  `inline-block size-2 shrink-0 rounded-full ${state === "done" ? "bg-success" : state === "failed" ? "bg-destructive" : "border border-muted-foreground"}`;

/** One dot for all of an asset's import steps: green when all are done, red when one failed. */
export function StepDot({ asset, className = "" }: { asset: Asset; className?: string }) {
  const states = applicable(asset).map(([, step]) => step.state);
  if (!states.length) return null;
  const [state, label]: [StepState, string] = states.includes("failed")
    ? ["failed", "An import step failed"]
    : states.every((s) => s === "done")
      ? ["done", "Imported"]
      : ["missing", "Import not finished"];
  return <span role="img" aria-label={label} className={`${dot(state)} ${className}`} />;
}

/** Each import step that applies to the asset, and how far it got. */
export function StepList({ asset }: { asset: Asset }) {
  const shown = applicable(asset);
  if (!shown.length) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-xs">
      {shown.map(([step, { state, error }]) => {
        const row = (
          <span className="flex items-center gap-1.5">
            <span className={dot(state)} />
            {stepNames[step] ?? step}
            {state !== "done" && (
              <span className="text-muted-foreground">{waiting[state] ?? state}</span>
            )}
          </span>
        );
        return (
          <li key={step} className="self-start">
            {state === "failed" && error ? <Tip label={error}>{row}</Tip> : row}
          </li>
        );
      })}
    </ul>
  );
}
