import { Suspense, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Grid, OrbitControls, useGLTF } from "@react-three/drei";
import { AnimationMixer, LoopOnce, PerspectiveCamera, Vector3 } from "three";
import { Pause, Play, RotateCcw } from "lucide-react";
import { Studio, dress } from "@/viewers/ModelView";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { ThemeProvider } from "@/components/soleone/theme";
import { themeOptions } from "virtual:theme-options";
import "./index.css";

declare const __SERIES__: string[];
const sets = __SERIES__;
const posture = sets[0] === "KLM";
const stance = sets[0] === "LN";
const fixedPair = sets[0].length === 2;
const duration = 89 / 30;

type View = {
  id: string;
  time: number;
  left: boolean;
  detail: boolean;
  ready: (id: string) => void;
};

function Stage({ id, time, left, detail, ready }: View) {
  const { scene: model, animations } = useGLTF(`/${id}.glb`, false, true);
  const invalidate = useThree((s) => s.invalidate);
  const player = useMemo(() => {
    dress(model, {});
    model.traverse((node) => {
      node.frustumCulled = false;
    });
    const mixer = new AnimationMixer(model);
    const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    return {
      mixer,
      action,
      hand: model.getObjectByName(left ? "middle_01_l" : "middle_01_r")!,
      close: new PerspectiveCamera(31, 1, 0.01, 5),
      center: new Vector3(),
    };
  }, [model, animations, left]);
  useEffect(() => {
    ready(id);
  }, [ready, id]);
  useEffect(() => {
    invalidate();
  }, [time, detail, invalidate]);
  useFrame(({ gl, camera, scene, size }) => {
    const { mixer, action, hand, close, center } = player;
    action.paused = false;
    mixer.setTime(time);
    gl.render(scene, camera);
    if (!detail) return;
    // Render the exact same pose twice, without a second clock or a second rig.
    hand.getWorldPosition(center);
    close.position.copy(center);
    close.position.x += left ? 0.37 : -0.37;
    close.position.y += 0.12;
    close.position.z += 0.43;
    close.lookAt(center);
    const edge = Math.floor(Math.min(size.width * 0.35, size.height * 0.43));
    const x = left ? size.width - edge - 6 : 6;
    const y = size.height - edge - 6;
    gl.setScissorTest(true);
    gl.setScissor(x, y, edge, edge);
    gl.setViewport(x, y, edge, edge);
    gl.setClearColor(0x383838, 1);
    gl.render(scene, close);
    gl.setClearColor(0, 0);
    gl.setScissorTest(false);
    gl.setViewport(0, 0, size.width, size.height);
  }, 1);
  return <primitive object={model} />;
}

function Pane({ id, time, left, detail, ready, loaded }: View & { loaded: boolean }) {
  return (
    <div className="relative h-64 overflow-hidden rounded-lg bg-muted sm:h-80 md:h-88 xl:h-96 2xl:h-112">
      <Canvas
        camera={{ fov: 36, position: [left ? 2.4 : -2.4, 1.5, 2.55] }}
        dpr={[1, 1.5]}
        frameloop="demand"
      >
        <Suspense fallback={null}>
          <Stage key={id} {...{ id, time, left, detail, ready }} />
          <Studio resolution={64} />
          <Grid
            args={[12, 12]}
            cellSize={0.5}
            sectionSize={2}
            cellColor="gray"
            sectionColor="silver"
            fadeDistance={6}
          />
          <OrbitControls
            makeDefault
            target={[0, 0.95, 0.13]}
            enablePan={false}
            minDistance={1.1}
            maxDistance={6}
          />
        </Suspense>
      </Canvas>
      {!loaded && (
        <p className="absolute inset-0 grid place-items-center bg-muted">Loading {id}…</p>
      )}
    </div>
  );
}

