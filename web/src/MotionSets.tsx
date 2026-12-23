import { FolderPlus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { type Asset, type MotionSet, loadMotionSets, saveMotionSet } from "@/api";
import { type Chosen, clipUrl, openSet } from "@/clips";
import { FilterSelect } from "@/FilterSelect";
import { IconButton } from "@/Tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const NONE = "";

/** Saves the chosen clips under a name, and opens saved ones on any character they fit. */
export function MotionSets({
  clips,
  chosen,
  onChoose,
  project,
  onAddToProject,
}: {
  clips: Asset[];
  chosen: Chosen;
  onChoose: (chosen: Chosen) => void;
  project: string;
  onAddToProject: (set: string) => void;
}) {
  const [sets, setSets] = useState<MotionSet[]>([]);
  const [opened, setOpened] = useState(NONE);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const run = async (request: Promise<{ sets: MotionSet[] }>, name: string) => {
    setError("");
    try {
      setSets((await request).sets);
      setOpened(name);
    } catch (failed) {
      setError((failed as Error).message);
    }
  };
  useEffect(() => {
    loadMotionSets().then(
      ({ sets }) => setSets(sets),
      (failed: Error) => setError(failed.message),
    );
  }, []);
  const name = draft.trim();
  const picked = Object.entries(chosen).flatMap(([role, url]) => {
    const clip = clips.find((clip) => clipUrl(clip) === url);
    return clip ? [{ role, pack: clip.pack, path: clip.path }] : [];
  });
  const current = sets.find((set) => set.name === opened);
  const missing = current ? openSet(current, clips).missing : [];
  const same = sets.find((set) => set.name === name);
  const saved = same && openSet(same, clips);
  const unchanged =
    saved &&
    !saved.missing.length &&
    Object.keys({ ...saved.chosen, ...chosen }).every(
      (role) => saved.chosen[role] === chosen[role],
    );
  return (
    <div className="flex flex-col gap-2 border-t pt-3 text-sm">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        {sets.length > 0 && (
          <FilterSelect
            label="Saved sets"
            value={opened}
            onChange={(next) => {
              const set = sets.find((set) => set.name === next);
              setOpened(next);
              setDraft(next);
              if (set) onChoose(openSet(set, clips).chosen);
            }}
            items={[
              { value: NONE, label: "Saved sets" },
              ...sets.map((set) => ({ value: set.name, label: set.name })),
            ]}
          />
        )}
        <form
          className="flex min-w-0 gap-1 sm:flex-1"
          onSubmit={(event) => {
            event.preventDefault();
            void run(saveMotionSet({ name, clips: picked }), name);
          }}
        >
          <Input
            value={draft}
            maxLength={100}
            onChange={(event) => setDraft(event.target.value)}
            // The panel steps through assets with the arrow keys.
            onKeyDown={(event) => event.stopPropagation()}
            placeholder="Name these clips as a set"
            aria-label="Set name"
            autoComplete="off"
          />
          <Button
            type="submit"
            variant="outline"
            disabled={!name || !picked.length || Boolean(unchanged)}
          >
            {!same ? "Save set" : unchanged ? "Saved" : "Replace"}
          </Button>
          {same && unchanged && (
            <IconButton
              type="button"
              label={`Add set to ${project || "a project"}…`}
              onClick={() => onAddToProject(same.name)}
            >
              <FolderPlus />
            </IconButton>
          )}
          {current && (
            // The clips stay chosen and the name stays typed, so saving again brings it back.
            <IconButton
              type="button"
              label="Delete set"
              onClick={() => void run(saveMotionSet({ name: current.name, clips: [] }), NONE)}
            >
              <Trash2 />
            </IconButton>
          )}
        </form>
      </div>
      {missing.length > 0 && (
        <p role="status" className="text-muted-foreground">
          Left out {missing.join(", ")}: this character has no such clip, or its pack is gone.
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
