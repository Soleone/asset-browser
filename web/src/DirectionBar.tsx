import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AnchoredDialogContent } from "@/components/variants/dialog";
import {
  type Brief,
  type Layer,
  LAYERS,
  type Library,
  MEDIA,
  type Medium,
  type Snapshot,
  directionError,
  removeBrief,
  saveBrief,
  selected,
  setActive,
} from "@/direction";
import { FilterSelect } from "@/FilterSelect";

function BriefDialog({
  layer,
  initial,
  onSave,
  onDelete,
  onClose,
}: {
  layer: Layer;
  initial: Brief;
  onSave: (draft: Brief) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <AnchoredDialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {initial.revision ? `Edit ${layer.toLowerCase()}` : `New ${layer.toLowerCase()}`}
          </DialogTitle>
          <DialogDescription>
            {layer === "Project"
              ? "World brief for generation. Separate from Unreal import paths."
              : "Reusable character habits and look, independent of project."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              onSave(draft);
            } catch (problem) {
              setError((problem as Error).message);
            }
          }}
        >
          <label className="flex flex-col gap-1">
            <span className="font-medium">Name</span>
            <Input
              required
              value={draft.name}
              placeholder={layer === "Project" ? "Breakwater" : "The Veteran"}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium">General note</span>
            <Input
              value={draft.general}
              placeholder={
                layer === "Project"
                  ? "A windswept coastal fortress"
                  : "Restrained, practical and meticulous"
              }
              onChange={(event) => setDraft({ ...draft, general: event.target.value })}
            />
          </label>
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer font-medium">Medium-specific notes</summary>
            <div className="mt-3 flex flex-col gap-2">
              {MEDIA.map((medium) => (
                <label key={medium} className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{medium}</span>
                  <Input
                    value={draft.cues[medium] ?? ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        cues: { ...draft.cues, [medium]: event.target.value },
                      })
                    }
                  />
                </label>
              ))}
            </div>
          </details>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            {onDelete &&
              (confirming ? (
                <>
                  <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
                    Keep
                  </Button>
                  <Button type="button" variant="destructive" onClick={onDelete}>
                    Confirm remove
                  </Button>
                </>
              ) : (
                <Button type="button" variant="ghost" onClick={() => setConfirming(true)}>
                  Remove
                </Button>
              ))}
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">Save</Button>
          </DialogFooter>
        </form>
      </AnchoredDialogContent>
    </Dialog>
  );
}

/** Compact Project brief and global Persona pickers for Generate. */
export function DirectionBar({
  library,
  onChange,
}: {
  library: Library;
  onChange: (next: Library) => void;
}) {
  const [editing, setEditing] = useState<{ layer: Layer; draft: Brief }>();

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {LAYERS.map((layer) => {
          const group = library[layer];
          const active = selected(group);
          return (
            <FilterSelect
              key={layer}
              label={layer}
              value={active?.id ?? "none"}
              items={[
                { value: "none", label: `No ${layer.toLowerCase()}` },
                ...group.records.map((r) => ({ value: r.id, label: `${layer}: ${r.name}` })),
                ...(active ? [{ value: "edit", label: `Edit ${layer.toLowerCase()}…` }] : []),
                { value: "new", label: `New ${layer.toLowerCase()}…` },
              ]}
              onChange={(value) => {
                if (value === "new") {
                  setEditing({
                    layer,
                    draft: {
                      id: crypto.randomUUID(),
                      revision: 0,
                      name: "",
                      general: "",
                      cues: {},
                    },
                  });
                } else if (value === "edit" && active) {
                  setEditing({ layer, draft: active });
                } else {
                  onChange(setActive(library, layer, value === "none" ? "" : value));
                }
              }}
            />
          );
        })}
      </div>
      {editing && (
        <BriefDialog
          layer={editing.layer}
          initial={editing.draft}
          onSave={(draft) => {
            onChange({
              ...library,
              [editing.layer]: saveBrief(library[editing.layer], draft),
            });
            setEditing(undefined);
          }}
          onDelete={
            editing.draft.revision
              ? () => {
                  onChange({
                    ...library,
                    [editing.layer]: removeBrief(library[editing.layer], editing.draft.id),
                  });
                  setEditing(undefined);
                }
              : undefined
          }
          onClose={() => setEditing(undefined)}
        />
      )}
    </>
  );
}

/** Shows which Project/Persona notes apply to this request, with per-job exclusion and one-off override. */
export function DirectionPreview({
  library,
  medium,
  snapshot,
  excluded,
  override,
  onToggleLayer,
  onOverride,
}: {
  library: Library;
  medium: Medium;
  snapshot: Snapshot;
  excluded: Layer[];
  override?: string;
  onToggleLayer: (layer: Layer, include: boolean) => void;
  onOverride: (text?: string) => void;
}) {
  const activeLayers = LAYERS.flatMap((layer) => {
    const record = selected(library[layer]);
    return record ? [{ layer, record }] : [];
  });
  if (!activeLayers.length && override === undefined) return null;

  const effective = override ?? snapshot.effective;
  const problem = snapshot.raw.trim()
    ? directionError({ medium, raw: snapshot.raw, effective })
    : undefined;

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">Direction</span>
        {override === undefined ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!snapshot.raw.trim()}
            onClick={() => onOverride(snapshot.effective)}
          >
            One-off edit
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="sm" onClick={() => onOverride(undefined)}>
            Undo override
          </Button>
        )}
      </div>
      {activeLayers.length > 0 && override === undefined && (
        <div className="flex flex-wrap gap-3">
          {activeLayers.map(({ layer, record }) => (
            <label key={layer} className="flex items-center gap-1.5 text-xs">
              <Checkbox
                checked={!excluded.includes(layer)}
                onCheckedChange={(checked) => onToggleLayer(layer, Boolean(checked))}
              />
              {layer}: {record.name}
            </label>
          ))}
        </div>
      )}
      {override !== undefined ? (
        <Textarea
          rows={3}
          maxLength={medium === "Motion" ? 500 : 2000}
          value={override}
          onChange={(event) => onOverride(event.target.value)}
        />
      ) : (
        snapshot.raw.trim() && (
          <p className="text-xs whitespace-pre-wrap text-muted-foreground">{effective}</p>
        )
      )}
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}
