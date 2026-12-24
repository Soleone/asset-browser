import type { Computer, Settings } from "@/api";
import { FilterSelect } from "@/FilterSelect";
import { FolderButton, Looking, SettingList, SettingRow } from "@/SettingRows";
import { type UseSetup, gigabytes } from "@/setup";

const freeOn = (computer: Computer, folder: string) =>
  computer.drives
    .filter(({ path }) => folder.toLowerCase().startsWith(path.toLowerCase()))
    .toSorted((a, b) => b.path.length - a.path.length)[0]?.free;

/** What reading a Fab library and adding assets to a project need. Without a choice it shows what would be used. */
export const unrealSettings = (settings: Settings, computer: Computer) => ({
  unrealExe: settings.unrealExe ?? computer.unreal[0]?.path,
  cache: settings.cache ?? computer.suggested.cache,
  scratch: settings.scratch ?? computer.suggested.scratch,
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
  const { unrealExe, cache, scratch } = unrealSettings(settings, computer);
  const editors = computer.unreal.map(({ path, version }) => ({
    value: path,
    label: version ? `Unreal ${version}` : path,
  }));
  if (unrealExe && !editors.some(({ value }) => value === unrealExe))
    editors.push({ value: unrealExe, label: "Another one" });
  const folder = (key: "cache" | "scratch", title: string, path: string, note: string) => (
    <SettingRow
      title={title}
      action={
        <FolderButton
          name={title}
          disabled={saving}
          onPick={(next) => void save({ [key]: next })}
        />
      }
    >
      <p>{path}</p>
      <p>
        {note}
        {freeOn(computer, path) !== undefined && ` ${gigabytes(freeOn(computer, path)!)} free.`}
      </p>
    </SettingRow>
  );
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
      {folder("cache", "Fab packs", cache, "Where packs are downloaded to.")}
      {folder("scratch", "Work folder", scratch, "For temporary Unreal projects.")}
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
