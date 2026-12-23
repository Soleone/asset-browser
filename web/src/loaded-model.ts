import type { LoadedState, MeshSnapshot } from "@/api";
import { elapsed } from "@/FetchActivity";

export const SOUND_MODEL = "audio";

type Snapshot = Pick<MeshSnapshot, "models" | "loaded">;

/** Every model that runs on this machine, with what it makes. */
export function localModels({ models, loaded }: Snapshot) {
  const kinds = { image: "Pictures", mesh: "Meshes", motion: "Motion" } as const;
  return [
    ...(["image", "mesh", "motion"] as const).flatMap((type) =>
      models[type]
        .filter(({ id, on }) => (on && id !== "openai") || id === loaded.model?.id)
        .map(({ id, label }) => ({ id, label, makes: kinds[type] })),
    ),
    ...(loaded.sound ? [{ id: SOUND_MODEL, label: "Stable Audio 3", makes: "Sounds" }] : []),
  ];
}

export const modelLabel = (state: Snapshot, id: string) =>
  localModels(state).find((model) => model.id === id)?.label ??
  Object.values(state.models)
    .flat()
    .find((model) => model.id === id)?.label ??
  id;

/** How long a model took to load last time, or nothing before its first. */
export const usualLoad = ({ loadSeconds }: LoadedState, id: string) =>
  loadSeconds[id] === undefined ? undefined : `about ${elapsed(0, loadSeconds[id] * 1000)}`;

/** What a new job has to wait for before its model works on it. */
export function startNote(state: Snapshot, id: string) {
  const { model, working, order, grouped } = state.loaded;
  const label = modelLabel(state, id);
  const time = usualLoad(state.loaded, id);
  const loads = `loads ${label}${time ? `, ${time}` : ""}`;
  const isLoaded = model?.id === id && model.state !== "unloading";
  if (!working && !order.length)
    return isLoaded && model.state === "ready"
      ? `${label} is loaded, so this starts right away.`
      : isLoaded
        ? `Starts once ${label} is loaded.`
        : `First ${loads}.`;
  const joins = grouped
    ? isLoaded || order.some((job) => job.model === id)
    : (order.findLast((job) => job.model)?.model ?? model?.id) === id;
  return joins
    ? `Runs with the other ${label} jobs, without loading it again.`
    : `Waits its turn, then ${loads}.`;
}
