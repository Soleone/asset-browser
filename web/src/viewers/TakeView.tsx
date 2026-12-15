import { OrbitControls, useGLTF } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { Grid3x3 } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import type { Mesh, MeshStandardMaterial } from "three";
import { IconButton } from "@/Tip";
import { Fit, Studio } from "@/viewers/ModelView";

/** A mesh that isn't in the catalog yet, straight from its file, lit like Browse's viewer. */
export default function TakeView({ url }: { url: string }) {
  const [wireframe, setWireframe] = useState(false);
  return (
    <div className="relative size-full">
      <Canvas camera={{ fov: 35 }} resize={{ offsetSize: true }}>
        <Suspense fallback={null}>
          <Fit refit={url}>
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
  useEffect(
    () =>
      scene.traverse((object) => {
        const material = (object as Mesh).material as MeshStandardMaterial | undefined;
        if (material) material.wireframe = wireframe;
      }),
    [scene, wireframe],
  );
  return <primitive object={scene} />;
}
