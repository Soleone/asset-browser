import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls, useGLTF } from "@react-three/drei";
import { AnimationMixer, Box3, Vector3, type Group } from "three";
import { Studio } from "@/viewers/ModelView";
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
import { directorPrompt } from "./director/prompt.ts";
import "./index.css";

declare const __SENTRIES__: boolean;
declare const __DRAFTS__: {
  id: string;
  mesh: string;
  title: string;
  medium: "Character" | "Prop";
}[];
const media = Object.keys(requests) as Medium[];
const layers: Layer[] = ["Project", "Persona"];
const storageKey = "creativeDesk";
type Entry = Snapshot & {
  id: string;
  seed?: number;
  pending?: boolean;
  mesh?: { id: string; pending: boolean };
};
type Desk = { library: Library; history: Entry[] };

type Playback = {
  clip?: string;
  frame?: number;
  hand?: boolean;
  onFrame?: (frame: number) => void;
};
function Model({ url, clip, frame, hand, onFrame }: { url: string } & Playback) {
  const { scene, animations } = useGLTF(url, false, true);
  const pivot = useRef<Group>(null);
  const view = useMemo(() => {
    const mixer = new AnimationMixer(scene);
    if (animations.length) {
      mixer.clipAction(animations[0]).reset().play();
      mixer.setTime(0);
      scene.traverse((node) => {
        node.frustumCulled = false;
      });
    }
    // Measure before mounting, never through the viewer's own zoom or focus transform.
    scene.updateMatrixWorld(true);
    const box = new Box3().setFromObject(scene, true);
    const center = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    return {
      mixer,
      center,
      scale: 2 / Math.max(size.x, size.y, size.z),
      point: new Vector3(),
    };
  }, [scene, animations]);
  const anchor = animations.length ? scene.getObjectByName(hand ? "hand_r" : "pelvis") : undefined;
  useEffect(() => {
    if (!clip) return;
    const selected = animations.find((a) => a.name === clip);
    if (!selected) return;
    view.mixer.stopAllAction();
    view.mixer.clipAction(selected).reset().play();
    view.mixer.setTime(0);
  }, [view, animations, clip]);
  useFrame((_, delta) => {
    if (!anchor || !pivot.current) return;
    if (frame === undefined) {
      view.mixer.update(delta);
      onFrame?.(Math.round((view.mixer.time * 30) % 89));
    } else view.mixer.setTime(Math.min(frame / 30, 89 / 30 - 0.00001));
    // Follow travel in the viewer only. The clip retains its root motion.
    const p = anchor.getWorldPosition(view.point);
    pivot.current.position.y = hand ? pivot.current.position.y - p.y : 0;
    pivot.current.position.x -= p.x;
    pivot.current.position.z -= p.z;
  });
  return (
    <group ref={pivot} scale={hand ? 6 : view.scale}>
      <group position={[-view.center.x, -view.center.y, -view.center.z]}>
        <primitive object={scene} />
      </group>
    </group>
  );
}

function Inspect({ url, prop = false, ...playback }: { url: string; prop?: boolean } & Playback) {
  return (
    <div className="h-96 overflow-hidden rounded-lg bg-muted">
      <Canvas camera={{ position: prop ? [3.1, 1.3, 1.9] : [0, 0.22, 3.8], fov: 36 }}>
        <Studio />
        <Suspense fallback={null}>
          <Model url={url} {...playback} />
        </Suspense>
        <OrbitControls makeDefault enablePan={false} minDistance={0.35} maxDistance={9} />
      </Canvas>
    </div>
  );
}

function Output({
  entry,
  example,
}: {
  entry: Pick<Entry, "medium" | "id" | "raw" | "mesh">;
  example?: string;
}) {
  const [picture, showPicture] = useState(false);
  const url = `/results/${entry.id}/asset`;
  if (entry.medium === "Sound") return <audio className="w-full" controls src={url} />;
  const mesh =
    example ?? (entry.mesh && !entry.mesh.pending ? `/results/${entry.mesh.id}/asset` : undefined);
  const image = entry.medium !== "Motion" && (!mesh || picture);
  return (
    <>
      {image ? (
        <a href={url} target="_blank" rel="noreferrer">
          <img className="w-full rounded-lg" alt={entry.raw} src={url} loading="lazy" />
        </a>
      ) : (
        <Inspect prop={entry.medium === "Prop"} url={mesh ?? url} />
      )}
      {mesh && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => showPicture(!picture)}>
            {picture ? "Show 3D" : "Show reference"}
          </Button>
          <span className="text-muted-foreground">
            {picture ? "Original image" : "Drag to orbit · Scroll to zoom"}
          </span>
        </div>
      )}
    </>
  );
}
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

