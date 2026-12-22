import { useState } from "react";
import type { Asset, GenerationInput, MeshKind } from "@/api";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DirectionBar } from "@/DirectionBar";
import { type Library, loadLibrary, saveLibrary } from "@/direction";
import { GenerateMesh } from "@/GenerateMesh";
import { GenerateMotion } from "@/GenerateMotion";
import { GenerateSound } from "@/GenerateSound";
import type { useMeshJobs } from "@/mesh-jobs";
import type { useSoundJobs } from "@/sound-jobs";

export type GeneratePlace = {
  tab: "prop" | "character" | "motion" | "sound";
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
  meshes,
  sounds,
  onOpen,
  onBrowse,
  onChange,
}: {
  visible: boolean;
  place: GeneratePlace;
  onPlace: (change: Partial<GeneratePlace>) => void;
  meshes: ReturnType<typeof useMeshJobs>;
  /** Without them the sound tab hasn't been opened yet. */
  sounds?: ReturnType<typeof useSoundJobs>;
  onOpen: (asset: Asset) => void;
  onBrowse: (pack: string, kind: string) => void;
  onChange: () => void;
}) {
  const { tab, asset } = place;
  // Motion and Sound keep the last mesh form mounted.
  const [kind, setKind] = useState<MeshKind>("prop");
  if ((tab === "prop" || tab === "character") && tab !== kind) setKind(tab);
  const [library, setLibrary] = useState<Library>(loadLibrary);
  const changeLibrary = (next: Library) => {
    saveLibrary(next);
    setLibrary(next);
  };
  return (
    <main hidden={!visible} className="mx-auto w-full max-w-screen-2xl flex-1 p-4">
      <Tabs value={tab} onValueChange={(next) => onPlace({ tab: next as GeneratePlace["tab"] })}>
        <div
          className={asset ? "hidden" : "mb-4 flex flex-wrap items-center justify-between gap-3"}
        >
          <TabsList aria-label="What to generate">
            <TabsTrigger value="prop">Prop</TabsTrigger>
            <TabsTrigger value="character">Character</TabsTrigger>
            <TabsTrigger value="motion">Motion</TabsTrigger>
            <TabsTrigger value="sound">Sound</TabsTrigger>
          </TabsList>
          <DirectionBar library={library} onChange={changeLibrary} />
        </div>
        <TabsContent value={kind} keepMounted>
          <GenerateMesh
            kind={kind}
            visible={visible}
            asset={asset}
            onAsset={(id) => onPlace({ asset: id })}
            library={library}
            onUpdateLibrary={changeLibrary}
            meshes={meshes}
            onOpen={onOpen}
          />
        </TabsContent>
        <TabsContent value="motion" keepMounted>
          <GenerateMotion
            library={library}
            onUpdateLibrary={changeLibrary}
            meshes={meshes}
            visible={visible && tab === "motion"}
            chosen={place.motion}
            onChoose={(motion) => onPlace({ motion })}
            onOpen={onOpen}
            onChange={onChange}
          />
        </TabsContent>
        <TabsContent value="sound" keepMounted>
          {sounds && (
            <GenerateSound
              key={place.sound?.askedAt}
              sounds={sounds}
              initial={place.sound ?? {}}
              library={library}
              onUpdateLibrary={changeLibrary}
              waiting={meshes.state?.jobs.some((job) => !job.endedAt) ?? false}
              onBrowse={onBrowse}
              onChange={onChange}
            />
          )}
        </TabsContent>
      </Tabs>
    </main>
  );
}
