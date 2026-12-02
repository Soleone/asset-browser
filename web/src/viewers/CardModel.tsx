import { useGLTF } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Suspense, use, useLayoutEffect, useMemo, useState } from "react";
import {
  AnimationMixer,
  type Bone,
  Box3,
  type Material,
  type Mesh,
  type PerspectiveCamera,
  type SkinnedMesh,
  Sphere,
  Vector3,
} from "three";
import { clone } from "three/examples/jsm/utils/SkeletonUtils.js";
import { type Asset } from "@/api";
import { type Materials, Studio, WithMaterials, bareSkeleton, sceneOf } from "./ModelView";

export default function CardModel({ asset }: { asset: Asset }) {
  const scene = use(sceneOf(asset));
  const url = scene.model ?? scene.animation;
  const [ready, setReady] = useState(false);
  if (!url) return null;
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 bg-muted ${ready ? "" : "invisible"}`}
    >
      <Canvas camera={{ fov: 35 }} dpr={1} frameloop={scene.animation ? "always" : "demand"}>
        <Suspense fallback={null}>
          <Studio resolution={64} />
          <WithMaterials scene={scene}>
            {(materials) => (
              <CardScene
                url={url}
                clipUrl={scene.animation}
                materials={materials}
                onReady={setReady}
              />
            )}
          </WithMaterials>
        </Suspense>
      </Canvas>
    </div>
  );
}

function CardScene({
  url,
  clipUrl,
  materials,
  onReady,
}: {
  url: string;
  clipUrl: string | null;
  materials: Materials;
  onReady: (ready: boolean) => void;
}) {
  const { scene: source } = useGLTF(url, false, true);
  const { animations } = useGLTF(clipUrl ?? url, false, true);
  const clip = clipUrl ? animations[0] : undefined;
  // Several cards can animate the same mesh. Share loader assets, not bones, mixer or material state.
  const model = useMemo(() => clone(source), [source]);
  const skeleton = useMemo(() => bareSkeleton(model), [model]);
  const mixer = useMemo(() => new AnimationMixer(model), [model]);
  const get = useThree((state) => state.get);

  useLayoutEffect(() => {
    const copies = new Map<Material, Material>();
    const original = new Map<Mesh, Mesh["material"]>();
    const copy = (own: Material) => {
      const material = materials[own.name] ?? own;
      if (!copies.has(material)) {
        const local = material.clone();
        if ("wireframe" in local) local.wireframe = false;
        copies.set(material, local);
      }
      return copies.get(material)!;
    };
    model.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      original.set(mesh, mesh.material);
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(copy) : copy(mesh.material);
    });
    if (clip) mixer.clipAction(clip).play();
    mixer.update(0);
    model.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(model, true);
    model.traverse((object) => {
      if ((object as Bone).isBone) bounds.expandByPoint(object.getWorldPosition(new Vector3()));
    });
    const { center, radius } = bounds.getBoundingSphere(new Sphere());
    const camera = get().camera as PerspectiveCamera;
    const distance = (Math.max(radius, 0.01) * 1.2) / Math.sin((camera.fov * Math.PI) / 360);
    camera.position.copy(center).add(new Vector3(0.4, 0.35, 1).setLength(distance));
    camera.lookAt(center);
    camera.near = distance / 100;
    camera.far = distance * 100;
    camera.updateProjectionMatrix();
    onReady(!bounds.isEmpty());
    return () => {
      mixer.stopAllAction();
      for (const [mesh, material] of original) mesh.material = material;
      for (const material of copies.values()) material.dispose();
      model.traverse((object) => (object as SkinnedMesh).skeleton?.dispose());
      skeleton?.dispose();
    };
  }, [clip, get, materials, mixer, model, onReady, skeleton]);

  useFrame((_, delta) => {
    if (clip) mixer.update(delta);
  });
  return (
    <>
      <primitive object={model} />
      {skeleton && <primitive object={skeleton} />}
    </>
  );
}
