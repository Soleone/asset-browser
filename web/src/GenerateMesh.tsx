import { useState } from "react";
import { type Asset, type MeshKind, setMeshModel } from "@/api";
import { AssetComposer } from "@/AssetComposer";
import { AssetGrid } from "@/AssetGrid";
import { AssetPage } from "@/AssetPage";
import type { Brief, Layer, Library } from "@/direction";
import { type useMeshJobs, activeMesh } from "@/mesh-jobs";
import { ModelControl } from "@/ModelControl";
import { ModelsDialog } from "@/ModelsDialog";

const guide = "https://github.com/Soleone/asset-browser/blob/main/mesh/README.md";

/** Describe an asset on the left; every asset made so far on the right. An open one takes the whole page. */
export function GenerateMesh({
  kind,
  visible,
  asset,
  onAsset,
  library,
  onSaveBrief,
  meshes: { state, error: offline, refresh },
  onOpen,
  onAddToProject,
}: {
  kind: MeshKind;
  visible: boolean;
  asset?: string;
  onAsset: (id?: string) => void;
  library: Library;
  onSaveBrief: (layer: Layer, draft: Brief) => Promise<void>;
  meshes: ReturnType<typeof useMeshJobs>;
  onOpen: (asset: Asset) => void;
  onAddToProject: (asset: { pack: string; path: string }, label: string) => void;
}) {
  const [error, setError] = useState("");
  if (!state) return offline && <p role="alert">{offline}</p>;
  if (state.setup) {
    return (
      <p className="max-w-prose text-sm">
        {state.setup}{" "}
        <a href={guide} target="_blank" rel="noreferrer" className="underline underline-offset-4">
          Setup guide
        </a>
      </p>
    );
  }
  const draft = state.drafts.find(({ id }) => id === asset);
  if (draft)
    return (
      <AssetPage
        key={draft.id}
        draft={draft}
        state={state}
        refresh={refresh}
        visible={visible}
        onClose={() => onAsset()}
        onPart={onAsset}
        onOpen={onOpen}
        onAddToProject={onAddToProject}
      />
    );
  const problem = error || offline;
  const busy = state.jobs.some(activeMesh);
  const model = state.models.mesh.find(({ id }) => id === state.loadedModel)?.label ?? "TRELLIS.2";
  return (
    <div className="grid items-start gap-8 lg:grid-cols-[24rem_minmax(0,1fr)]">
      <AssetComposer
        key={kind}
        kind={kind}
        library={library}
        onSaveBrief={onSaveBrief}
        state={state}
        onCreated={() => void refresh()}
      />
      <section aria-label="Assets" className="flex min-w-0 flex-col gap-4">
        {problem && (
          <p role="alert" className="wrap-anywhere text-sm text-destructive">
            {problem}
          </p>
        )}
        <AssetGrid key={kind} kind={kind} state={state} onOpen={onAsset} onError={setError}>
          <div className="flex flex-wrap items-center gap-2">
            <ModelControl
              name={model}
              state={state.model}
              note={
                state.model === "ready" && !busy
                  ? `Unloads after ${state.idleMinutes} idle minutes`
                  : undefined
              }
              disabled={busy}
              onChange={(load) =>
                void setMeshModel(load).then(refresh, (failure: Error) => setError(failure.message))
              }
            />
            <ModelsDialog models={state.models} move={state.move} refresh={refresh} />
          </div>
        </AssetGrid>
      </section>
    </div>
  );
}
