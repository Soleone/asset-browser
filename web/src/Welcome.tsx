import { type ReactNode, useState } from "react";
import { type MeshSnapshot, changeFolders, startImport } from "@/api";
import { AgentChoice } from "@/AgentChoice";
import { Button } from "@/components/ui/button";
import { FolderButton, Looking, SettingList, SettingRow, SetupProblem } from "@/SettingRows";
import { UnrealSetup, unrealSettings } from "@/UnrealSetup";
import { useSetup } from "@/setup";
import chair from "./setup-pictures/chair.webp";
import griffin from "./setup-pictures/griffin.webp";
import knight from "./setup-pictures/knight.webp";
import lantern from "./setup-pictures/lantern.webp";
import lizard from "./setup-pictures/lizard.webp";
import ranger from "./setup-pictures/ranger.webp";

/** What Browse shows while there is nothing to browse: bringing in assets or making new ones, and the steps to the first. */
export function Welcome({
  meshes,
  onGenerate,
  onImporting,
}: {
  meshes: MeshSnapshot | null;
  onGenerate: () => void;
  onImporting: () => void;
}) {
  const setup = useSetup();
  const [step, setStep] = useState<"start" | "fab" | "folder" | "agent">("start");
  const [from, setFrom] = useState<"fab" | "folder">("folder");
  const [folders, setFolders] = useState<string[]>([]);
  const { computer, error, saving, save, attempt } = setup;
  const bringIn = (source: "fab" | "folder") => {
    setFrom(source);
    setStep(source);
  };

  if (step === "start") {
    const unreal = computer?.unreal[0];
    const ready = meshes && !meshes.setup && meshes.models.mesh.some(({ installed }) => installed);
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 py-8">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold">What would you like to do first?</h1>
          <p className="text-muted-foreground">You can do the other one any time.</p>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <Path
            pictures={[chair, lantern, knight]}
            title="Bring in your assets"
            status={
              !computer ? (
                <Looking>Looking for Unreal Engine</Looking>
              ) : unreal ? (
                `Unreal Engine ${unreal.version ?? ""} found`
              ) : (
                "No Unreal Engine found. Folders work without it."
              )
            }
            actions={
              <>
                {unreal && <Button onClick={() => bringIn("fab")}>Connect my Fab library</Button>}
                <Button
                  variant={computer && !unreal ? "default" : "outline"}
                  onClick={() => bringIn("folder")}
                >
                  Add a folder
                </Button>
              </>
            }
          >
            See, search and preview what you already own, from Fab or from any folder on this
            computer, and add it to a project.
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
            Describe a prop, a character, a creature, a motion or a sound. It is made on this
            computer and comes out ready for a game.
          </Path>
        </div>
        <SetupProblem>{error}</SetupProblem>
      </div>
    );
  }

  if (step === "agent")
    return (
      <Step
        title="Who should describe your assets?"
        note="An agent looks at the preview pictures and writes what is on them, so that searching for “rusty gate” finds it. The pictures are sent to its provider, on your own plan."
        error={error}
        next="Start importing"
        disabled={saving || !setup.setup || !computer}
        onNext={() =>
          void attempt(() => startImport(from === "fab")).then((started) => {
            if (started) onImporting();
          })
        }
        onBack={() => setStep(from)}
      >
        <AgentChoice setup={setup} />
      </Step>
    );

  if (step === "fab")
    return (
      <Step
        title="Connect your Fab library"
        error={error}
        next="Next"
        disabled={saving || !setup.setup || !computer?.unreal.length}
        onNext={() =>
          void save(unrealSettings(setup.setup!.settings, computer!)).then((saved) => {
            if (saved) setStep("agent");
          })
        }
        onBack={() => setStep("start")}
      >
        <UnrealSetup setup={setup} />
        <SettingList>
          <SettingRow title="Sign in to Fab once">
            Open Unreal, choose Fab in the Window menu and sign in there. This app uses that sign-in
            and never sees your password.
          </SettingRow>
        </SettingList>
        <p className="text-sm text-muted-foreground">
          Unreal opens by itself while importing. Packs are downloaded one at a time, and only their
          previews stay.
        </p>
      </Step>
    );

  return (
    <Step
      title="Add a folder"
      note="With sounds, pictures or GLB models in it. Each folder inside becomes a pack. The files stay where they are and are never changed."
      error={error}
      next="Next"
      disabled={saving || !folders.length}
      onNext={() => setStep("agent")}
      onBack={() => setStep("start")}
    >
      <FolderList folders={folders} onChange={setFolders} attempt={attempt} />
    </Step>
  );
}

/** The folders from outside Fab that import brings in. */
export function FolderList({
  folders,
  onChange,
  attempt,
}: {
  folders: string[];
  onChange: (folders: string[]) => void;
  attempt: (action: () => Promise<unknown>) => Promise<boolean>;
}) {
  const change = (what: { add: string } | { remove: string }) =>
    void attempt(async () => onChange((await changeFolders(what)).folders.map(({ path }) => path)));
  return (
    <>
      {folders.length > 0 && (
        <SettingList>
          {folders.map((path) => (
            <SettingRow
              key={path}
              title={path}
              action={
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Remove ${path}`}
                  onClick={() => change({ remove: path })}
                >
                  Remove
                </Button>
              }
            />
          ))}
        </SettingList>
      )}
      <div className="flex">
        <FolderButton
          label={folders.length ? "Choose another folder" : "Choose a folder"}
          name="Folder with assets"
          onPick={(path) => change({ add: path })}
        />
      </div>
    </>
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

function Step({
  title,
  note,
  error,
  next,
  disabled,
  onNext,
  onBack,
  children,
}: {
  title: string;
  note?: string;
  error: string;
  next: string;
  disabled: boolean;
  onNext: () => void;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 py-8">
      <h1 className="text-2xl font-semibold">{title}</h1>
      {note && <p className="text-muted-foreground">{note}</p>}
      {children}
      <SetupProblem>{error}</SetupProblem>
      <div className="flex gap-2">
        <Button disabled={disabled} onClick={onNext}>
          {next}
        </Button>
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}