function Suggestion({ snapshot, apply }: { snapshot: Snapshot; apply: (s: Snapshot) => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [proposal, setProposal] = useState<{ agent: string; effective: string; use: Layer[] }>();
  const confirmedPrompt = directorPrompt(snapshot);
  async function ask(agent: string) {
    setBusy(true);
    setMessage("");
    setProposal(undefined);
    try {
      const response = await fetch("/suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent, snapshot, confirmedPrompt }),
      });
      const result = await response.json();
      if (result.error || result.hold) setMessage(result.error ?? result.hold);
      else setProposal({ ...result, agent });
    } catch {
      setMessage("Lost contact with the director. Nothing was applied.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="space-y-3">
      <summary className="cursor-pointer font-medium">Suggest with Pi or Claude</summary>
      <p className="text-muted-foreground">
        Sends the text below through your installed CLI to its configured provider. Account limits
        or charges may apply. No files or images attached.
      </p>
      <pre className="whitespace-pre-wrap wrap-anywhere rounded-md bg-muted p-3 text-xs">
        {confirmedPrompt}
      </pre>
      <div className="flex flex-wrap gap-2">
        {["pi", "claude"].map((agent) => (
          <Button key={agent} variant="outline" disabled={busy} onClick={() => ask(agent)}>
            Send to {agent === "pi" ? "Pi" : "Claude"}
          </Button>
        ))}
      </div>
      <p role="status">{busy ? "Waiting for a suggestion…" : message}</p>
      {proposal && (
        <div className="space-y-2">
          <p className="text-muted-foreground">
            {proposal.agent === "pi" ? "Pi" : "Claude"} ·{" "}
            {proposal.use.join(" + ") || "Request only"}
          </p>
          <p className="whitespace-pre-wrap wrap-anywhere">{proposal.effective}</p>
          <Button
            variant="outline"
            onClick={() =>
              apply({ ...snapshot, override: proposal.effective, suggestion: proposal })
            }
          >
            Use once
          </Button>{" "}
          <Button variant="ghost" onClick={() => setProposal(undefined)}>
            Discard
          </Button>
        </div>
      )}
    </details>
  );
}

function DeskView() {
  const [desk, update] = useState(load);
  const { library, history } = desk;
  const [error, report] = useState("");
  const [editor, edit] = useState<{ layer: Layer; draft: Brief }>();
  const activeJob = history.find((s) => s.pending || s.mesh?.pending);
  const [medium, select] = useState<Medium>(activeJob?.medium ?? "Character");
  const [prompts, change] = useState({
    ...requests,
    Motion: "Take two steps forward and look over the right shoulder",
  });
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
  const [starting, start] = useState(false);
  const [seed, setSeed] = useState("83");
  const jobId = activeJob?.mesh?.id ?? activeJob?.id;
  const jobName = activeJob?.mesh ? "3D draft" : activeJob?.medium.toLowerCase();
  const results = history.filter((s) => s.medium === medium && s.seed !== undefined && !s.pending);
  const duplicate = results.some(
    (s) => s.seed === Number(seed) && (s.override ?? s.effective) === effective,
  );
  const [more, showMore] = useState(!!activeJob && results.indexOf(activeJob) >= 2);
  const [paused, pause] = useState(false);
  useEffect(() => {
    if (!activeJob || paused) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const response = await fetch(`/results/${jobId}`);
        if (!response.ok) throw Error("Status unavailable");
        const status = await response.json();
        if (stopped) return;
        if (!status.ready && !status.error) {
          timer = setTimeout(check, 2000);
          return;
        }
        const finished = history.map((s) => {
          if (s !== activeJob) return s;
          if (s.mesh)
            return { ...s, mesh: status.error ? undefined : { ...s.mesh, pending: false } };
          return { ...s, pending: false };
        });
        if (
          !persist({
            ...desk,
            history:
              status.error && !activeJob?.mesh ? history.filter((s) => s !== activeJob) : finished,
          })
        ) {
          pause(true);
          return;
        }
        if (status.error) report(`${status.error} Job ${jobId}`);
      } catch {
        if (!stopped) {
          pause(true);
          report("Lost contact with the local generator. Reload to reconnect.");
        }
      }
    }
    check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [desk, paused]);
  async function generate(source?: Entry) {
    start(true);
    report("");
    try {
      const response = await fetch("/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          source
            ? { medium: "Mesh", source: source.id }
            : { medium, effective, seed: Number(seed) },
        ),
      });
      const { id, error } = await response.json();
      if (!response.ok) throw Error(error);
      if (source) {
        persist({
          ...desk,
          history: history.map((s) => (s === source ? { ...s, mesh: { id, pending: true } } : s)),
        });
        return;
      }
      if (
        persist({
          ...desk,
          history: [{ ...resolved, id, seed: Number(seed), pending: true }, ...history],
        })
      ) {
        revise(undefined);
        omit([]);
        showMore(false);
      }
    } catch (e) {
      report((e as Error).message);
    } finally {
      start(false);
    }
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
        Assets generate locally. Optional Pi or Claude suggestions send text to your provider.
      </p>
      {error && <p role="alert">{error}</p>}
      <Tabs
        value={medium}
        onValueChange={(value) => {
          select(value as Medium);
          showMore(false);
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
        {override === undefined && resolved.layers.length > 0 && resolved.raw.trim() && (
          <Suggestion key={JSON.stringify(resolved)} snapshot={resolved} apply={revise} />
        )}
        <label className="grid gap-2">
          Effective request
          <Textarea
            value={effective}
            onChange={(e) => revise({ ...resolved, override: e.target.value })}
          />
        </label>
        <p className="text-muted-foreground">
          Notes are combined as written. Edits apply once. Changing the request, medium or selection
          resets them.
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
      <div className="flex flex-wrap items-end gap-3">
        <Button
          disabled={
            Boolean(invalid || starting || activeJob || duplicate) ||
            !/^\d{1,10}$/.test(seed) ||
            Number(seed) >= 2 ** 32
          }
          onClick={() => generate()}
        >
          {starting
            ? "Starting…"
            : activeJob
              ? `Generating ${jobName}…`
              : medium === "Sound"
                ? "Generate sound"
                : medium === "Motion"
                  ? "Generate motion"
                  : "Generate image"}
        </Button>
        <label className="grid gap-1 text-xs text-muted-foreground">
          Seed
          <Input
            className="w-28"
            inputMode="numeric"
            value={seed}
            onChange={(e) => setSeed(e.target.value)}
          />
        </label>
        <span className="pb-2 text-xs text-muted-foreground">
          {medium === "Sound"
            ? "Stable Audio · 4 seconds"
            : medium === "Motion"
              ? "Kimodo · 3 seconds · Body motion only, no finger controls"
              : "FLUX.2 · Generate an image, then build a 3D draft"}
        </span>
      </div>
      {activeJob && !paused && (
        <p role="status">
          Generating {jobName} locally. Loading can take several minutes. You can prepare your next
          request or reload this page.
        </p>
      )}
      {!activeJob && duplicate && (
        <p className="text-muted-foreground">
          Already generated with this wording and seed. Change the direction or{" "}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setSeed(String((Number(seed) + 1) % 2 ** 32))}
          >
            Try seed {(Number(seed) + 1) % 2 ** 32}
          </Button>
        </p>
      )}
      {__SENTRIES__ && medium === "Character" && results.length === 0 && (
        <section className="space-y-2 border-t pt-4">
          <h2 className="font-medium">Example · Same request, different personas</h2>
          <a href="/sentries.png" target="_blank" rel="noreferrer">
            <img
              src="/sentries.png"
              className="w-full rounded-lg"
              alt="Breakwater sentry, seed 83. The Veteran in worn kit beside The Recruit in clean gear."
            />
          </a>
        </section>
      )}
      {results.length > 0 && (
        <section className="space-y-4 border-t pt-4">
          <h2 className="font-medium">{medium} results · newest first</h2>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            {results.slice(0, more ? results.length : 2).map((s) => (
              <article key={s.id} className="space-y-2 wrap-anywhere">
                <Output entry={s} />
                {(s.medium === "Character" || s.medium === "Prop") &&
                  (!s.mesh || s.mesh.pending) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={starting || !!activeJob}
                      onClick={() => generate(s)}
                    >
                      {s.mesh ? "Building 3D draft…" : "Build 3D draft"}
                    </Button>
                  )}
                <p className="text-muted-foreground">
                  Seed {s.seed} ·{" "}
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
                    disabled={starting || !!s.mesh?.pending}
                    onClick={() =>
                      persist({ ...desk, history: history.filter((item) => item.id !== s.id) })
                    }
                  >
                    Hide from this browser (keep files)
                  </Button>
                </details>
              </article>
            ))}
          </div>
          {results.length > 2 && (
            <Button variant="outline" onClick={() => showMore(!more)}>
              {more ? "Show latest two" : `Show all ${results.length}`}
            </Button>
          )}
        </section>
      )}
      {__DRAFTS__.length > 0 && (
        <a className="block underline underline-offset-4" href="/drafts">
          Explore example 3D drafts
        </a>
      )}
      {history.some((s) => s.seed === undefined) && (
        <details>
          <summary className="cursor-pointer text-muted-foreground">
            Earlier text-only directions
          </summary>
          {history
            .filter((s) => s.seed === undefined)
            .map((s) => (
              <p key={s.id} className="mt-3 whitespace-pre-wrap wrap-anywhere">
                {s.medium} · {s.override ?? s.effective}
              </p>
            ))}
        </details>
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
function Recruit() {
  const slider = useRef<HTMLInputElement>(null);
  const [action, choose] = useState("N");
  const [take, switchTake] = useState(1);
  const [frame, seek] = useState<number>();
  const [hand, focus] = useState(false);
  return (
    <main className="mx-auto max-w-3xl space-y-4 p-4 text-sm sm:p-6">
      <h1 className="text-xl font-semibold">The Recruit · Full Manny</h1>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs value={action} onValueChange={(v) => choose(String(v))}>
          <TabsList>
            <TabsTrigger value="N">Point → Stop</TabsTrigger>
            <TabsTrigger value="Q">Beckon</TabsTrigger>
          </TabsList>
        </Tabs>
        <Tabs value={String(take)} onValueChange={(v) => switchTake(Number(v))}>
          <TabsList>
            <TabsTrigger value="1">Take 1</TabsTrigger>
            <TabsTrigger value="2">Take 2</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <Inspect
        url="/recruit.glb"
        clip={action + take}
        hand={hand}
        frame={frame}
        onFrame={(value) => {
          if (slider.current) slider.current.value = String(value);
        }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" onClick={() => focus(!hand)}>
          {hand ? "Full body" : "Inspect hand"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => seek(frame === undefined ? Number(slider.current?.value) : undefined)}
        >
          {frame === undefined ? "Pause" : "Play"}
        </Button>
        <input
          aria-label="Frame"
          className="min-w-24 flex-1"
          type="range"
          min={0}
          max={89}
          ref={slider}
          defaultValue={0}
          onInput={(e) => seek(Number(e.currentTarget.value))}
        />
        <span>{frame === undefined ? "Playing" : `Frame ${frame}`}</span>
      </div>
      <p className="text-muted-foreground">
        Rig test · Original motion keys. Finger deformation and boot alignment are still rough.
      </p>
      <a className="underline" href="/drafts">
        View rest pose and spyglass
      </a>
    </main>
  );
}
function Examples() {
  return (
    <main className="mx-auto max-w-4xl space-y-6 p-4 text-sm sm:p-6">
      <h1 className="text-xl font-semibold">From reference to 3D</h1>
      <p className="text-muted-foreground">TRELLIS.2 · Baked PBR materials · Seed 83</p>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {__DRAFTS__.map(({ id, mesh, title, medium }) => (
          <article className="space-y-3" key={id}>
            <h2 className="font-medium">{title}</h2>
            <Output entry={{ id, medium, raw: title }} example={mesh} />
          </article>
        ))}
      </div>
      <a href="/" className="block underline underline-offset-4">
        Generate your own
      </a>
    </main>
  );
}
const examples = location.pathname === "/drafts";
document.title = examples ? "Reference to 3D" : "Generate";
createRoot(document.getElementById("root")!).render(
  <ThemeProvider themes={themeOptions} storageKey="motion-preview">
    {location.pathname === "/recruit" ? <Recruit /> : examples ? <Examples /> : <DeskView />}
  </ThemeProvider>,
);
