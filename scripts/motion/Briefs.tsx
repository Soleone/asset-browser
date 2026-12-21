import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls, useGLTF } from "@react-three/drei";
import { AnimationMixer, Box3, Vector3, type Group, type SkinnedMesh } from "three";
import { hasIndexWeights } from "./coverage.ts";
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
import { directionError, subscriptionPrompt } from "./adapters.ts";
import { directorPrompt } from "./director/prompt.ts";
import { ImagePreview } from "./ImagePreview.tsx";
import type { ComponentRef } from "react";
import "./index.css";

declare const __SENTRIES__: boolean;
declare const __DRAFTS__: {
  id: string;
  mesh: string;
  actor?: string;
  rig?: string;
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
  imageModel?: string;
  mesh?: { id: string; pending: boolean; seed?: number; model?: string; rigged?: boolean };
  variants?: { id: string; seed: number; model?: string; rigged?: boolean }[];
};
type Desk = { library: Library; history: Entry[] };

type Playback = {
  clip?: string;
  frame?: number;
  hand?: boolean;
  onFrame?: (frame: number) => void;
  onMissingIndex?: (url: string) => void;
};
function Model({ url, clip, frame, hand, onFrame, onMissingIndex }: { url: string } & Playback) {
  const { scene: source, animations } = useGLTF(url, false, true);
  // Two result cards can show the same Manny clip at different frames.
  const scene = useMemo(() => clone(source), [source]);
  const pivot = useRef<Group>(null);
  useEffect(() => {
    if (!onMissingIndex || !clip) return;
    const mesh = scene.getObjectByProperty("isSkinnedMesh", true) as SkinnedMesh | undefined;
    if (!mesh) return;
    const { skinIndex, skinWeight } = mesh.geometry.attributes;
    if (
      !hasIndexWeights(
        mesh.skeleton.bones.map((bone) => bone.name),
        skinIndex,
        skinWeight,
      )
    )
      onMissingIndex(url);
  }, [scene, url, clip, onMissingIndex]);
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
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  return (
    <>
      <div className="h-96 overflow-hidden rounded-lg bg-muted">
        <Canvas camera={{ position: prop ? [3.1, 1.3, 1.9] : [0, 0.22, 3.8], fov: 36 }}>
          <Studio />
          <Suspense fallback={null}>
            <Model url={url} {...playback} />
          </Suspense>
          <OrbitControls
            ref={controls}
            makeDefault
            enablePan
            enableDamping={false}
            screenSpacePanning
            zoomToCursor
            minDistance={0.12}
            maxDistance={9}
          />
        </Canvas>
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Drag to orbit · Right-drag to pan · Scroll to zoom</span>
        <Button variant="ghost" size="sm" onClick={() => controls.current?.reset()}>
          Reset view
        </Button>
      </div>
    </>
  );
}

