import { LoaderCircle } from "lucide-react";
import type { ModelState } from "@/api";
import { Button } from "@/components/ui/button";

const states: Record<ModelState, string> = {
  off: "not loaded",
  loading: "loading…",
  ready: "loaded",
  unloading: "unloading…",
};

/** Says whether a model is in memory, and loads or unloads it. */
export function ModelControl({
  name,
  state,
  note,
  disabled,
  onChange,
}: {
  name: string;
  state: ModelState;
  note?: string;
  disabled: boolean;
  onChange: (load: boolean) => void;
}) {
  const changing = state === "loading" || state === "unloading";
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <p role="status" className="flex items-center gap-2">
        {changing ? (
          <LoaderCircle className="size-3.5 motion-safe:animate-spin" aria-hidden />
        ) : (
          <span
            aria-hidden
            className={`mx-0.75 size-2 rounded-full ${state === "ready" ? "bg-primary" : "border border-muted-foreground"}`}
          />
        )}
        {name} {states[state]}
      </p>
      {note && <p className="text-muted-foreground">{note}</p>}
      {!changing && (
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => onChange(state === "off")}
        >
          {state === "off" ? "Load" : "Unload"}
        </Button>
      )}
    </div>
  );
}
