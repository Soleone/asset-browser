import { type ReactNode, useEffect, useState } from "react";
import {
  type MeshSnapshot,
  type QueuePack,
  changeFolders,
  loadImportQueue,
  startImport,
  stopImport,
} from "@/api";
import { Button } from "@/components/ui/button";
import { headline } from "@/ImportStatus";
import { type ImportFeed, importing } from "@/import-job";
import { FolderButton, Looking, SetupProblem } from "@/SettingRows";
import { FreeSpace, unrealSettings } from "@/UnrealSetup";
import { useSetup } from "@/setup";
import chair from "./setup-pictures/chair.webp";
import griffin from "./setup-pictures/griffin.webp";
import knight from "./setup-pictures/knight.webp";
import lantern from "./setup-pictures/lantern.webp";
import lizard from "./setup-pictures/lizard.webp";
import ranger from "./setup-pictures/ranger.webp";

/** What Browse shows while there is nothing to browse. Each way in starts at once and shows its progress here. */
export function Welcome({
  meshes,
  feed,
  onGenerate,
  onImport,
  onUnreal,
}: {
  meshes: MeshSnapshot | null;
  feed: ImportFeed;
  onGenerate: () => void;
  onImport: () => void;
  /** Opens the settings for Unreal and Fab. */
  onUnreal: () => void;
}) {
  const setup = useSetup();
  const { computer, error, saving, save, attempt } = setup;
  const [picked, setPicked] = useState<string>();
  const [packs, setPacks] = useState<QueuePack[]>([]);
  const { job, canStage } = feed;
  const running = importing(feed);
  useEffect(() => {
    if (canStage && !running) void loadImportQueue().then((queue) => setPacks(queue.packs));
  }, [canStage, running]);

  const unreal = computer?.unreal[0];
  const storage = picked ?? computer?.suggested.storage;
  const ready = meshes && !meshes.setup && meshes.models.mesh.some(({ installed }) => installed);
  const waiting = packs.filter(({ phase }) => phase !== "unsupported").length;
  const list = () => attempt(() => startImport({ list: true }));
  const connect = async () => {
    const found = unrealSettings(setup.setup!, computer!);
    if (await save(picked ? { ...found, storage: picked } : found)) await list();
  };
  const [title, meta] = headline(job, job?.updatedAt ?? job?.startedAt ?? 0);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">Your library is empty</h1>
        <p className="text-muted-foreground">Start with either one. The other stays available.</p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Path
          pictures={[chair, lantern, knight]}
          title="Bring in your assets"
          status={
            running ? (
              <div role="status">
                <Looking>{title}</Looking>
                <p>{meta}</p>
              </div>
            ) : job?.state === "failed" ? (
              <>
                <SetupProblem>{job.error}</SetupProblem>
                {job.listing &&
                  "Not signed in to Fab yet? Open Unreal, choose Fab in the Window menu, sign in and try again."}
              </>
            ) : canStage ? (
              waiting ? (
                `${waiting.toLocaleString()} packs found on Fab. Nothing is downloaded until you choose.`
              ) : (
                "Fab is connected."
              )
            ) : !computer ? (
              <Looking>Looking for Unreal Engine</Looking>
            ) : unreal ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="wrap-anywhere">
                  Unreal Engine {unreal.version} found. Downloads go to {storage}.{" "}
                  <FreeSpace computer={computer} folder={storage!} />
                </p>
                <FolderButton name="Storage folder" disabled={saving} onPick={setPicked} />
              </div>
            ) : (
              "No Unreal Engine found, which Fab needs. Folders work without it."
            )
          }
          actions={
            running ? (
              <>
                <Button variant="outline" onClick={onImport}>
                  Show details
                </Button>
                <Button
                  variant="ghost"
                  disabled={job?.state === "stopping"}
                  onClick={() => void attempt(stopImport)}
                >
                  Stop
                </Button>
              </>
            ) : (
              <>
                {canStage && waiting > 0 && <Button onClick={onImport}>Choose packs</Button>}
                {canStage && !waiting && (
                  <Button disabled={saving} onClick={() => void list()}>
                    Look through my Fab library
                  </Button>
                )}
                {!canStage && unreal && (
                  <Button disabled={saving || !setup.setup} onClick={() => void connect()}>
                    Connect my Fab library
                  </Button>
                )}
                {!canStage && computer && !unreal && (
                  <Button variant="outline" onClick={onUnreal}>
                    Choose Unreal
                  </Button>
                )}
                <FolderButton
                  size="default"
                  label="Add a folder"
                  name="Folder with assets"
                  disabled={saving}
                  onPick={(add) =>
                    void attempt(async () => {
                      await changeFolders({ add });
                      await startImport({});
                    })
                  }
                />
              </>
            )
          }
        >
          See, search and preview what you already own, from Fab or from a folder of sounds,
          pictures and GLB models. Files in a folder stay where they are.
        </Path>
        <Path
          pictures={[griffin, ranger, lizard]}
          title="Make something new"
          status={
            !computer ? (
              <Looking>Looking at the graphics card</Looking>
            ) : computer.card ? (
              `${computer.card.name}, ${computer.card.gigabytes} GB`
            ) : (
              "No NVIDIA graphics card found"
            )
          }
          actions={<Button onClick={onGenerate}>{ready ? "Start" : "Set it up"}</Button>}
        >
          Describe a prop, a character, a creature, a motion or a sound. It is made on this computer
          and comes out ready for a game.
        </Path>
      </div>
      <SetupProblem>{error}</SetupProblem>
    </div>
  );
}

function Path({
  pictures,
  title,
  status,
  actions,
  children,
}: {
  pictures: string[];
  title: string;
  status: ReactNode;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col overflow-hidden rounded-xl border bg-card text-card-foreground">
      <div className="grid grid-cols-3 gap-px bg-border">
        {pictures.map((picture) => (
          <img key={picture} src={picture} alt="" className="aspect-square w-full object-cover" />
        ))}
      </div>
      <div className="flex flex-1 flex-col gap-3 p-5">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-muted-foreground">{children}</p>
        <div className="text-sm text-muted-foreground">{status}</div>
        <div className="mt-auto flex flex-wrap gap-2 pt-2">{actions}</div>
      </div>
    </section>
  );
}
