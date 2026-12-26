import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type MeshSnapshot,
  type SetupPlace,
  checkForUpdates,
  listFolders,
  showPlace,
  signInToHuggingFace,
} from "@/api";
import { AgentChoice } from "@/AgentChoice";
import { FeedbackDialog } from "@/FeedbackDialog";
import { FolderList } from "@/FolderList";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HuggingFace, ModelSetup } from "@/ModelSetup";
import { ModelsPanel } from "@/ModelsDialog";
import { SettingList, SettingRow, SetupProblem } from "@/SettingRows";
import { StoragePanel } from "@/StoragePanel";
import { UnrealSetup, unrealSettings } from "@/UnrealSetup";
import { type UseSetup, useSetup } from "@/setup";

const repo = "https://github.com/Soleone/supplydrop";

export type SettingsTab = "agent" | "unreal" | "generation" | "storage" | "files";

/** Everything that differs between computers and people, in place of the settings file. */
export function Settings({
  tab,
  onTab,
  meshes,
  onChange,
}: {
  tab: SettingsTab;
  onTab: (tab: SettingsTab) => void;
  meshes: { state: MeshSnapshot | null; refresh: () => Promise<void> };
  /** Settings changed, and with them what the other views can do. */
  onChange: () => void;
}) {
  const setup = useSetup();
  const seenSetup = useRef(false);
  useEffect(() => {
    if (!setup.setup) return;
    if (seenSetup.current) onChange();
    else seenSetup.current = true;
  }, [setup.setup, onChange]);
  const { state, refresh } = meshes;
  const { computer, error, attempt, look } = setup;
  const settingUp = state && (state.setup || !state.models.mesh.some(({ installed }) => installed));
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 py-8">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <Tabs value={tab} onValueChange={(next) => onTab(next as SettingsTab)}>
        <TabsList aria-label="Settings">
          <TabsTrigger value="agent">Agent</TabsTrigger>
          <TabsTrigger value="unreal">Unreal and Fab</TabsTrigger>
          <TabsTrigger value="generation">Generation</TabsTrigger>
          <TabsTrigger value="storage">Storage</TabsTrigger>
          <TabsTrigger value="files">Files</TabsTrigger>
        </TabsList>
        <SetupProblem>{error}</SetupProblem>
        <Panel value="agent">
          <p className="text-sm text-muted-foreground">
            Describes your assets, plans collections and checks what was made, on your own plan.
            Nothing is sent until you choose one. It describes while you import, or right after when
            you choose it during one. To have it describe what is here already, press Start in
            Import.
          </p>
          <AgentChoice setup={setup} />
        </Panel>
        <Panel value="unreal">
          {setup.setup?.waiting && (
            <p role="status" className="text-sm text-muted-foreground">
              Changes take effect when what is running now is done.
            </p>
          )}
          <UnrealSetup setup={setup} metahumans />
          <TurnOnUnreal setup={setup} />
        </Panel>
        <Panel value="generation">
          <SettingList>
            <SettingRow
              title={computer?.card?.name ?? "Graphics card"}
              status={computer && (computer.card ? "ready" : "todo")}
            >
              {!computer
                ? "Looking…"
                : computer.card
                  ? `${computer.card.gigabytes} GB of memory`
                  : "No NVIDIA card found. Generating needs one."}
            </SettingRow>
            {computer && !settingUp && (
              <HuggingFace
                signedIn={computer.huggingFace}
                onSignIn={(token) =>
                  attempt(async () => {
                    await signInToHuggingFace(token);
                    await look(true);
                  })
                }
              />
            )}
          </SettingList>
          {state &&
            (settingUp ? (
              <ModelSetup setup={setup} models={state.models} refresh={refresh} />
            ) : (
              <ModelsPanel models={state.models} move={state.move} refresh={refresh} />
            ))}
        </Panel>
        <Panel value="storage">
          <StoragePanel />
        </Panel>
        <Panel value="files">
          <Files setup={setup} />
        </Panel>
      </Tabs>
      <Footer setup={setup} />
    </main>
  );
}

function Panel({ value, children }: { value: string; children: ReactNode }) {
  return (
    <TabsContent value={value}>
      <div className="flex flex-col gap-4 pt-2">{children}</div>
    </TabsContent>
  );
}

/** What was found on the computer only counts once someone says so, since it makes folders and opens the editor. */
function TurnOnUnreal({ setup: { setup, computer, saving, save } }: { setup: UseSetup }) {
  if (!setup || !computer) return null;
  const { unrealExe, cache, scratch } = setup.settings;
  const found = unrealSettings(setup, computer);
  if ((unrealExe && cache && scratch) || !found.unrealExe) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <Button disabled={saving} onClick={() => void save(found)}>
        Connect Fab
      </Button>
      Importing from Fab and adding to projects is off until then.
    </div>
  );
}

const places: { place: SetupPlace; title: string; note?: string }[] = [
  { place: "made", title: "What you made" },
  { place: "catalog", title: "Catalog", note: "Previews are kept beside it." },
  { place: "settings", title: "Settings file", note: "Holds a few more settings than this page." },
  { place: "log", title: "Import log", note: "Attach it when an import goes wrong." },
];

function Files({ setup: { setup, computer, attempt } }: { setup: UseSetup }) {
  const [folders, setFolders] = useState<string[]>([]);
  useEffect(() => {
    void attempt(async () => setFolders((await listFolders()).folders.map(({ path }) => path)));
  }, [attempt]);
  if (!setup) return null;
  return (
    <>
      <SettingList>
        {places.map(({ place, title, note }) => (
          <SettingRow
            key={place}
            title={title}
            action={
              setup.desktop && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Open the folder of: ${title}`}
                  onClick={() => void attempt(() => showPlace(place))}
                >
                  Open
                </Button>
              )
            }
          >
            <p>{setup.places[place]}</p>
            {note}
          </SettingRow>
        ))}
        {computer && !computer.ffmpeg && (
          <SettingRow title="FFmpeg" status="todo">
            Sounds need it.{" "}
            <a
              href="https://ffmpeg.org/download.html"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4"
            >
              Get it
            </a>
            , make sure it is on the PATH, and start Supplydrop again.
          </SettingRow>
        )}
      </SettingList>
      <h2 className="pt-2 font-semibold">Folders with sounds, pictures and models</h2>
      <p className="text-sm text-muted-foreground">
        Import brings in what is new in them. Removing one takes its assets out of the catalog and
        leaves the files alone.
      </p>
      <FolderList folders={folders} onChange={setFolders} attempt={attempt} />
    </>
  );
}

function Footer({ setup: { setup, attempt } }: { setup: UseSetup }) {
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  if (!setup) return null;
  const source = `Supplydrop ${setup.version}${setup.desktop ? " for Windows" : ""}`;
  const link = (href: string) => <a href={href} target="_blank" rel="noreferrer" />;
  return (
    <footer className="mt-auto flex flex-wrap items-center gap-2 border-t pt-4 text-sm">
      <p className="mr-auto text-muted-foreground">Supplydrop {setup.version}</p>
      {setup.desktop ? (
        <Button variant="outline" size="sm" onClick={() => void attempt(checkForUpdates)}>
          Check for updates
        </Button>
      ) : (
        <Button variant="outline" size="sm" nativeButton={false} render={link(`${repo}/releases`)}>
          See what’s new
        </Button>
      )}
      <Button variant="outline" size="sm" onClick={() => setFeedbackOpen(true)}>
        Send feedback
      </Button>
      {feedbackOpen && <FeedbackDialog source={source} onClose={() => setFeedbackOpen(false)} />}
    </footer>
  );
}
