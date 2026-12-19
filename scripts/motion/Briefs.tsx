import { useState } from "react";
import { createRoot } from "react-dom/client";
import { FilterSelect } from "@/FilterSelect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { AnchoredDialogContent } from "@/components/variants/dialog";
import { ThemeProvider } from "@/components/soleone/theme";
import { themeOptions } from "virtual:theme-options";
import {
  requests,
  samples,
  selected,
  saveBrief,
  resolveDirection,
  type Brief,
  type Library,
  type Medium,
  type Layer,
  type Snapshot,
} from "./direction.ts";
import { directionError } from "./adapters.ts";
import "./index.css";

const media = Object.keys(requests) as Medium[];
const layers: Layer[] = ["Project", "Persona"];
const storageKey = "creativeDesk";
type Desk = { library: Library; history: (Snapshot & { id: string })[] };
function load(): Desk {
  const saved = localStorage.getItem(storageKey);
  return saved ? JSON.parse(saved) : { library: samples, history: [] };
}

function Editor({
  layer,
  group,
  initial,
  close,
  commit,
}: {
  layer: Layer;
  group: Library[Layer];
  initial: Brief;
  close: () => void;
  commit: (group: Library[Layer]) => void;
}) {
  const [draft, change] = useState(initial);
  const [error, report] = useState("");
  const [removing, confirm] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <AnchoredDialogContent>
        <DialogHeader>
          <DialogTitle>
            {removing
              ? `Remove ${initial.name}?`
              : `${initial.revision ? "Edit" : "New"} ${layer.toLowerCase()}`}
          </DialogTitle>
          <DialogDescription>
            {removing
              ? "Saved directions stay intact. You can’t undo this removal."
              : layer === "Project"
                ? "Describe the world. This brief is separate from Unreal project settings."
                : "Describe lasting character traits. Keep temporary moods in the request."}
          </DialogDescription>
        </DialogHeader>
        {error && <p role="alert">{error}</p>}
        {removing ? (
          <DialogFooter>
            <Button variant="outline" onClick={() => confirm(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                try {
                  commit({ active: "", records: group.records.filter((r) => r.id !== initial.id) });
                } catch (e) {
                  report((e as Error).message);
                }
              }}
            >
              Confirm removal
            </Button>
          </DialogFooter>
        ) : (
          <form
            className="grid gap-4 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              try {
                commit(saveBrief(group, draft));
              } catch (e) {
                report((e as Error).message);
              }
            }}
          >
            <label className="grid gap-1">
              Name
              <Input
                value={draft.name}
                onChange={(e) => change({ ...draft, name: e.target.value })}
                required
                maxLength={60}
              />
            </label>
            <label className="grid gap-1">
              General direction
              <Textarea
                value={draft.general}
                onChange={(e) => change({ ...draft, general: e.target.value })}
              />
            </label>
            <details>
              <summary className="cursor-pointer">Medium-specific notes</summary>
              <p className="my-2 text-muted-foreground">
                A note replaces the general direction for that medium. Clear it to use the general
                direction.
              </p>
              <div className="grid gap-3">
                {media.map((m) => (
                  <label key={m} className="grid gap-1">
                    {m}
                    <Textarea
                      value={draft.cues[m] ?? ""}
                      onChange={(e) =>
                        change({ ...draft, cues: { ...draft.cues, [m]: e.target.value } })
                      }
                    />
                  </label>
                ))}
              </div>
            </details>
            <DialogFooter>
              {initial.revision > 0 && (
                <Button type="button" variant="ghost" onClick={() => confirm(true)}>
                  Remove
                </Button>
              )}
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button type="submit">Save {layer.toLowerCase()}</Button>
            </DialogFooter>
          </form>
        )}
      </AnchoredDialogContent>
    </Dialog>
  );
}

