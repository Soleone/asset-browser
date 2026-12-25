import { Grid, OrbitControls, useGLTF } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Pause, Play, Snail } from "lucide-react";
import { use, useEffect, useMemo, useRef, useState } from "react";
import {
  type AnimationAction,
  AnimationClip,
  AnimationMixer,
  type Group,
  type Object3D,
  type SkinnedMesh,
} from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { type Asset } from "@/api";
import { FPS, type Cue, canAudition, plan, readMotion, remarks } from "@/audition";
import { IconButton } from "@/Tip";
import { Button } from "@/components/ui/button";
import { fitClip } from "@/viewers/fit-clip";
import { Fit, type Materials, Studio, WithMaterials, dress, sceneOf } from "@/viewers/ModelView";

/** Roles that end with no foot on the ground, so none can slide. */
const UNPLANTED = ["Jump", "Fall", "Death"];

export type Step = { role: string; url: string };

/** A character going through its clips in order, over a floor that shows whether the feet stay put. */
export default function AuditionView({ character, steps }: { character: Asset; steps: Step[] }) {
  const scene = use(sceneOf(character));
  const file = useGLTF(scene.model!, false, true);
  const urls = useMemo(() => [...new Set(steps.map((step) => step.url))], [steps]);
  const files = useGLTF(urls, false, true);
  const body = useMemo(() => cloneSkinned(file.scene), [file]);
  useEffect(
    () => () => {
      body.traverse((object) => (object as SkinnedMesh).skeleton?.dispose());
    },
    [body],
  );
  const able = canAudition(body);
  const played = useMemo(() => {
    if (!able) return null;
    const fitted = files.map((clip) => fitClip(clip.animations[0], clip, file));
    const motions = fitted.map((clip) => readMotion(body, clip));
    const order = steps.map((step) => urls.indexOf(step.url));
    // The floor moves instead of the character, so the clips only pose it.
    const clips = fitted.map(
      ({ name, duration, tracks }) =>
        new AnimationClip(
          name,
          duration,
          tracks.filter((track) => track.name !== "root.position"),
        ),
    );
    return {
      clips,
      order,
      speeds: order.map((i) => motions[i].velocity.length()),
      notes: remarks(new Map(steps.map(({ role }, i) => [role, motions[order[i]]]))),
      ...plan(order.map((i) => motions[i])),
    };
  }, [able, body, file, files, steps, urls]);
  const [paused, setPaused] = useState(false);
  const [slow, setSlow] = useState(false);
  const [at, setAt] = useState(0);
  // A new object each time, so the same step can be asked for twice.
  const [jump, setJump] = useState({ cue: 0 });
  if (!played)
    return (
      <p className="text-sm text-muted-foreground">
        Only characters with the bones of Epic's mannequin can play clips together.
      </p>
    );
  return (
    <div className="flex flex-col gap-3">
      <div className="relative">
        <Canvas
          className="aspect-square w-full rounded-lg bg-muted"
          frameloop={paused ? "demand" : "always"}
          camera={{ fov: 35 }}
          resize={{ offsetSize: true }}
        >
          <WithMaterials scene={scene}>
            {(materials) => (
              <Performer
                body={body}
                materials={materials}
                played={played}
                jump={jump}
                paused={paused}
                speed={paused ? 0 : slow ? 0.25 : 1}
                onStep={setAt}
              />
            )}
          </WithMaterials>
          <Studio />
          <OrbitControls makeDefault />
        </Canvas>
        <div className="absolute top-2 right-2 flex gap-0.5 rounded-lg bg-background/80 p-0.5 backdrop-blur">
          <IconButton
            label="Slow motion"
            size="icon-sm"
            variant={slow ? "secondary" : "ghost"}
            onClick={() => setSlow((on) => !on)}
          >
            <Snail />
          </IconButton>
          <IconButton
            label={paused ? "Play" : "Pause"}
            size="icon-sm"
            variant="ghost"
            onClick={() => setPaused((on) => !on)}
          >
            {paused ? <Play /> : <Pause />}
          </IconButton>
        </div>
      </div>
      <ol aria-label="Clips in order" className="flex flex-wrap gap-1">
        {steps.map((step, i) => (
          <li key={i}>
            <Button
              size="sm"
              variant={i === at ? "secondary" : "ghost"}
              aria-current={i === at ? "step" : undefined}
              onClick={() => setJump({ cue: played.cues.findIndex((cue) => cue.step === i) })}
            >
              {step.role}
              {played.speeds[i] > 0.2 && (
                <span className="text-muted-foreground tabular-nums">
                  {played.speeds[i].toFixed(1)} m/s
                </span>
              )}
            </Button>
          </li>
        ))}
      </ol>
      {played.switches.length > 0 && (
        <ul
          aria-label="Switches"
          className="grid gap-x-4 gap-y-1 text-sm text-muted-foreground sm:grid-cols-2"
        >
          {played.switches.map(
            ({ slide }, i) =>
              !UNPLANTED.includes(steps[i].role) && (
                <li key={i} className="tabular-nums">
                  {steps[i].role} to {steps[(i + 1) % steps.length].role.toLowerCase()}: feet slide{" "}
                  {Math.round(slide * 100)} cm
                </li>
              ),
          )}
        </ul>
      )}
      {played.notes.length > 0 && (
        <ul aria-label="Worth a look" className="flex flex-col gap-1 text-sm">
          {played.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Performer({
  body,
  materials,
  played: { clips, order, cues, travel },
  jump,
  paused,
  speed,
  onStep,
}: {
  body: Object3D;
  materials: Materials;
  played: ReturnType<typeof plan> & { clips: AnimationClip[]; order: number[] };
  jump: { cue: number };
  paused: boolean;
  speed: number;
  onStep: (step: number) => void;
}) {
  const floor = useRef<Group>(null);
  const actions = useRef<AnimationAction[]>([]);
  const step = useRef(-1);
  const time = useRef(0);
  const dirty = useRef(true);
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    time.current = jump.cue / FPS;
    dirty.current = true;
    invalidate();
  }, [jump, invalidate]);
  useEffect(() => {
    dress(body, materials);
    invalidate();
  }, [body, materials, invalidate]);
  useEffect(() => {
    const mixer = new AnimationMixer(body);
    actions.current = clips.map((clip) => mixer.clipAction(clip).play());
    dirty.current = true;
    invalidate();
    return () => {
      actions.current = [];
      mixer.stopAllAction();
      mixer.uncacheRoot(body);
    };
  }, [body, clips, invalidate]);
  useFrame((_, delta) => {
    if (!actions.current.length || !floor.current) return;
    if (speed === 0 && !dirty.current) return;
    dirty.current = false;
    // A tab that was hidden goes on where it was.
    time.current += Math.min(delta, 0.1) * speed;
    const laps = Math.floor((time.current * FPS) / cues.length);
    const moment = time.current * FPS - laps * cues.length;
    const cue: Cue = cues[Math.floor(moment)];
    const rest = moment % 1;
    for (const action of actions.current) action.setEffectiveWeight(0);
    const pose = (clip: number, frame: number, weight: number) => {
      const action = actions.current[order[clip]];
      action.time = Math.min((frame + rest) / FPS, clips[order[clip]].duration);
      action.setEffectiveWeight(weight);
    };
    pose(cue.step, cue.frame, 1 - (cue.next?.weight ?? 0));
    if (cue.next) pose(cue.next.step, cue.next.frame, cue.next.weight);
    actions.current[0].getMixer().update(0);
    const next = cues[Math.floor(moment) + 1]?.root ?? travel;
    const place = cue.root.clone().lerp(next, rest).addScaledVector(travel, laps);
    // The grid repeats every meter, so it only ever moves within one.
    floor.current.position.set(-place.x % 1, 0, -place.z % 1);
    if (step.current !== cue.step) onStep((step.current = cue.step));
  });
  return (
    // Seen from the side a little, where a sliding foot shows.
    <group rotation-y={Math.PI / 4}>
      <Fit refit={body} still={paused}>
        <primitive object={body} />
      </Fit>
      <group ref={floor}>
        <Grid
          infiniteGrid
          cellSize={0.25}
          sectionSize={1}
          cellColor="#8a8a8a"
          sectionColor="#6a6a6a"
          cellThickness={0.6}
          sectionThickness={1}
          fadeDistance={9}
        />
      </group>
    </group>
  );
}
