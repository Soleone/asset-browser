import { OrbitControls, useAnimations, useGLTF } from "@react-three/drei";
import { Canvas, type ThreeEvent, useThree } from "@react-three/fiber";
import { Grid3x3 } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import {
  type BufferAttribute,
  Color,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  type SkinnedMesh,
  Texture,
  type Vector3,
} from "three";
import type { Mark } from "@/api";
import { IconButton } from "@/Tip";
import { ClipSelect } from "@/viewers/ClipSelect";
import { Fit, Studio } from "@/viewers/ModelView";

/** While this is set, a click on the mesh marks a spot. */
export type Marking = { marks: Mark[]; radius: number; onMark: (mark: Mark) => void };
const markColor = new Color("red");

/** A mesh that isn't in the catalog yet, straight from its file, lit like Browse's viewer. It draws only when something changes, or while a clip plays. */
export default function TakeView({
  url,
  clips,
  marking,
}: {
  url: string;
  clips?: string[];
  marking?: Marking;
}) {
  const [clip, setClip] = useState(clips?.[0]);
  const [wireframe, setWireframe] = useState(false);
  return (
    <div className="relative size-full">
      <Canvas
        frameloop={clip ? "always" : "demand"}
        camera={{ fov: 35 }}
        resize={{ offsetSize: true }}
      >
        <Suspense fallback={null}>
          <Fit refit={`${url}|${clip}`} still={!clip}>
            <Take url={url} clip={clip} wireframe={wireframe} marking={marking} />
          </Fit>
        </Suspense>
        <Studio />
        {/* A view that keeps turning after a drag would move the spot away from the pointer. */}
        <OrbitControls makeDefault enableDamping={!marking} />
      </Canvas>
      <div className="absolute top-2 right-2 rounded-lg bg-background/80 p-0.5">
        <IconButton
          label="Wireframe"
          size="icon-sm"
          variant={wireframe ? "secondary" : "ghost"}
          onClick={() => setWireframe((on) => !on)}
        >
          <Grid3x3 />
        </IconButton>
      </div>
      {clips && clip && <ClipSelect clips={clips} value={clip} onChange={setClip} />}
    </div>
  );
}

function Take({
  url,
  clip,
  wireframe,
  marking,
}: {
  url: string;
  clip?: string;
  wireframe: boolean;
  marking?: Marking;
}) {
  const { scene, animations } = useGLTF(url, false, true);
  const { actions } = useAnimations(animations, scene);
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    scene.traverse((object) => {
      const material = (object as Mesh).material as MeshStandardMaterial | undefined;
      if (material) material.wireframe = wireframe;
    });
    invalidate();
  }, [scene, wireframe, invalidate]);
  useEffect(() => {
    const action = clip && actions[clip];
    if (!action) return;
    action.reset().play();
    return () => void action.stop();
  }, [actions, clip]);
  // A take carries 4K textures, about 200 MB once decoded, and the loader would keep every one ever opened.
  useEffect(
    () => () => {
      useGLTF.clear(url);
      release(scene);
    },
    [url, scene],
  );
  const marks = marking?.marks;
  useEffect(() => {
    if (!marks?.length) return;
    const restore = tint(scene, marks);
    invalidate();
    return () => {
      restore();
      invalidate();
    };
  }, [scene, marks, invalidate]);
  const [pointer, setPointer] = useState<Vector3 | null>(null);
  if (!marking) return <primitive object={scene} />;
  return (
    <>
      <primitive
        object={scene}
        onPointerMove={(event: ThreeEvent<PointerEvent>) => setPointer(event.point)}
        onPointerOut={() => setPointer(null)}
        onClick={({ delta, point }: ThreeEvent<MouseEvent>) => {
          // Dragging turns the view and ends in a click too.
          if (delta > 4) return;
          marking.onMark([point.x, point.y, point.z, marking.radius]);
        }}
      />
      {pointer && (
        // It must not be what the pointer hits.
        <mesh position={pointer} raycast={() => null}>
          <sphereGeometry args={[marking.radius, 32, 16]} />
          <meshBasicMaterial color={markColor} transparent opacity={0.3} depthWrite={false} />
        </mesh>
      )}
    </>
  );
}

/** Colors everything within the marks, which is what a touch-up changes. Returns what undoes it. */
function tint(scene: Object3D, marks: Mark[]) {
  const undo: (() => void)[] = [];
  scene.traverse((object) => {
    const { geometry } = object as Mesh;
    const colors = geometry?.getAttribute("color") as BufferAttribute | undefined;
    if (!colors) return;
    const points = geometry.getAttribute("position");
    const before = colors.array.slice();
    for (let i = 0; i < points.count; i++) {
      const inside = marks.some(
        ([x, y, z, radius]) =>
          (points.getX(i) - x) ** 2 + (points.getY(i) - y) ** 2 + (points.getZ(i) - z) ** 2 <
          radius ** 2,
      );
      if (inside) colors.setXYZ(i, markColor.r, markColor.g, markColor.b);
    }
    colors.needsUpdate = true;
    undo.push(() => {
      colors.array.set(before);
      colors.needsUpdate = true;
    });
  });
  return () => undo.forEach((restore) => restore());
}

function release(scene: Object3D) {
  scene.traverse((object) => {
    (object as SkinnedMesh).skeleton?.dispose();
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials as MeshStandardMaterial[]) {
      if (!material) continue;
      for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
      material.dispose();
    }
  });
}