function Compare() {
  const [group, setGroup] = useState(0);
  const [take, setTake] = useState(1);
  const [pair, setPair] = useState([sets[0][0], sets[0][1]]);
  const [readyA, loadA] = useState("");
  const [readyB, loadB] = useState("");
  const [time, seek] = useState(0);
  const [playing, play] = useState(false);
  const [detail, show] = useState(!posture && !stance);
  const loaded = [readyA, readyB].map((id, i) => id === pair[i] + take);
  const complete = time >= duration;
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame: number;
    function tick(now: number) {
      const delta = Math.max(0, now - last) / 1000;
      last = now;
      seek((value) => Math.min(duration, value + delta));
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  useEffect(() => {
    if (complete) play(false);
  }, [complete]);
  const Icon = complete ? RotateCcw : playing ? Pause : Play;
  return (
    <main className="mx-auto flex max-w-7xl flex-col gap-4 p-3 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <h1 className="text-xl font-semibold tracking-tight">Compare motion</h1>
        <div className="flex flex-wrap gap-3">
          {sets.length > 1 && (
            <ButtonGroup aria-label="Series">
              {sets.map((letters, i) => (
                <Button
                  key={letters}
                  aria-pressed={group === i}
                  variant={group === i ? "secondary" : "outline"}
                  onClick={() => {
                    if (group !== i) {
                      play(false);
                      seek(0);
                      setGroup(i);
                      setPair([letters[0], letters[i === 0 ? 1 : 2]]);
                    }
                  }}
                >
                  Series {i + 1}
                </Button>
              ))}
            </ButtonGroup>
          )}
          <ButtonGroup aria-label="Take">
            {[1, 2].map((n) => (
              <Button
                key={n}
                aria-pressed={take === n}
                variant={take === n ? "secondary" : "outline"}
                onClick={() => {
                  play(false);
                  setTake(n);
                }}
              >
                Take {n}
              </Button>
            ))}
          </ButtonGroup>
        </div>
      </header>
      <p className="text-sm">
        {stance
          ? "L: previous posture. N: planted feet and steadier hips. Compare the knees during the point, then watch the whole movement."
          : posture
            ? "K: starting take. L: less shoulder turn. M: same quieter turn, elbow closer to the body."
            : fixedPair
              ? "Which performance feels like the same character? Watch the hands, then hide the close-ups to compare the posture."
              : "What does the character do first and next? Watch both at normal speed, then compare the hands."}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {pair.map((letter, i) => (
          <section key={i} className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-medium">
                Clip {letter}
                {take}
              </h2>
              {!fixedPair && (
                <ButtonGroup aria-label={`Choose clip ${i + 1}`}>
                  {[...sets[group]].map((option) => (
                    <Button
                      key={option}
                      disabled={pair[1 - i] === option}
                      variant={letter === option ? "default" : "outline"}
                      aria-pressed={option === letter}
                      onClick={() => {
                        play(false);
                        setPair(pair.map((v, j) => (i === j ? option : v)));
                      }}
                    >
                      {option}
                    </Button>
                  ))}
                </ButtonGroup>
              )}
            </div>
            <Pane
              key={group}
              id={letter + take}
              time={time}
              left={group === 1}
              detail={detail}
              ready={i ? loadB : loadA}
              loaded={loaded[i]}
            />
          </section>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <Button
          disabled={!loaded.every(Boolean)}
          onClick={() => {
            if (complete) seek(0);
            play(!playing);
          }}
        >
          <Icon />
          {complete ? "Replay" : playing ? "Pause" : "Play"}
        </Button>
        <input
          type="range"
          className="min-w-0 flex-1 accent-primary"
          aria-label="Frame"
          min={0}
          max={89}
          value={Math.round(time * 30)}
          onChange={(e) => {
            play(false);
            seek(e.target.valueAsNumber / 30);
          }}
        />
        <output className="text-sm tabular-nums">{Math.round(time * 30)} / 89</output>
        <Button variant="outline" aria-pressed={detail} onClick={() => show(!detail)}>
          {detail ? "Hide" : "Show"} hands
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Drag to orbit. {!fixedPair && "Switch letters at the same frame."} Take 2 repeats the
        comparison with a different performance.
      </p>
    </main>
  );
}

document.title = "Compare motion";
createRoot(document.getElementById("root")!).render(
  <ThemeProvider themes={themeOptions} storageKey="motion-preview">
    <Compare />
  </ThemeProvider>,
);
