import { useState } from "react";
import { X } from "lucide-react";
import { addExample, exampleUrl, suggestDirection } from "@/api";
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
  type ApprovedDirection,
  type Brief,
  type Layer,
  LAYERS,
  type Library,
  MEDIA,
  type Medium,
  type Snapshot,
  directionError,
  directorPrompt,
  removeBrief,
  saveBrief,
  selected,
  setActive,
} from "@/direction";
import { FilterSelect } from "@/FilterSelect";
import { PictureInput } from "@/PictureInput";
import { IconButton } from "@/Tip";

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
          {layer === "Project" && (
            <>
              <label className="flex flex-col gap-1">
                <span className="font-medium">Style</span>
                <Input
                  maxLength={500}
                  value={draft.style ?? ""}
                  placeholder="Hand-painted, chunky shapes, muted colors"
                  onChange={(event) => setDraft({ ...draft, style: event.target.value })}
                />
                <span className="text-xs text-muted-foreground">
                  Every prop and character of this project is drawn in it.
                </span>
              </label>
              <ExamplePictures
                ids={draft.pictures ?? []}
                onChange={(pictures) => setDraft((now) => ({ ...now, pictures }))}
                onError={setError}
              />
            </>
          )}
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

function ExamplePictures({
  ids,
  onChange,
  onError,
}: {
  ids: string[];
  onChange: (ids: string[]) => void;
  onError: (message: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="font-medium">Example pictures</span>
      {ids.length > 0 && (
        <ul className="flex gap-2">
          {ids.map((id, index) => (
            <li key={id} className="relative">
              <img
                src={exampleUrl(id)}
                alt={`Example ${index + 1}`}
                className="size-24 rounded-lg bg-muted object-contain"
              />
              <IconButton
                label="Remove example"
                className="absolute top-1 right-1"
                onClick={() => onChange(ids.filter((other) => other !== id))}
              >
                <X />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {ids.length < 3 && (
        <PictureInput
          onChoose={({ data }) =>
            void addExample(data).then(
              ({ id }) => onChange([...ids, id]),
              (problem: Error) => onError(problem.message),
            )
          }
          onError={onError}
        >
          Add a picture
        </PictureInput>
      )}
      <span className="text-xs text-muted-foreground">
        Up to three assets that look right. New ones are drawn to match them.
      </span>
    </div>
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

function SuggestionPanel({
  snapshot,
  onApply,
}: {
  snapshot: Snapshot;
  onApply: (effective: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [proposal, setProposal] = useState<{ agent: string; effective: string; use: Layer[] }>();
  const confirmedPrompt = directorPrompt(snapshot);

  const ask = async (agent: "pi" | "claude") => {
    setBusy(true);
    setMessage("");
    setProposal(undefined);
    try {
      const result = await suggestDirection({ agent, snapshot, confirmedPrompt });
      if ("hold" in result) setMessage(`Hold: ${result.hold}`);
      else setProposal({ agent, effective: result.effective, use: result.use });
    } catch (problem) {
      setMessage((problem as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="rounded-md border p-2.5 text-xs">
      <summary className="cursor-pointer font-medium">Suggest with Pi or Claude</summary>
      <div className="mt-2 flex flex-col gap-2">
        <p className="text-muted-foreground">
          Sends only the text below to the CLI you pick. Nothing is applied until you accept it.
        </p>
        <pre className="max-h-32 overflow-auto rounded bg-muted p-2 whitespace-pre-wrap">
          {confirmedPrompt}
        </pre>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void ask("pi")}
          >
            {busy ? "Asking…" : "Send to Pi"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void ask("claude")}
          >
            {busy ? "Asking…" : "Send to Claude"}
          </Button>
        </div>
        {message && (
          <p role="alert" className="text-destructive">
            {message}
          </p>
        )}
        {proposal && (
          <div className="flex flex-col gap-2 rounded border p-2">
            <p className="text-muted-foreground">
              {proposal.agent} · {proposal.use.join(" + ") || "Request only"}
            </p>
            <p className="whitespace-pre-wrap">{proposal.effective}</p>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  onApply(proposal.effective);
                  setProposal(undefined);
                }}
              >
                Apply as one-off edit
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setProposal(undefined)}
              >
                Discard
              </Button>
            </div>
          </div>
        )}
      </div>
    </details>
  );
}

/** Shows which Project/Persona notes apply to this request, with exclusions, Pi/Claude suggestions, one-off override, and promotion. */
export function DirectionPreview({
  library,
  medium,
  snapshot,
  excluded,
  override,
  onToggleLayer,
  onOverride,
  onUpdateLibrary,
}: {
  library: Library;
  medium: Medium;
  snapshot: Snapshot;
  excluded: Layer[];
  override?: string;
  onToggleLayer: (layer: Layer, include: boolean) => void;
  onOverride: (text?: string) => void;
  onUpdateLibrary: (next: Library) => void;
}) {
  const [promoting, setPromoting] = useState<{ layer: Layer; record: Brief; text: string }>();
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
        <div className="flex flex-col gap-2">
          <Textarea
            rows={3}
            maxLength={medium === "Motion" ? 500 : 2000}
            value={override}
            onChange={(event) => onOverride(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">Before your edit: {snapshot.effective}</p>
          {activeLayers.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {activeLayers.map(({ layer, record }) => (
                <Button
                  key={layer}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setPromoting({
                      layer,
                      record,
                      text: record.cues[medium] || record.general,
                    })
                  }
                >
                  Save to {record.name}…
                </Button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {snapshot.raw.trim() && (
            <p className="text-xs whitespace-pre-wrap text-muted-foreground">{effective}</p>
          )}
          {snapshot.layers.length > 0 && snapshot.raw.trim() && (
            <SuggestionPanel
              key={`${medium}:${snapshot.raw}:${snapshot.effective}`}
              snapshot={snapshot}
              onApply={(text) => onOverride(text)}
            />
          )}
        </>
      )}
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
      {promoting && (
        <Dialog open onOpenChange={(open) => !open && setPromoting(undefined)}>
          <AnchoredDialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>Update {promoting.record.name}</DialogTitle>
              <DialogDescription>
                Save only the reusable {medium.toLowerCase()} note
                {promoting.layer === "Persona" ? " across all projects" : " for this world"}.
                Earlier jobs stay unchanged.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-3 text-sm">
              {override && (
                <p className="text-xs whitespace-pre-wrap text-muted-foreground">
                  One-off edit: {override}
                </p>
              )}
              <label className="flex flex-col gap-1">
                <span className="font-medium">Reusable {medium.toLowerCase()} note</span>
                <Textarea
                  rows={3}
                  value={promoting.text}
                  onChange={(event) => setPromoting({ ...promoting, text: event.target.value })}
                />
              </label>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPromoting(undefined)}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={!promoting.text.trim()}
                onClick={() => {
                  const group = saveBrief(library[promoting.layer], {
                    ...promoting.record,
                    cues: { ...promoting.record.cues, [medium]: promoting.text.trim() },
                  });
                  onUpdateLibrary({ ...library, [promoting.layer]: group });
                  setPromoting(undefined);
                }}
              >
                Save preference
              </Button>
            </DialogFooter>
          </AnchoredDialogContent>
        </Dialog>
      )}
    </div>
  );
}

/** Frozen direction provenance shown on an existing draft or motion. */
export function DirectionProvenance({ direction }: { direction?: ApprovedDirection }) {
  if (!direction) return null;
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">
        Directed wording{direction.overridden ? " (one-off override)" : ""}
      </summary>
      <p className="mt-1 whitespace-pre-wrap">{direction.effective}</p>
    </details>
  );
}
