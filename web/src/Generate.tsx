import { useState } from "react";
import { type Asset, type GenerationInput, type MeshKind, SHOWCASE } from "@/api";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DirectionBar } from "@/DirectionBar";
import type { Brief, Layer, Library } from "@/direction";
import { GenerateMesh } from "@/GenerateMesh";
import { GenerateMotion } from "@/GenerateMotion";
import { GenerateSound } from "@/GenerateSound";
import { LoadedModel } from "@/LoadedModel";
import type { useMeshJobs } from "@/mesh-jobs";
import type { useSoundJobs } from "@/sound-jobs";

export type GeneratePlace = {
  tab: "prop" | "character" | "creature" | "motion" | "sound";
  /** An asset or motion in progress that is open. */
  asset?: string;
  motion?: string;
  /** What the sound form starts with. A new one starts the form over. */
  sound?: Partial<GenerationInput> & { askedAt: number };
};

/** Takes Browse's place while visible: what to make on the left, its jobs and results on the right. */
export function Generate({
  visible,
  place,
  onPlace,
  library,
  projectItems,
  onProject,
  onPersonas,
  onSaveBrief,
  meshes,
  sounds,
  onOpen,
  onAddToProject,
  onBrowse,
  onChange,
}: {
  visible: boolean;
  place: GeneratePlace;
  onPlace: (change: Partial<GeneratePlace>) => void;
  library: Library;
  projectItems: { value: string; label: string }[];
  onProject: (value: string) => void;
  onPersonas: (next: Library["Persona"]) => Promise<void>;
  onSaveBrief: (layer: Layer, draft: Brief) => Promise<void>;
  meshes: ReturnType<typeof useMeshJobs>;
  /** Without them the sound tab hasn't been opened yet. */
  sounds?: ReturnType<typeof useSoundJobs>;
  onOpen: (asset: Asset) => void;
  onAddToProject: (asset: { pack: string; path: string }, label: string) => void;
  onBrowse: (pack: string, kind: string) => void;
  onChange: () => void;
}) {
  const { tab, asset } = place;
  // Motion and Sound keep the last mesh form mounted.
  const [kind, setKind] = useState<MeshKind>("prop");
  if (tab !== "motion" && tab !== "sound" && tab !== kind) setKind(tab);
  return (
    <main hidden={!visible} className="mx-auto w-full max-w-screen-2xl flex-1 p-4">
      <Tabs value={tab} onValueChange={(next) => onPlace({ tab: next as GeneratePlace["tab"] })}>
        <div
          className={asset ? "hidden" : "mb-4 flex flex-wrap items-center justify-between gap-3"}
        >
          <TabsList aria-label="What to generate">
            <TabsTrigger value="prop">Prop</TabsTrigger>
            <TabsTrigger value="character">Character</TabsTrigger>
            <TabsTrigger value="creature">Creature</TabsTrigger>
            {!SHOWCASE && (
              <>
                <TabsTrigger value="motion">Motion</TabsTrigger>
                <TabsTrigger value="sound">Sound</TabsTrigger>
              </>
            )}
          </TabsList>
          {!SHOWCASE && (
            <div className="flex flex-wrap items-center gap-2">
              {meshes.state && <LoadedModel state={meshes.state} refresh={meshes.refresh} />}
              <DirectionBar
                library={library}
                projectItems={projectItems}
                onProject={onProject}
                onPersonas={onPersonas}
                onSaveBrief={onSaveBrief}
              />
            </div>
          )}
        </div>
        <TabsContent value={kind} keepMounted>
          <GenerateMesh
            kind={kind}
            visible={visible}
            asset={asset}
            onAsset={(id) => onPlace({ asset: id })}
            library={library}
            onSaveBrief={onSaveBrief}
            meshes={meshes}
            onOpen={onOpen}
            onAddToProject={onAddToProject}
          />
        </TabsContent>
        {!SHOWCASE && (
          <TabsContent value="motion" keepMounted>
            <GenerateMotion
              library={library}
              onSaveBrief={onSaveBrief}
              meshes={meshes}
              visible={visible && tab === "motion"}
              chosen={place.motion}
              onChoose={(motion) => onPlace({ motion })}
              onOpen={onOpen}
              onChange={onChange}
            />
          </TabsContent>
        )}
        <TabsContent value="sound" keepMounted>
          {sounds && (
            <GenerateSound
              key={place.sound?.askedAt}
              sounds={sounds}
              initial={place.sound ?? {}}
              library={library}
              onSaveBrief={onSaveBrief}
              meshes={meshes}
              onBrowse={onBrowse}
              onChange={onChange}
            />
          )}
        </TabsContent>
      </Tabs>
    </main>
  );
}
