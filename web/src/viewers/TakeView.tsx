import { OrbitControls, useGLTF } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { Grid3x3 } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { type Mesh, type MeshStandardMaterial, type Object3D, Texture } from "three";
import { IconButton } from "@/Tip";
import { Fit, Studio } from "@/viewers/ModelView";

/** A mesh that isn't in the catalog yet, straight from its file, lit like Browse's viewer. It draws only when something changes. */
export default function TakeView({ url }: { url: string }) {
  const [wireframe, setWireframe] = useState(false);
  return (
    <div className="relative size-full">
      <Canvas frameloop="demand" camera={{ fov: 35 }} resize={{ offsetSize: true }}>
        <Suspense fallback={null}>
          <Fit refit={url} still>
            <Take url={url} wireframe={wireframe} />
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
    </div>
  );
}

function Take({ url, wireframe }: { url: string; wireframe: boolean }) {
  const { scene } = useGLTF(url, false, true);
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    scene.traverse((object) => {
      const material = (object as Mesh).material as MeshStandardMaterial | undefined;
      if (material) material.wireframe = wireframe;
    });
    invalidate();
  }, [scene, wireframe, invalidate]);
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
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const material = mesh.material as MeshStandardMaterial;
    for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
    material.dispose();
  });
}
