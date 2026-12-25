import type { Computer, SettingChanges, Setup } from "@/api";
import { FilterSelect } from "@/FilterSelect";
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
          title="MetaHuman project"
          action={
            <FolderButton
              label={settings.metahumanProject ? "Change" : "Choose folder"}
              name="MetaHuman project"
              disabled={saving}
              onPick={(path) => void save({ metahumanProject: path })}
            />
          }
        >
          {settings.metahumanProject ??
            "Optional. An Unreal project with a MetaHuman, to put generated characters on its body."}
        </SettingRow>
      )}
    </SettingList>
  );
}
