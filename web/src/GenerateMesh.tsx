import { useState } from "react";
import { type Asset, type MeshKind, SHOWCASE } from "@/api";
import { AgentDialog } from "@/AgentDialog";
import { AssetComposer } from "@/AssetComposer";
import { AssetGrid } from "@/AssetGrid";
import { AssetPage } from "@/AssetPage";
import type { Brief, Layer, Library } from "@/direction";
import type { useMeshJobs } from "@/mesh-jobs";
import { ModelsDialog } from "@/ModelsDialog";
import { SetUpModels } from "@/ModelSetup";
import { Segments } from "@/Segments";
import { SetComposer } from "@/SetComposer";
import { ReplayComposer } from "@/showcase/ReplayComposer";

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
  const [amount, setAmount] = useState<"one" | "set">("one");
  const [choosing, setChoosing] = useState(false);
  if (!state) return offline && <p role="alert">{offline}</p>;
  if (state.setup || !state.models.mesh.some(({ installed }) => installed))
    return <SetUpModels state={state} refresh={refresh} />;
  const draft = state.drafts.find(({ id }) => id === asset);
  const problem = error || offline;
  return (
    <>
      {/* Here rather than in Settings, so what was typed stays in sight. */}
      <AgentDialog open={choosing} onOpenChange={setChoosing} onChange={refresh} />
      {draft && (
        <AssetPage
          key={draft.id}
          draft={draft}
          state={state}
          refresh={refresh}
          visible={visible}
          onClose={() => onAsset()}
          onOther={onAsset}
          onOpen={onOpen}
          onAddToProject={onAddToProject}
        />
      )}
      {/* Stays while an asset is open, so what was typed or planned isn't lost. */}
      <div
        className={draft ? "hidden" : "grid items-start gap-8 lg:grid-cols-[24rem_minmax(0,1fr)]"}
      >
        {SHOWCASE ? (
          <ReplayComposer
            kind={kind}
            state={state}
            onCreated={(id) => refresh().then(() => onAsset(id))}
          />
        ) : (
          <div className="flex flex-col gap-4">
            <Segments
              label="Make"
              items={[
                { value: "one", label: "One" },
                { value: "set", label: "A set" },
              ]}
              value={amount}
              onChange={setAmount}
            />
            <div hidden={amount !== "one"}>
              <AssetComposer
                key={kind}
                kind={kind}
                library={library}
                onSaveBrief={onSaveBrief}
                state={state}
                onCreated={() => void refresh()}
                onChooseAgent={() => setChoosing(true)}
              />
            </div>
            <div hidden={amount !== "set"}>
              <SetComposer
                key={kind}
                kind={kind}
                library={library}
                state={state}
                onCreated={() => void refresh()}
                onChooseAgent={() => setChoosing(true)}
              />
            </div>
          </div>
        )}
        <section aria-label="Assets" className="flex min-w-0 flex-col gap-4">
          {problem && (
            <p role="alert" className="wrap-anywhere text-sm text-destructive">
              {problem}
            </p>
          )}
          <AssetGrid
            key={kind}
            kind={kind}
            state={state}
            onOpen={onAsset}
            onError={setError}
            refresh={refresh}
          >
            <ModelsDialog models={state.models} move={state.move} refresh={refresh} />
          </AssetGrid>
        </section>
      </div>
    </>
  );
}
