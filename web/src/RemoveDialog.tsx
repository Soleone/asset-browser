import { useEffect, useState } from "react";
import { type Asset, type Removal, planRemoval, removeFromProject } from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AnchoredDialogContent } from "@/components/variants/dialog";

const size = (bytes: number) =>
  bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;
const countOf = (files: number) => `${files.toLocaleString()} ${files === 1 ? "file" : "files"}`;

/** Shows which files would leave a project with some assets and what still uses them, and moves them out on confirm. */
export function RemoveDialog({
  assets,
  project,
  onClose,
  onRemoved,
}: {
  assets: Asset[];
  project: string;
  onClose: () => void;
  onRemoved: (removed: { id: string; files: number }) => void;
}) {
  const [withUsers, setWithUsers] = useState(false);
  const [plan, setPlan] = useState<Removal>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Raised to look again, such as after closing Unreal.
  const [checks, setChecks] = useState(0);
  useEffect(() => {
    let current = true;
    planRemoval({ project, assets, withUsers }).then(
      (found) => {
        if (!current) return;
        setPlan(found);
        setError("");
      },
      (failed: Error) => current && setError(failed.message),
    );
    return () => {
      current = false;
    };
  }, [project, assets, withUsers, checks]);
  const look = (again: boolean) => {
    setPlan(undefined);
    setError("");
    setWithUsers(again);
    setChecks(checks + 1);
  };
  const blocked = !plan || plan.files.length === 0 || plan.blockers.length > 0;
  const remove = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      onRemoved(await removeFromProject({ project, assets, withUsers, files: plan.files }));
    } catch (failed) {
      setError((failed as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => open || busy || onClose()}>
      <AnchoredDialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="break-all">
            Remove {assets.length === 1 ? assets[0].name : `${assets.length} assets`} from {project}
          </DialogTitle>
          <DialogDescription>
            The files move to Saved/AssetBrowserRemoved in the project, so you can undo it.
            Materials and textures nothing else uses go along.
          </DialogDescription>
        </DialogHeader>
        {!plan && !error && (
          <p className="text-muted-foreground">
            Checking what uses {assets.length === 1 ? "it" : "them"}…
          </p>
        )}
        {error && <p className="text-destructive">{error}</p>}
        {plan && (
          <div className="flex flex-col gap-3">
            {plan.blockers.map((blocker) => (
              <p key={blocker} className="text-destructive">
                {blocker}
              </p>
            ))}
            {plan.stays.length > 0 && (
              <div>
                <p className="text-destructive">
                  {assets.length === 1
                    ? "Still used by"
                    : `${plan.stays.length.toLocaleString()} still in use, ${plan.stays.length === 1 ? "stays" : "stay"} in the project`}
                </p>
                <FileList
                  files={
                    assets.length === 1
                      ? plan.stays.flatMap(({ usedBy }) => usedBy)
                      : plan.stays.map(({ name, usedBy }) => `${name}: ${usedBy.join(", ")}`)
                  }
                />
              </div>
            )}
            {(plan.packsHold || withUsers) && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={withUsers} onCheckedChange={look} />
                Also remove the pack files that use {assets.length === 1 ? "it" : "them"}
              </label>
            )}
            {plan.files.length > 0 && (
              <div>
                <p className="font-medium">
                  {countOf(plan.files.length)} ({size(plan.bytes)})
                </p>
                <FileList files={plan.files} />
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          {error || plan?.blockers.length ? (
            <Button disabled={busy} onClick={() => look(withUsers)}>
              Check again
            </Button>
          ) : (
            <Button variant="destructive" disabled={blocked || busy} onClick={() => void remove()}>
              {plan && !blocked ? `Remove ${countOf(plan.files.length)}` : "Remove"}
            </Button>
          )}
        </DialogFooter>
      </AnchoredDialogContent>
    </Dialog>
  );
}

function FileList({ files }: { files: string[] }) {
  return (
    <ul className="max-h-40 overflow-y-auto text-xs break-all text-muted-foreground">
      {files.map((file) => (
        <li key={file}>{file}</li>
      ))}
    </ul>
  );
}