function DeskView() {
  const [desk, update] = useState(load);
  const { library, history } = desk;
  const [error, report] = useState("");
  const [editor, edit] = useState<{ layer: Layer; draft: Brief }>();
  const [medium, select] = useState<Medium>("Prop");
  const [prompts, change] = useState(requests);
  const [excluded, omit] = useState<Layer[]>([]);
  // Promoting a past preference must not rebase a one-off edit already in progress.
  const [pending, revise] = useState<Snapshot>();
  const resolved = pending ?? resolveDirection(library, medium, prompts[medium], excluded);
  const { override } = resolved;
  const effective = override ?? resolved.effective;
  const invalid = directionError({ medium, raw: resolved.raw, effective });
  const [preference, propose] = useState<{
    source: string;
    layer: Layer;
    record: Brief;
    medium: Medium;
    text: string;
  }>();
  function persist(next: Desk) {
    try {
      const current = load();
      if (JSON.stringify(current) !== JSON.stringify(desk))
        throw Error("Another tab changed the library. Reload before saving.");
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch (e) {
      const message = `Could not save: ${(e as Error).message}`;
      if (editor) throw Error(message);
      report(message);
      return false;
    }
    update(next);
    report("");
    return true;
  }
  function setGroup(layer: Layer, group: Library[Layer]) {
    if (persist({ ...desk, library: { ...library, [layer]: group } })) {
      edit(undefined);
      revise(undefined);
      omit(excluded.filter((l) => l !== layer));
    }
  }
  return (
    <main className="mx-auto max-w-4xl space-y-6 p-4 text-sm sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <h1 className="text-xl font-semibold">Generate</h1>
        <div className="flex flex-wrap gap-2">
          {layers.map((layer) => {
            const group = library[layer];
            const active = selected(group);
            return (
              <div key={layer} className="grid gap-1">
                <span className="text-xs text-muted-foreground">{layer}</span>
                <FilterSelect
                  label={layer}
                  value={active?.id ?? "none"}
                  items={[
                    { value: "none", label: `No ${layer.toLowerCase()}` },
                    ...group.records.map((r) => ({ value: r.id, label: r.name })),
                    ...(active ? [{ value: "edit", label: `Edit ${layer.toLowerCase()}…` }] : []),
                    { value: "new", label: `New ${layer.toLowerCase()}…` },
                  ]}
                  onChange={(value) => {
                    if (value === "new")
                      edit({
                        layer,
                        draft: {
                          id: crypto.randomUUID(),
                          name: "",
                          revision: 0,
                          general: "",
                          cues: {},
                        },
                      });
                    else if (value === "edit" && active) edit({ layer, draft: active });
                    else setGroup(layer, { ...group, active: value === "none" ? "" : value });
                  }}
                />
              </div>
            );
          })}
        </div>
      </header>
      <p className="text-muted-foreground">
        Local preview · Manage briefs in the menus above. Saved directions stay in this browser. No
        assets are generated.
      </p>
      {error && <p role="alert">{error}</p>}
      <Tabs
        value={medium}
        onValueChange={(value) => {
          select(value as Medium);
          revise(undefined);
          omit([]);
        }}
      >
        <TabsList>
          {media.map((m) => (
            <TabsTrigger key={m} value={m}>
              {m}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <div className="grid gap-2">
        <label htmlFor="request" className="font-medium">
          Your request
        </label>
        <Textarea
          id="request"
          value={prompts[medium]}
          onChange={(e) => {
            change({ ...prompts, [medium]: e.target.value });
            revise(undefined);
          }}
        />
      </div>
      <details className="space-y-4">
        <summary className="cursor-pointer font-medium">
          Creative direction{" "}
          <span className="font-normal text-muted-foreground">
            ·{" "}
            {override !== undefined
              ? "Edited for this request"
              : resolved.layers.map((l) => l.name).join(" + ") || "Request only"}
          </span>
        </summary>
        {layers.map((layer) => {
          const record = selected(library[layer]);
          return (
            record && (
              <div key={layer} className="flex items-start gap-3">
                <Switch
                  aria-label={`Include ${layer.toLowerCase()}`}
                  checked={!excluded.includes(layer)}
                  onCheckedChange={(include) => {
                    omit(include ? excluded.filter((l) => l !== layer) : [...excluded, layer]);
                    revise(undefined);
                  }}
                />
                <div>
                  <p>{record.name}</p>
                  <p className="text-muted-foreground">
                    {(excluded.includes(layer)
                      ? record.cues[medium]?.trim() || record.general.trim()
                      : resolved.layers.find((l) => l.layer === layer)?.text) || "No direction set"}
                  </p>
                </div>
              </div>
            )
          );
        })}
        <label className="grid gap-2">
          Effective request
          <Textarea
            value={effective}
            onChange={(e) => revise({ ...resolved, override: e.target.value })}
          />
        </label>
        <p className="text-muted-foreground">
          This preview joins notes as written. Changing the request, medium or selection resets
          one-off edits. Saved preferences apply to the next request.
        </p>
        {override !== undefined && (
          <div className="space-y-2">
            <p className="text-muted-foreground">Before your edit</p>
            <p className="whitespace-pre-wrap wrap-anywhere">{resolved.effective}</p>
            <Button variant="outline" onClick={() => revise(undefined)}>
              Undo edit
            </Button>
          </div>
        )}
      </details>
      {invalid && <p role="alert">{invalid} Expand Creative direction to review the wording.</p>}
      <Button
        disabled={Boolean(invalid)}
        onClick={() => {
          if (
            persist({
              ...desk,
              history: [{ id: crypto.randomUUID(), ...resolved }, ...history],
            })
          ) {
            revise(undefined);
            omit([]);
          }
        }}
      >
        Save direction
      </Button>
      {history.length > 0 && (
        <section className="space-y-4 border-t pt-4">
          <h2 className="font-medium">Saved directions ({history.length})</h2>
          {history.map((s, i) => (
            <article key={s.id} className="space-y-2 wrap-anywhere">
              <p className="text-muted-foreground">
                {s.medium} ·{" "}
                {s.layers.map((l) => `${l.name} (rev. ${l.revision})`).join(" + ") ||
                  "Request only"}
              </p>
              <p className="whitespace-pre-wrap">{s.override ?? s.effective}</p>
              {s.override !== undefined && (
                <div className="flex flex-wrap gap-2">
                  {s.layers.map(({ layer, id }) => {
                    const record = selected(library[layer]);
                    if (!record || record.id !== id) return null;
                    return (
                      <Button
                        key={layer}
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          propose({
                            source: s.id,
                            layer,
                            record,
                            medium: s.medium,
                            text: record.cues[s.medium] || record.general,
                          })
                        }
                      >
                        Update {record.name}…
                      </Button>
                    );
                  })}
                </div>
              )}
              <details>
                <summary className="cursor-pointer text-muted-foreground">
                  Original request and notes
                </summary>
                <p>{s.raw}</p>
                {s.override !== undefined && <p>Before the edit: {s.effective}</p>}
                {s.layers.map((l) => (
                  <p key={l.layer}>
                    {l.name}: {l.text}
                  </p>
                ))}
                <Button
                  variant="outline"
                  onClick={() =>
                    persist({ ...desk, history: history.filter((_, index) => index !== i) })
                  }
                >
                  Remove saved direction
                </Button>
              </details>
            </article>
          ))}
        </section>
      )}
      {preference && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) propose(undefined);
          }}
        >
          <AnchoredDialogContent>
            <DialogHeader>
              <DialogTitle>Update {preference.record.name}</DialogTitle>
              <DialogDescription>
                Write only the habit or style to reuse for future {preference.medium.toLowerCase()}{" "}
                requests. This replaces the current note
                {preference.layer === "Persona" ? " across all projects" : " for this world"}. Saved
                directions won’t change.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 text-sm">
              <p className="text-muted-foreground">One-off direction</p>
              <p className="wrap-anywhere">
                {history.find((s) => s.id === preference.source)?.override}
              </p>
            </div>
            <label className="grid gap-2 text-sm">
              Reusable {preference.medium.toLowerCase()} note
              <Textarea
                value={preference.text}
                onChange={(e) => propose({ ...preference, text: e.target.value })}
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <DialogFooter>
              <Button variant="outline" onClick={() => propose(undefined)}>
                Cancel
              </Button>
              <Button
                disabled={
                  !preference.text.trim() ||
                  preference.text.trim() ===
                    (preference.record.cues[preference.medium] || preference.record.general).trim()
                }
                onClick={() => {
                  const { layer, record, text, medium: target } = preference;
                  const group = saveBrief(library[layer], {
                    ...record,
                    cues: { ...record.cues, [target]: text.trim() },
                  });
                  if (persist({ ...desk, library: { ...library, [layer]: group } }))
                    propose(undefined);
                }}
              >
                Save preference
              </Button>
            </DialogFooter>
          </AnchoredDialogContent>
        </Dialog>
      )}
      {editor && (
        <Editor
          layer={editor.layer}
          group={library[editor.layer]}
          initial={editor.draft}
          close={() => edit(undefined)}
          commit={(group) => setGroup(editor.layer, group)}
        />
      )}
    </main>
  );
}
document.title = "Creative direction";
createRoot(document.getElementById("root")!).render(
  <ThemeProvider themes={themeOptions} storageKey="motion-preview">
    <DeskView />
  </ThemeProvider>,
);