function Output({
  entry,
  example,
}: {
  entry: Pick<Entry, "medium" | "id" | "raw" | "mesh" | "variants" | "seed">;
  example?: string;
}) {
  const [picture, showPicture] = useState(false);
  const [stationary, showStatic] = useState(false);
  const url = `/results/${entry.id}/asset`;
  const [choice, pick] = useState("");
  if (entry.medium === "Sound") return <audio className="w-full" controls src={url} />;
  const variants = [
    ...(entry.mesh && !entry.mesh.pending ? [entry.mesh] : []),
    ...(entry.variants ?? []),
  ];
  const selected = variants.find((m) => m.id === choice) ?? variants[0];
  const mesh = example ?? (selected ? `/results/${selected.id}/asset` : undefined);
  const image = entry.medium !== "Motion" && (!mesh || picture);
  return (
    <>
      {image ? (
        <ImagePreview src={url} alt={entry.raw} />
      ) : selected?.rigged && !stationary ? (
        <Gestures key={selected.id} url={`/results/${selected.id}/rig`} />
      ) : (
        <Inspect key={mesh ?? url} prop={entry.medium === "Prop"} url={mesh ?? url} />
      )}
      {mesh && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => showPicture(!picture)}>
            {picture ? "Show 3D" : "Show reference"}
          </Button>
          {selected?.rigged && !picture && (
            <Button size="sm" variant="outline" onClick={() => showStatic(!stationary)}>
              {stationary ? "Play gestures" : "Static mesh"}
            </Button>
          )}
          {selected && variants.length === 1 && (
            <span className="text-xs text-muted-foreground">
              {modelName(selected.model ?? "trellis2")} · Seed {selected.seed ?? entry.seed}
            </span>
          )}
          {variants.length > 1 && (
            <select
              aria-label="Mesh version"
              className="rounded-md border bg-background p-1"
              value={selected.id}
              onChange={(e) => {
                pick(e.target.value);
                showStatic(false);
                showPicture(false);
              }}
            >
              {variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {modelName(v.model ?? "trellis2")} · Seed {v.seed ?? entry.seed}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {entry.medium === "Character" && selected?.rigged === false && (
        <p className="text-sm text-muted-foreground">
          Static mesh kept. Full Manny fitting didn’t finish. Try another mesh seed or a
          front-facing character with separated arms and legs.
        </p>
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

type Choice = { value: string; label: string; note: string };
const modelName = (id: string) =>
  ({
    openai: "GPT Image",
    flux2: "FLUX.2 klein",
    hidream: "HiDream-O1",
    trellis2: "TRELLIS.2",
    pixal3d: "Pixal3D",
  })[id] ?? id;
function ModelChoice({
  label,
  items,
  value,
  change,
}: {
  label: string;
  items: Choice[];
  value: string;
  change: (v: string) => void;
}) {
  return (
    <div className="grid gap-1 text-xs text-muted-foreground">
      <span>{label}</span>
      {items.length ? (
        <FilterSelect label={label} items={items} value={value} onChange={change} />
      ) : (
        <span>No active local model</span>
      )}
    </div>
  );
}
function MeshBuilder({
  entry,
  models,
  model,
  change,
  disabled,
  build,
}: {
  entry: Entry;
  disabled: boolean;
  build: (seed: number) => void;
  models: Choice[];
  model: string;
  change: (v: string) => void;
}) {
  const used = [...(entry.variants ?? []), ...(entry.mesh ? [entry.mesh] : [])]
    .filter((v) => (v.model ?? "trellis2") === model)
    .map((v) => v.seed ?? entry.seed!);
  let next = entry.seed!;
  while (used.includes(next)) next = (next + 1) % 2 ** 32;
  const [value, set] = useState(String(next));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <ModelChoice label="Mesh model" items={models} value={model} change={change} />
        <label className="grid gap-1 text-xs text-muted-foreground">
          Mesh seed
          <Input
            className="w-28"
            inputMode="numeric"
            value={value}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <Button
          disabled={
            disabled ||
            !model ||
            !/^\d{1,10}$/.test(value) ||
            Number(value) >= 2 ** 32 ||
            used.includes(Number(value))
          }
          onClick={() => build(Number(value))}
        >
          {entry.mesh?.pending
            ? "Building mesh…"
            : entry.mesh || entry.variants?.length
              ? "Build another mesh"
              : "Build 3D mesh"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Change the model or seed to rebuild from this same image.
      </p>
    </div>
  );
}
const routeMedium = () => media.find((m) => location.pathname === `/generate/${m.toLowerCase()}`);
function DeskView() {
  const [desk, update] = useState(load);
  const { library, history } = desk;
  const [error, report] = useState("");
  const [editor, edit] = useState<{ layer: Layer; draft: Brief }>();
  const activeJob = history.find((s) => s.pending || s.mesh?.pending);
  const [medium, select] = useState<Medium>(routeMedium() ?? activeJob?.medium ?? "Character");
  const visual = medium === "Character" || medium === "Prop";
  const [buildMesh, setBuildMesh] = useState(true);
  const [models, setModels] = useState<{ image: Choice[]; mesh: Choice[] }>();
  const [modelError, setModelError] = useState(false);
  const [image, pickImage] = useState(() => localStorage.getItem("motion.image"));
  const [mesh, pickMesh] = useState(() => localStorage.getItem("motion.mesh"));
  useEffect(() => {
    let controller: AbortController;
    async function refresh() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      try {
        const res = await fetch("/models", { signal });
        if (!res.ok) throw Error();
        setModels(await res.json());
        setModelError(false);
      } catch {
        if (!signal.aborted) {
          setModels(undefined);
          setModelError(true);
        }
      }
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, []);
  const imageModel =
    models?.image.find((m) => m.value === image)?.value ?? models?.image[0]?.value ?? "";
  const meshModel =
    models?.mesh.find((m) => m.value === mesh)?.value ?? models?.mesh[0]?.value ?? "";
  function changeMesh(v: string) {
    pickMesh(v);
    localStorage.setItem("motion.mesh", v);
  }
  function switchMedium(next: Medium) {
    select(next);
    showMore(false);
    revise(undefined);
    omit([]);
  }
  useEffect(() => {
    const back = () => switchMedium(routeMedium() ?? "Character");
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  useEffect(() => {
    document.title = `Generate · ${medium}`;
    if (location.pathname === "/")
      window.history.replaceState(null, "", `/generate/${medium.toLowerCase()}`);
  }, [medium]);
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
  const jobId = activeJob?.pending ? activeJob.id : activeJob?.mesh?.id;
  const jobName =
    activeJob?.pending && activeJob.mesh
      ? "reference image for 3D mesh"
      : activeJob?.mesh
        ? activeJob.medium === "Character"
          ? "3D mesh and gesture rig"
          : "3D mesh"
        : activeJob?.medium.toLowerCase();
  const results = history.filter((s) => s.medium === medium && s.seed !== undefined && !s.pending);
  const online = visual && imageModel === "openai";
  const jobSeed = online && !buildMesh ? 83 : Number(seed);
  const outgoing = online ? subscriptionPrompt(medium, effective) : undefined;
  const duplicate =
    !online &&
    results.some(
      (s) =>
        (!visual || (s.imageModel ?? "flux2") === imageModel) &&
        s.seed === Number(seed) &&
        (s.override ?? s.effective) === effective,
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
          if (!s.pending && s.mesh)
            return {
              ...s,
              mesh: status.error ? undefined : { ...s.mesh, pending: false, rigged: status.rigged },
            };
          return { ...s, pending: false };
        });
        if (
          !persist({
            ...desk,
            history:
              status.error && activeJob?.pending
                ? history.filter((s) => s !== activeJob)
                : finished,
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
  async function generate(source?: Entry, meshSeed?: number) {
    start(true);
    report("");
    try {
      const response = await fetch("/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          source
            ? { medium: "Mesh", source: source.id, meshSeed, meshModel }
            : {
                medium,
                direction: resolved,
                effective,
                seed: jobSeed,
                buildMesh: visual && buildMesh,
                confirmedPrompt: outgoing,
                imageModel: visual ? imageModel : undefined,
                meshModel: visual && buildMesh ? meshModel : undefined,
              },
        ),
      });
      const { id, meshId, error } = await response.json();
      if (!response.ok) throw Error(error);
      if (source) {
        persist({
          ...desk,
          history: history.map((s) =>
            s === source
              ? {
                  ...s,
                  variants: [
                    ...(s.mesh ? [{ ...s.mesh, seed: s.mesh.seed ?? s.seed! }] : []),
                    ...(s.variants ?? []),
                  ],
                  mesh: { id, pending: true, seed: meshSeed, model: meshModel },
                }
              : s,
          ),
        });
        return;
      }
      if (
        persist({
          ...desk,
          history: [
            {
              ...resolved,
              id,
              seed: jobSeed,
              pending: true,
              imageModel: visual ? imageModel : undefined,
              mesh: meshId
                ? { id: meshId, pending: true, seed: Number(seed), model: meshModel }
                : undefined,
            },
            ...history,
          ],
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
        <div>
          <h1 className="text-xl font-semibold">Generate</h1>
          {__DRAFTS__.length > 0 && (
            <a
              className="text-muted-foreground underline underline-offset-4"
              href="/generate/examples"
            >
              Explore 3D examples
            </a>
          )}
        </div>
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
        Local generation unless you choose GPT Image. Pi and Claude suggestions send text to your
        provider.
      </p>
      {error && <p role="alert">{error}</p>}
      <Tabs
        value={medium}
        onValueChange={(value) => {
          window.history.pushState(null, "", `/generate/${String(value).toLowerCase()}`);
          switchMedium(value as Medium);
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
      {visual && (
        <section className="space-y-2">
          <Tabs
            value={buildMesh ? "mesh" : "image"}
            onValueChange={(v) => setBuildMesh(v === "mesh")}
          >
            <TabsList>
              <TabsTrigger value="mesh">3D mesh</TabsTrigger>
              <TabsTrigger value="image">Reference image only</TabsTrigger>
            </TabsList>
          </Tabs>
          <p className="text-muted-foreground">
            {buildMesh
              ? medium === "Character"
                ? "Draw a reference, build the textured mesh, then fit full Manny for gesture playback. Best with a front-facing humanoid, arms away from the body and feet apart. The static mesh is kept."
                : "Draw a reference, then reconstruct and texture a 3D mesh automatically. Both results are kept."
              : "Review the image first. You can build one or more meshes from it later."}
          </p>
        </section>
      )}
      {visual ? (
        models ? (
          <section className="space-y-2">
            <div className="flex flex-wrap gap-4">
              <ModelChoice
                label="Image model"
                items={models.image}
                value={imageModel}
                change={(v) => {
                  pickImage(v);
                  localStorage.setItem("motion.image", v);
                }}
              />
              {buildMesh && (
                <ModelChoice
                  label="Mesh model"
                  items={models.mesh}
                  value={meshModel}
                  change={changeMesh}
                />
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {online
                ? "GPT Image sends the text below to OpenAI via Codex. Uses ChatGPT plan limits, not API billing. No files sent. Mesh generation stays local."
                : "Active models from Settings. Gated models aren’t offered here."}
            </p>
          </section>
        ) : (
          <p>
            {modelError
              ? "Cannot read model settings. Close the catalog and refresh."
              : "Checking local models…"}
          </p>
        )
      ) : (
        <p className="text-sm text-muted-foreground">
          {medium} model · {medium === "Motion" ? "Kimodo SOMA RP v1.2" : "Stable Audio 3 Medium"} ·
          Only supported model
        </p>
      )}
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
        {online && (
          <div className="w-full space-y-1 text-sm">
            <p className="font-medium">Text sent to OpenAI</p>
            <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">{outgoing}</p>
          </div>
        )}
        <Button
          disabled={
            Boolean(invalid || starting || activeJob || duplicate) ||
            (visual && (!imageModel || (buildMesh && !meshModel))) ||
            ((!online || buildMesh) && (!/^\d{1,10}$/.test(seed) || Number(seed) >= 2 ** 32))
          }
          onClick={() => generate()}
        >
          {starting
            ? "Starting…"
            : activeJob
              ? `Generating ${jobName}…`
              : online
                ? buildMesh
                  ? "Send to GPT Image & build mesh"
                  : "Send to GPT Image"
                : medium === "Sound"
                  ? "Generate sound"
                  : medium === "Motion"
                    ? "Generate motion"
                    : buildMesh
                      ? "Generate 3D mesh"
                      : "Generate image"}
        </Button>
        {(!online || buildMesh) && (
          <label className="grid gap-1 text-xs text-muted-foreground">
            {online ? "Mesh seed" : "Seed"}
            <Input
              className="w-28"
              inputMode="numeric"
              value={seed}
              onChange={(e) => setSeed(e.target.value)}
            />
          </label>
        )}
        <span className="pb-2 text-xs text-muted-foreground">
          {medium === "Sound"
            ? "Stable Audio · 4 seconds"
            : medium === "Motion"
              ? "Kimodo · 3 seconds · Body motion only, no finger controls"
              : buildMesh
                ? "Reference → 3D mesh → PBR textures"
                : "Reference image"}
        </span>
      </div>
      {activeJob && !paused && (
        <p role="status">
          Generating {jobName}{" "}
          {activeJob.pending && activeJob.imageModel === "openai" ? "with GPT Image" : "locally"}.
          Loading can take several minutes. You can prepare your next request or reload this page.
        </p>
      )}
      {!activeJob && duplicate && (
        <p className="text-muted-foreground">
          {visual
            ? "Use the mesh controls below to rebuild this reference. For a new image, change the request or"
            : "Already generated with this wording and seed. Change the direction or"}{" "}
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
          <ImagePreview
            src="/sentries.png"
            alt="Breakwater sentry, seed 83. The Veteran in worn kit beside The Recruit in clean gear."
          />
        </section>
      )}
      {results.length > 0 && (
        <section className="space-y-4 border-t pt-4">
          <h2 className="font-medium">{medium} results · newest first</h2>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            {results.slice(0, more ? results.length : 2).map((s) => (
              <article key={s.id} className="space-y-2 wrap-anywhere">
                <Output key={s.mesh?.id} entry={s} />
                {visual && (
                  <MeshBuilder
                    key={`build-${s.mesh?.id}-${meshModel}`}
                    models={models?.mesh ?? []}
                    model={meshModel}
                    change={changeMesh}
                    entry={s}
                    disabled={starting || !!activeJob}
                    build={(seed) => generate(s, seed)}
                  />
                )}
                <p className="text-muted-foreground">
                  {visual && `${modelName(s.imageModel ?? "flux2")} · `}
                  {s.imageModel !== "openai" && `Seed ${s.seed} · `}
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
const actors = __DRAFTS__.flatMap(({ actor, rig }) =>
  actor && rig ? [{ label: actor, value: rig }] : [],
);
const currentActor = actors.find(
  ({ label }) => location.pathname === `/generate/examples/${label.toLowerCase()}`,
);

function Gestures({ url }: { url?: string }) {
  const slider = useRef<HTMLInputElement>(null);
  const [action, choose] = useState("N");
  const [take, switchTake] = useState(1);
  const [frame, seek] = useState<number>();
  const [hand, focus] = useState(false);
  const [actor, compare] = useState(url ?? currentActor?.value ?? "/recruit.glb");
  const manny = actor === "manny";
  const [missingIndex, markMissingIndex] = useState<string>();
  const options = url ? [{ label: "Character", value: url }] : actors;
  return (
    <section
      className={url ? "space-y-3 text-sm" : "mx-auto max-w-3xl space-y-4 p-4 text-sm sm:p-6"}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {url ? (
          <h3 className="font-medium">Gesture preview</h3>
        ) : (
          <h1 className="text-xl font-semibold">Gesture comparison</h1>
        )}
        <Tabs
          className="max-w-full"
          value={actor}
          onValueChange={(v) => {
            if (frame === undefined) seek(Number(slider.current?.value));
            compare(String(v));
          }}
        >
          <TabsList className="h-auto flex-wrap">
            {options.map(({ label, value }) => (
              <TabsTrigger key={value} value={value}>
                {label}
              </TabsTrigger>
            ))}
            <TabsTrigger value="manny">Original Manny</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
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
        url={manny ? `/manny-${action}${take}.glb` : actor}
        clip={manny ? undefined : action + take}
        onMissingIndex={markMissingIndex}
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
        {missingIndex === actor && (
          <strong className="block text-foreground">
            The right index finger isn’t connected to its bones. This mesh can’t point
            independently.
          </strong>
        )}
        Switch characters to compare the same frame.{" "}
        {url
          ? "Experimental stationary fit. Check hands, joints and boots before reuse."
          : "Each character uses the same animation. Inspect the hands and shoulders for stretching."}
      </p>
      {!url && (
        <a className="underline" href="/generate/examples">
          View reference images and static meshes
        </a>
      )}
    </section>
  );
}
function Examples() {
  return (
    <main className="mx-auto max-w-4xl space-y-6 p-4 text-sm sm:p-6">
      <h1 className="text-xl font-semibold">From reference to 3D</h1>
      <p className="text-muted-foreground">TRELLIS.2 · Baked PBR materials · Seed 83</p>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {__DRAFTS__.map(({ id, mesh, title, medium, actor, rig }) => (
          <article className="space-y-3" key={id}>
            <h2 className="font-medium">{title}</h2>
            <Output entry={{ id, medium, raw: title }} example={mesh} />
            {actor && rig && (
              <a className="block underline" href={`/generate/examples/${actor.toLowerCase()}`}>
                Watch the {actor} perform
              </a>
            )}
            <a className="block underline" href={`/generate/${medium.toLowerCase()}`}>
              Generate a {medium.toLowerCase()}
            </a>
          </article>
        ))}
      </div>
    </main>
  );
}
const examples = location.pathname === "/generate/examples";
document.title = currentActor ? "Gesture comparison" : examples ? "3D examples" : "Generate";
createRoot(document.getElementById("root")!).render(
  <ThemeProvider themes={themeOptions} storageKey="motion-preview">
    {(currentActor || examples) && (
      <nav
        aria-label="Generate navigation"
        className="mx-auto flex max-w-4xl items-center gap-2 px-4 pt-4 text-sm text-muted-foreground sm:px-6"
      >
        <a className="hover:underline" href="/generate/character">
          Generate
        </a>
        <span>/</span>
        <a className="hover:underline" href="/generate/examples">
          3D examples
        </a>
        {currentActor && (
          <>
            {" "}
            / <span className="text-foreground">Gestures</span>
          </>
        )}
      </nav>
    )}
    {currentActor ? <Gestures /> : examples ? <Examples /> : <DeskView />}
  </ThemeProvider>,
);
