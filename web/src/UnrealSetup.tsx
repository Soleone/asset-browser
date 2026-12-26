import type { Computer, SettingChanges, Setup } from "@/api";
import { FilterSelect } from "@/FilterSelect";
import { Button } from "@/components/ui/button";
import { FolderButton, Looking, SettingList, SettingRow } from "@/SettingRows";
import { type UseSetup, gigabytes } from "@/setup";

/** How much room the drive of a folder has. */
export function FreeSpace({ computer, folder }: { computer: Computer; folder: string }) {
  const drive = computer.drives
    .filter(({ path }) => folder.toLowerCase().startsWith(path.toLowerCase()))
    .toSorted((a, b) => b.path.length - a.path.length)[0];
  return drive && `${gigabytes(drive.free)} free.`;
}

/** What reading a Fab library and adding assets to a project still need: what was found on the computer. */
export const unrealSettings = ({ settings }: Setup, computer: Computer): SettingChanges => ({
  unrealExe: settings.unrealExe ?? computer.unreal[0]?.path,
  ...(!(settings.cache && settings.scratch) && { storage: computer.suggested.storage }),
});

export function UnrealSetup({
  setup: { setup, computer, saving, save },
  metahumans,
}: {
  setup: UseSetup;
  metahumans?: boolean;
}) {
  if (!setup || !computer) return <Looking>Looking for Unreal Engine</Looking>;
  const { settings } = setup;
  const unrealExe = settings.unrealExe ?? computer.unreal[0]?.path;
  const { cache, scratch } = settings;
  const storage = setup.storage ?? computer.suggested.storage;
  const editors = computer.unreal.map(({ path, version }) => ({
    value: path,
    label: version ? `Unreal ${version}` : path,
  }));
  if (unrealExe && !editors.some(({ value }) => value === unrealExe))
    editors.push({ value: unrealExe, label: "Another one" });
  return (
    <SettingList>
      <SettingRow
        title="Unreal Engine"
        status={unrealExe ? "ready" : "todo"}
        action={
          <div className="flex flex-wrap gap-2">
            {editors.length > 1 && (
              <FilterSelect
                label="Unreal Engine"
                items={editors}
                value={unrealExe ?? ""}
                onChange={(path) => void save({ unrealExe: path })}
              />
            )}
            <FolderButton
              label={unrealExe ? "Other…" : "Choose folder"}
              name="Unreal Engine"
              disabled={saving}
              onPick={(path) => void save({ unrealExe: path })}
            />
          </div>
        }
      >
        {unrealExe ?? "Not found. Fab and adding assets to a project need it."}
      </SettingRow>
      <SettingRow
        title="Storage"
        action={
          <FolderButton
            name="Storage folder"
            disabled={saving}
            onPick={(next) => void save({ storage: next })}
          />
        }
      >
        {cache && scratch && !setup.storage ? (
          <>
            <p>Fab packs: {cache}</p>
            <p>Unreal work: {scratch}</p>
          </>
        ) : (
          <p>
            {storage}. <FreeSpace computer={computer} folder={storage} />
          </p>
        )}
        <p>
          For packs downloaded from Fab and Unreal’s temporary projects. Kept apart from your own
          projects and from what Unreal downloads itself.
        </p>
      </SettingRow>
      {metahumans && (
        <SettingRow
          title="MetaHumans (optional)"
          action={
            <div className="flex flex-wrap gap-2">
              {settings.metahumanProject && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={() => void save({ metahumanProject: "" })}
                >
                  Use Supplydrop’s project
                </Button>
              )}
              <FolderButton
                label="Use my own project"
                name="MetaHuman project"
                disabled={saving}
                onPick={(path) => void save({ metahumanProject: path })}
              />
            </div>
          }
        >
          <div className="flex flex-col gap-2">
            <p>
              Puts a generated outfit on one of Epic’s realistic humans, with its face, hair and
              hands. Other characters don’t need any of this.
            </p>
            <ol className="list-decimal space-y-1 pl-5">
              <li>
                In the Epic Games Launcher, open Options for Unreal 5.9 and add{" "}
                <a
                  href="https://dev.epicgames.com/documentation/metahuman/getting-started-with-metahuman-creator"
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-4"
                >
                  MetaHuman Creator Core Data
                </a>
                .
              </li>
              <li>
                Export the head and body meshes of a MetaHuman from Unreal as head.fbx and body.fbx,
                into a folder named metahuman in{" "}
                {settings.meshModels ?? "the models folder you choose under Generation"}.
              </li>
              <li>In Generate, make a character with MH Garment, then press Render in Unreal.</li>
            </ol>
            <p>
              {settings.metahumanProject
                ? `Previews render in ${settings.metahumanProject}, which needs the MetaHuman Creator plugin. Their files are added to it.`
                : "Previews render in a project Supplydrop makes itself, so you don’t need to choose one."}
            </p>
          </div>
        </SettingRow>
      )}
    </SettingList>
  );
}
