import { useEffect, useState } from "react";
import { type Asset, type GenerationInput, type MeshKind, saveBriefs } from "@/api";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DirectionBar } from "@/DirectionBar";
import { type Library, emptyLibrary, openLibrary } from "@/direction";
import { GenerateMesh } from "@/GenerateMesh";
import { GenerateMotion } from "@/GenerateMotion";
import { GenerateSound } from "@/GenerateSound";
import type { useMeshJobs } from "@/mesh-jobs";

export type GenerateStart = {
  tab: "prop" | "character" | "motion" | "sound";
  sound?: Partial<GenerationInput>;
  /** An asset in progress to open right away. */
  asset?: string;
};

/** Takes Browse's place while open: what to make on the left, its jobs and results on the right. */
export function Generate({
  start,
  meshes,
  onOpen,
  onAddToProject,
  onBrowse,
  onChange,
}: {
  start: GenerateStart;
  meshes: ReturnType<typeof useMeshJobs>;
  onOpen: (asset: Asset) => void;
  onAddToProject: (asset: { pack: string; path: string }, label: string) => void;
  onBrowse: (pack: string, kind: string) => void;
  onChange: () => void;
}) {
  const [tab, setTab] = useState(start.tab);
  const [kind, setKind] = useState<MeshKind>(start.tab === "character" ? "character" : "prop");
  // Opening the sound tab loads its model, so it starts on the first visit. Both stay mounted to keep their forms.
  const [soundOpened, setSoundOpened] = useState(start.tab === "sound");
  const [asset, setAsset] = useState<string | null>(start.asset ?? null);
  const [library, setLibrary] = useState<Library>(emptyLibrary);
  const [problem, setProblem] = useState("");
  const fail = (error: Error) => setProblem(error.message);
  useEffect(() => void openLibrary().then(setLibrary, fail), []);
  const changeLibrary = (next: Library) => {
    setProblem("");
    setLibrary(next);
    void saveBriefs(next).then(setLibrary, (error: Error) => {
      fail(error);
      setLibrary(library);
    });
  };
  const choose = (next: GenerateStart["tab"]) => {
    localStorage.setItem("generateTab", next);
    setTab(next);
    if (next === "sound") setSoundOpened(true);
    if (next === "prop" || next === "character") setKind(next);
  };
  return (
    <main className="mx-auto w-full max-w-screen-2xl flex-1 p-4">
      <Tabs value={tab} onValueChange={(next) => choose(next as GenerateStart["tab"])}>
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
        {problem && (
          <p role="alert" className="mb-4 text-sm text-destructive">
            {problem}
          </p>
        )}
        <TabsContent value={kind} keepMounted>
          <GenerateMesh
            kind={kind}
            asset={asset}
            onAsset={setAsset}
            library={library}
            onUpdateLibrary={changeLibrary}
            meshes={meshes}
            onOpen={onOpen}
            onAddToProject={onAddToProject}
          />
        </TabsContent>
        <TabsContent value="motion" keepMounted>
          <GenerateMotion
            library={library}
            onUpdateLibrary={changeLibrary}
            meshes={meshes}
            visible={tab === "motion"}
            onOpen={onOpen}
            onChange={onChange}
          />
        </TabsContent>
        <TabsContent value="sound" keepMounted>
          {soundOpened && (
            <GenerateSound
              initial={start.sound ?? {}}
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
