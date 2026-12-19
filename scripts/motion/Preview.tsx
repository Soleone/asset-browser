import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Grid, OrbitControls, useGLTF } from "@react-three/drei";
import { AnimationMixer, LoopOnce, Vector3, type Mesh } from "three";
import { Pause, Play, RotateCcw, FileOutput } from "lucide-react";
import { Studio, dress } from "@/viewers/ModelView";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Checkbox } from "@/components/ui/checkbox";
import { ThemeProvider } from "@/components/soleone/theme";
import { themeOptions } from "virtual:theme-options";
import "./index.css";

declare const __TARGET__: string;
declare const __WORKSPACE__: boolean;
export type Clip = {
  name: string;
  state: string;
  stats: {
    travel_m: number;
    surface_min_m: number;
    contact_p95_mm: number | null;
    hand_overlap_frames: number[];
    forward_deg: number;
    seam_m: number;
  };
};
type Review = {
  id: string;
  prompt: string;
  clips: Clip[];
  decide: (name: string, action: string) => Promise<void>;
};

function Stage({
  urls,
  index,
  phase,
  travel,
  ready,
}: {
  urls: string[];
  index: number;
  phase: number;
  travel: boolean;
  ready: (lengths: number[]) => void;
}) {
  const models = useGLTF(urls, false, true);
  const grid = useRef<Mesh>(null);
  const players = useMemo(
    () =>
      models.map(({ scene, animations }) => {
        dress(scene, {});
        // Bind-pose bounds leave the frustum as the camera follows the animated root.
        scene.traverse((node) => {
          node.frustumCulled = false;
        });
        const mixer = new AnimationMixer(scene);
        const clip = animations[0];
        const action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
        action.clampWhenFinished = true;
        action.play();
        return {
          scene,
          action,
          mixer,
          duration: clip.duration,
          root: scene.getObjectByName("root")!,
          offset: new Vector3(),
        };
      }),
    [models],
  );
  useEffect(() => {
    ready(players.map((p) => p.duration));
  }, [players, ready]);
  const player = players[index];
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    invalidate();
  }, [player, phase, travel, invalidate]);
  useFrame(() => {
    const { scene, root, mixer, offset, action, duration } = player;
    scene.position.set(0, 0, 0);
    action.paused = false;
    mixer.setTime(phase * duration);
    root.getWorldPosition(offset);
    // Follow the horizontal root in travel view. Only the floor moves relative to the camera.
    scene.position.set(-offset.x, 0, -offset.z);
    grid.current!.position.set(travel ? -offset.x : 0, 0, travel ? -offset.z : 0);
  });
  return (
    <>
      <primitive object={player.scene} />
      <Grid
        ref={grid}
        args={[40, 40]}
        cellSize={0.5}
        sectionSize={2}
        cellColor="gray"
        sectionColor="silver"
        fadeDistance={9}
        fadeStrength={2}
      />
      <Studio resolution={64} />
      <OrbitControls
        makeDefault
        target={[0, 0.93, 0]}
        enablePan={false}
        minDistance={1.6}
        maxDistance={7}
      />
    </>
  );
}

