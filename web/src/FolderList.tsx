import { changeFolders } from "@/api";
import { Button } from "@/components/ui/button";
import { FolderButton, SettingList, SettingRow } from "@/SettingRows";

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
