import { ChevronDown, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  type LoadedChange,
  type MeshSnapshot,
  type VideoMemory,
  changeLoaded,
  loadVideoMemory,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { elapsed } from "@/FetchActivity";
import { useNow } from "@/hooks/use-now";
import { localModels, modelLabel, usualLoad } from "@/loaded-model";
import { Segments } from "@/Segments";

const keeps = [
  { value: "0", label: "No" },
  { value: "10", label: "10 min" },
  { value: "60", label: "1 hour" },
  { value: "always", label: "Always" },
];

/** Which model is in memory, from any tab of Generate. Opens to the others, how long one stays and what the GPU holds. */
export function LoadedModel({
  state,
  refresh,
}: {
  state: MeshSnapshot;
  refresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const { model, working } = state.loaded;
  const moving = model && (working || model.state !== "ready");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="outline" />}>
        {moving ? (
          <LoaderCircle className="motion-safe:animate-spin" aria-hidden />
        ) : (
          <span
            aria-hidden
            className={`size-2 rounded-full ${model ? "bg-primary" : "border border-muted-foreground"}`}
          />
        )}
        {model ? modelLabel(state, model.id) : "No model loaded"}
        {model && model.state !== "ready" && (
          <span className="font-normal text-muted-foreground">{model.state}</span>
        )}
        {model?.unloadsAt && (
          <span className="font-normal text-muted-foreground tabular-nums">
            <Left until={model.unloadsAt} />
          </span>
        )}
        <ChevronDown className="text-muted-foreground" aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-[80vh] w-96 max-w-[calc(100vw-1.5rem)] overflow-y-auto"
      >
        <PopoverTitle className="sr-only">Models</PopoverTitle>
        <div className="flex flex-col gap-4 p-1.5">
          <Models state={state} refresh={refresh} />
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Models({ state, refresh }: { state: MeshSnapshot; refresh: () => Promise<void> }) {
  const { loaded } = state;
  const { model, working, keepMinutes } = loaded;
  const [memory, setMemory] = useState<VideoMemory>();
  const [error, setError] = useState("");
  const look = useCallback(() => {
    void refresh();
    loadVideoMemory().then(setMemory, () => setMemory(undefined));
  }, [refresh]);
  useEffect(() => {
    look();
    const timer = setInterval(look, 3000);
    return () => clearInterval(timer);
  }, [look]);
  const change = (input: LoadedChange) => {
    setError("");
    // Loading answers only once it is done, so the page looks for itself meanwhile.
    void changeLoaded(input)
      .catch((problem: Error) => setError(problem.message))
      .then(look);
  };
  const busy = working || loaded.order.length > 0 || (model && model.state !== "ready");
  const label = model && modelLabel(state, model.id);
  return (
    <>
      <div className="flex min-h-10 items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">{label ?? "No model loaded"}</p>
          <p className="text-muted-foreground tabular-nums">
            {!model ? (
              "The next job loads the one it needs."
            ) : model.state === "loading" ? (
              `Loading, usually ${usualLoad(loaded, model.id) ?? "a minute or two"}`
            ) : model.state === "unloading" ? (
              "Unloading"
            ) : working ? (
              "Working"
            ) : model.unloadsAt ? (
              <>
                Unloads in <Left until={model.unloadsAt} />
              </>
            ) : (
              "Stays until you unload it or another is needed"
            )}
          </p>
        </div>
        {model && (
          <Button variant="outline" disabled={busy} onClick={() => change({ unload: true })}>
            Unload
          </Button>
        )}
      </div>
      {memory && <Memory memory={memory} label={label} />}
      <Segments
        label="Keep loaded after the last job"
        items={keeps}
        value={keepMinutes === null ? "always" : `${keepMinutes}`}
        onChange={(value) => change({ keepMinutes: value === "always" ? null : Number(value) })}
      />
      <ul aria-label="Other models" className="flex flex-col gap-2 border-t pt-3">
        {localModels(state)
          .filter(({ id }) => id !== model?.id)
          .map(({ id, label: name, makes }) => {
            const time = usualLoad(loaded, id);
            return (
              <li key={id} className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p>{name}</p>
                  <p className="text-xs text-muted-foreground">
                    {makes}
                    {time && `, loads in ${time}`}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Load ${name}`}
                  disabled={busy}
                  onClick={() => change({ load: id })}
                >
                  Load
                </Button>
              </li>
            );
          })}
      </ul>
      {error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

const gigabytes = (value: number) => `${value.toFixed(1)} GB`;

/** While a job runs its share isn't known, so then the bar only says how full the GPU is. */
function Memory({
  memory: { used, total, model },
  label,
}: {
  memory: VideoMemory;
  label?: string;
}) {
  const others = used - (model ?? 0);
  return (
    <div className="flex flex-col gap-1.5 text-xs text-muted-foreground tabular-nums">
      <svg className="h-2 w-full rounded-full bg-muted" aria-hidden>
        <rect
          className="fill-muted-foreground"
          width={`${(others / total) * 100}%`}
          height="100%"
        />
        <rect
          className="fill-primary"
          x={`${(others / total) * 100}%`}
          width={`${((model ?? 0) / total) * 100}%`}
          height="100%"
        />
      </svg>
      <p className="flex flex-wrap justify-between gap-x-3">
        <span>
          {model === undefined
            ? `${gigabytes(used)} of video memory in use`
            : `${label} ${gigabytes(model)}, other apps ${gigabytes(others)}`}
        </span>
        <span>{gigabytes(total - used)} free</span>
      </p>
    </div>
  );
}

function Left({ until }: { until: number }) {
  return elapsed(useNow(), until);
}
