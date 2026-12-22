import { X } from "lucide-react";
import { type RefObject, useState } from "react";
import { type Asset, type AssetLabel, assetKey } from "@/api";
import { FilterSelect } from "@/FilterSelect";
import { Clipped, IconButton } from "@/Tip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AnchoredDialogContent } from "@/components/variants/dialog";

const SUGGESTED = 8;

export type NewLabel = { asset: Asset; label: string };

/** The label an asset has in the project, or else the newest one from another project. */
export const shownLabel = (asset: Asset, project: string): AssetLabel | undefined =>
  asset.labels.find((entry) => entry.project === project) ?? asset.labels[0];

/**
 * What one asset or several are for in a project: a field to say it, labels used before to pick from, and what other
 * projects use them for, to take over.
 */
function LabelEditor({
  assets,
  project,
  known,
  onChange,
  onSaved,
  inputRef,
}: {
  assets: Asset[];
  project: string;
  /** Labels used in any project, the last used first. */
  known: string[];
  onChange: (labels: NewLabel[]) => Promise<void>;
  onSaved: () => void;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const labelIn = (asset: Asset, name: string) =>
    asset.labels.find((entry) => entry.project === name)?.label ?? "";
  const own = new Set(assets.map((asset) => labelIn(asset, project)));
  const current = own.size === 1 ? [...own][0] : "";
  const [draft, setDraft] = useState(current);
  const [error, setError] = useState("");
  const typed = draft.trim();
  const save = async (labels: NewLabel[]) => {
    setError("");
    try {
      await onChange(labels);
      onSaved();
    } catch (failed) {
      setError((failed as Error).message);
    }
  };
  const labelAll = (label: string) => {
    setDraft(label);
    void save(assets.map((asset) => ({ asset, label })));
  };
  // The current label is no search, so its field offers every label.
  const wanted = typed === current ? "" : typed.toLowerCase();
  const suggestions = known
    .filter((label) => label !== current && label.toLowerCase().includes(wanted))
    .slice(0, SUGGESTED);
  const others = [...new Set(assets.flatMap((asset) => asset.labels.map((entry) => entry.project)))]
    .filter((name) => name !== project)
    .sort((a, b) => a.localeCompare(b));
  return (
    <div className="flex flex-col gap-2">
      {project && (
        <form
          className="flex gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (typed) labelAll(typed);
          }}
        >
          <Input
            ref={inputRef}
            value={draft}
            maxLength={200}
            onChange={(event) => setDraft(event.target.value)}
            // The panel steps through assets with the arrow keys.
            onKeyDown={(event) => event.stopPropagation()}
            placeholder="What is it for?"
            aria-label={`What to use it for in ${project}`}
            autoComplete="off"
          />
          {/* Enter saves too, so Tab goes straight on to the suggestions. */}
          <Button
            type="submit"
            variant="outline"
            tabIndex={-1}
            disabled={!typed || typed === current}
          >
            Save
          </Button>
          {[...own].some(Boolean) && (
            <IconButton type="button" label="Remove label" onClick={() => labelAll("")}>
              <X />
            </IconButton>
          )}
        </form>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {project && suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {suggestions.map((label) => (
            <Badge
              key={label}
              variant="outline"
              render={<button type="button" onClick={() => labelAll(label)} />}
            >
              {label}
            </Badge>
          ))}
        </div>
      )}
      {others.map((name) => {
        const labeled = assets
          .map((asset) => ({ asset, label: labelIn(asset, name) }))
          .filter(({ label }) => label);
        const taken = labeled.every(({ asset, label }) => labelIn(asset, project) === label);
        return (
          <div key={name} className="flex min-w-0 items-center justify-between gap-2">
            <Clipped
              text={`${name}: ${assets.length === 1 ? labeled[0].label : `${labeled.length} labeled`}`}
              className="text-muted-foreground"
            />
            {project && !taken && (
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  if (assets.length === 1) labelAll(labeled[0].label);
                  else void save(labeled);
                }}
              >
                Use here
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The label part of the asset panel. Without a project it asks for one, since a label belongs to a project. */
export function LabelSection({
  asset,
  project,
  projectItems,
  onProject,
  ...editor
}: {
  asset: Asset;
  project: string;
  projectItems: { value: string; label: string }[];
  onProject: (value: string) => void;
  known: string[];
  onChange: (labels: NewLabel[]) => Promise<void>;
  onSaved: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  return (
    <section className="flex flex-col gap-2 rounded-lg border p-3">
      <h3 className="text-xs font-medium text-muted-foreground">
        {project ? `Label in ${project} (L)` : "Choose a project to label this asset"}
      </h3>
      {!project && (
        <div>
          <FilterSelect
            label="Project to label for"
            items={projectItems}
            value={projectItems[0].value}
            onChange={onProject}
          />
        </div>
      )}
      <LabelEditor
        key={`${assetKey(asset)}\n${project}`}
        assets={[asset]}
        project={project}
        {...editor}
      />
    </section>
  );
}

/** Labels every selected asset at once. */
export function LabelsDialog({
  assets,
  project,
  known,
  open,
  onOpenChange,
  onChange,
}: {
  assets: Asset[];
  project: string;
  known: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (labels: NewLabel[]) => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AnchoredDialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            Label {assets.length} asset{assets.length === 1 ? "" : "s"} in {project}
          </DialogTitle>
          <DialogDescription>
            Say what they are for. It replaces the label each has in {project}.
          </DialogDescription>
        </DialogHeader>
        <LabelEditor
          assets={assets}
          project={project}
          known={known}
          onChange={onChange}
          onSaved={() => onOpenChange(false)}
        />
      </AnchoredDialogContent>
    </Dialog>
  );
}