export function Preview({ review }: { review?: Review }) {
  const takes = review ? review.clips.map((c) => Number(c.name.slice(-2))) : [17, 41];
  const urls = review
    ? review.clips.map((c) => `/motion/${review.id}/${c.name}/preview`)
    : takes.map((id) => `/Take${id}.glb`);
  const [lengths, ready] = useState<number[]>([]);
  const [index, select] = useState(0);
  const [phase, seek] = useState(0);
  const [playing, play] = useState(false);
  const [travel, move] = useState(true);
  const [rights, confirm] = useState(false);
  const [target, setTarget] = useState(__TARGET__);
  const [custom, setCustom] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [message, report] = useState("");
  const [saving, save] = useState(false);
  const duration = lengths[index] ?? 0;
  const id = takes[index];
  const clip = review?.clips[index];
  const stats = clip?.stats;
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame: number;
    function tick(now: number) {
      const step = Math.max(0, now - last) / (1000 * duration);
      last = now;
      seek((value) => Math.min(1, value + step));
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, duration]);
  useEffect(() => {
    if (phase === 1) play(false);
  }, [phase]);

  async function check(file?: File) {
    report("");
    if (!file) return;
    setCustom(true);
    setTarget("");
    try {
      if (file.size > 8 * 1024 * 1024) throw Error();
      const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      setTarget(Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join(""));
    } catch {
      setTarget("unreadable");
    }
  }
  async function write() {
    save(true);
    report("");
    try {
      const result = await fetch(
        review ? `/motion/${review.id}/${clip!.name}/export` : `/export/${id}`,
        {
          method: "POST",
          headers: {
            "X-Target": target,
            "X-Rights": rights ? "local-evaluation" : "",
          },
        },
      );
      if (!result.ok) throw Error();
      report(`Saved ${await result.text()}`);
    } catch {
      report("Export failed. Check the local server and D: drive.");
    } finally {
      save(false);
    }
  }
  const Icon = phase === 1 ? RotateCcw : playing ? Pause : Play;
  return (
    <main
      className={
        review ? "flex flex-col gap-3" : "mx-auto flex max-w-6xl flex-col gap-5 p-4 md:p-8"
      }
    >
      <header className="flex items-baseline justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{review?.prompt ?? "Idle to walk"}</h1>
        {!review && <span className="text-sm text-muted-foreground">Manny · 30 fps</span>}
      </header>
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="flex min-w-0 flex-col gap-4 lg:col-span-2">
          <div className="flex flex-wrap justify-between gap-2">
            <ButtonGroup aria-label="Animation take">
              {takes.map((n, i) => (
                <Button
                  key={n}
                  disabled={saving}
                  variant={index === i ? "secondary" : "outline"}
                  aria-pressed={index === i}
                  onClick={() => {
                    select(i);
                    report("");
                  }}
                >
                  Take {n}
                </Button>
              ))}
            </ButtonGroup>
            <ButtonGroup aria-label="Preview mode">
              {["Travel", "Stationary"].map((label, i) => (
                <Button
                  key={label}
                  variant={travel === !i ? "secondary" : "outline"}
                  aria-pressed={travel === !i}
                  onClick={() => move(!i)}
                >
                  {label}
                </Button>
              ))}
            </ButtonGroup>
          </div>
          <div
            className={
              review
                ? "relative h-96 overflow-hidden rounded-lg bg-muted"
                : "relative h-96 overflow-hidden rounded-lg bg-muted md:h-112"
            }
          >
            <Canvas
              camera={{ fov: 35, position: [3.2, 1.45, 2.1] }}
              dpr={[1, 1.5]}
              frameloop={playing ? "always" : "demand"}
            >
              <Suspense fallback={null}>
                <Stage urls={urls} index={index} phase={phase} travel={travel} ready={ready} />
              </Suspense>
            </Canvas>
            {!duration && (
              <p className="absolute inset-0 grid place-items-center">Loading motion…</p>
            )}
          </div>
          <div className="flex items-center gap-3">
            <Button
              disabled={!duration}
              variant="outline"
              onClick={() => {
                if (phase === 1) seek(0);
                play(!playing);
              }}
            >
              <Icon />
              {phase === 1 ? "Replay" : playing ? "Pause" : "Play"}
            </Button>
            <input
              type="range"
              className="min-w-0 flex-1 accent-primary"
              aria-label="Position"
              min={0}
              max={1}
              step="any"
              value={phase}
              onChange={(e) => {
                play(false);
                seek(e.target.valueAsNumber);
              }}
            />
            <output className="text-sm tabular-nums">
              {(phase * duration).toFixed(2)} / {duration.toFixed(2)} s
            </output>
          </div>
          <p className="text-sm text-muted-foreground">
            Drag to orbit. Switch takes to compare the same percentage of each clip.
          </p>
        </section>
        <aside className="flex min-w-0 flex-col gap-4 text-sm lg:border-l lg:pl-6">
          {review && clip && stats && (
            <>
              <h2 className="font-semibold">
                Take {id} · {clip.state === "kept" ? "Kept" : "For review"}
              </h2>
              <p>
                {stats.travel_m.toFixed(2)} m travel ·{" "}
                {stats.contact_p95_mm === null
                  ? "No sustained contact"
                  : `${stats.contact_p95_mm.toFixed(1)} mm/frame foot drift (p95)`}
              </p>
              <p>
                Lowest point: {(stats.surface_min_m * 1000).toFixed(1)} mm relative to floor.{" "}
                {stats.hand_overlap_frames.length} frames with hand/body overlap.
              </p>
              {stats.forward_deg > 0 && (
                <p>
                  Arms raised {stats.forward_deg}° to reduce clipping. Check the gesture from the
                  side.
                </p>
              )}
              <p>Not a verified loop. Endpoint gap: {(stats.seam_m * 100).toFixed(1)} cm.</p>
              {clip.state === "draft" && (
                <div className="flex gap-2">
                  {["keep", "discard"].map((action) => (
                    <Button
                      key={action}
                      variant={action === "keep" ? "default" : "outline"}
                      disabled={saving || !duration}
                      onClick={async () => {
                        save(true);
                        try {
                          await review.decide(clip.name, action);
                        } finally {
                          save(false);
                        }
                      }}
                    >
                      {action === "keep" ? "Keep take" : "Discard take"}
                    </Button>
                  ))}
                </div>
              )}
              <hr />
            </>
          )}
          <h2 className="font-semibold">Unreal Engine 5.9</h2>
          <div className="flex flex-col gap-1">
            <p>SKM_Manny · Full skeleton</p>
            <p className="text-muted-foreground">Verified local target: SK_Mannequin</p>
          </div>
          <details>
            <summary className="cursor-pointer">Check another skeleton</summary>
            <p className="my-2 text-muted-foreground">
              Choose SK_Mannequin.uasset. Only an exact match is supported. The file stays in your
              browser.
            </p>
            <input
              ref={fileInput}
              disabled={!target || saving}
              aria-label="Skeleton file"
              type="file"
              accept=".uasset"
              className="w-full text-xs file:mr-2 file:cursor-pointer file:underline"
              onChange={(e) => check(e.target.files?.[0])}
            />
          </details>
          {target === __TARGET__ && custom && (
            <p role="status">Exact match. This skeleton is supported.</p>
          )}
          {target !== __TARGET__ && (
            <div role="alert">
              {target ? (
                <>
                  <p>
                    {target === "unreadable"
                      ? "Could not read the skeleton file."
                      : "Unsupported skeleton."}{" "}
                    Export is disabled.
                  </p>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setTarget(__TARGET__);
                      setCustom(false);
                      fileInput.current!.value = "";
                    }}
                  >
                    Use verified target
                  </Button>
                </>
              ) : (
                "Checking skeleton…"
              )}
            </div>
          )}
          <hr />
          <p>
            Animation only. Import on the existing skeleton. The FBX keeps root travel even in
            stationary preview.
          </p>
          <label className="flex items-start gap-3">
            <Checkbox
              checked={rights}
              disabled={saving}
              onCheckedChange={(value) => {
                confirm(value);
                report("");
              }}
            />
            I have permission to use these assets for local evaluation.
          </label>
          <Button
            disabled={
              !duration || !rights || target !== __TARGET__ || saving || clip?.state === "draft"
            }
            onClick={write}
          >
            <FileOutput />
            {saving ? "Saving…" : `Export Take ${id} as FBX`}
          </Button>
          <div className="flex flex-col gap-1 text-muted-foreground">
            <p>New file in</p>
            <code className="break-all text-xs">
              D:\Supplydrop\Motion\runs\{review ? "M18" : "M14"}\exports
            </code>
          </div>
          <p role="status" className="break-all">
            {message}
          </p>
        </aside>
      </div>
    </main>
  );
}

if (!__WORKSPACE__) {
  document.title = "Idle to walk · Motion";
  createRoot(document.getElementById("root")!).render(
    <ThemeProvider themes={themeOptions} storageKey="motion-preview">
      <Preview />
    </ThemeProvider>,
  );
}
