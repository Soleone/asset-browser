import { OrbitControls, useAnimations, useGLTF } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { Grid3x3 } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import {
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  type SkinnedMesh,
  Texture,
} from "three";
import { IconButton } from "@/Tip";
import { ClipSelect } from "@/viewers/ClipSelect";
import { Fit, Studio } from "@/viewers/ModelView";

/** A mesh that isn't in the catalog yet, straight from its file, lit like Browse's viewer. It draws only when something changes, or while a clip plays. */
export default function TakeView({ url, clips }: { url: string; clips?: string[] }) {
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
            <Take url={url} clip={clip} wireframe={wireframe} />
          </Fit>
        </Suspense>
        <Studio />
        <OrbitControls makeDefault />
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

function Take({ url, clip, wireframe }: { url: string; clip?: string; wireframe: boolean }) {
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
  return <primitive object={scene} />;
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
