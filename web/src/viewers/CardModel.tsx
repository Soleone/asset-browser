import { useGLTF } from "@react-three/drei";
import { createPortal } from "@react-three/fiber";
import { use, useLayoutEffect, useMemo } from "react";
import {
  AnimationMixer,
  type Bone,
  Box3,
  type Material,
  type Mesh,
  PerspectiveCamera,
  Scene,
  type SkinnedMesh,
  Sphere,
  Vector3,
} from "three";
import { clone } from "three/examples/jsm/utils/SkeletonUtils.js";
import { assetKey } from "@/api";
import type { Previewed } from "@/BrowsePreview";
import { type Materials, WithMaterials, bareSkeleton, sceneOf, usePinGltf } from "./ModelView";
import { fitClip, inView } from "@/viewers/fit-clip";

export type CardView = {
  scene: Scene;
  camera: PerspectiveCamera;
  advance?: (delta: number) => void;
};
type RegisterView = (key: string, view: CardView) => (() => void) | undefined;

export function CardModel({ asset, register }: { asset: Previewed; register: RegisterView }) {
  const data = use(sceneOf(asset));
  const url = data.model ?? data.animation;
  const scene = useMemo(() => new Scene(), []);
  const camera = useMemo(() => new PerspectiveCamera(35), []);
  if (!url) return null;
  return createPortal(
    <>
      <directionalLight position={[3, 6, 4]} intensity={1.5} />
      <WithMaterials scene={data}>
        {(materials) => (
          <CardScene
            assetId={assetKey(asset)}
            url={url}
            clipUrl={data.animation ?? (data.clip ? url : null)}
            clipName={data.clip}
            materials={materials}
            scene={scene}
            camera={camera}
            register={register}
          />
        )}
      </WithMaterials>
    </>,
    scene,
  );
}

function CardScene({
  assetId,
  url,
  clipUrl,
  clipName,
  materials,
  scene,
  camera,
  register,
}: {
  assetId: string;
  url: string;
  clipUrl: string | null;
  /** Which of its animations plays, the first without. */
  clipName?: string;
  materials: Materials;
  scene: Scene;
  camera: PerspectiveCamera;
  register: RegisterView;
}) {
  const file = useGLTF(url, false, true);
  const { scene: source } = file;
  const clipFile = useGLTF(clipUrl ?? url, false, true);
  usePinGltf(url, source);
  usePinGltf(clipUrl ?? url, clipFile.scene);
  const clip = useMemo(() => {
    const { animations } = clipFile;
    const clip = animations.find(({ name }) => name === clipName) ?? animations[0];
    return clipUrl && clip ? inView(fitClip(clip, clipFile, file)) : undefined;
  }, [clipUrl, clipName, clipFile, file]);
  // Several cards can animate the same mesh. Share loader assets, not bones, mixer or material state.
  const model = useMemo(() => clone(source), [source]);
  const skeleton = useMemo(() => bareSkeleton(model), [model]);
  const mixer = useMemo(() => new AnimationMixer(model), [model]);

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
    const distance = (Math.max(radius, 0.01) * 1.2) / Math.sin((camera.fov * Math.PI) / 360);
    camera.position.copy(center).add(new Vector3(0.4, 0.35, 1).setLength(distance));
    camera.lookAt(center);
    Object.assign(camera, { near: distance / 100, far: distance * 100 });
    camera.updateProjectionMatrix();
    const unregister =
      !bounds.isEmpty() &&
      register(assetId, {
        scene,
        camera,
        advance: clip ? (delta) => mixer.update(delta) : undefined,
      });
    return () => {
      if (unregister) unregister();
      mixer.stopAllAction();
      for (const [mesh, material] of original) mesh.material = material;
      for (const material of copies.values()) material.dispose();
      model.traverse((object) => (object as SkinnedMesh).skeleton?.dispose());
      skeleton?.dispose();
    };
  }, [assetId, camera, clip, materials, mixer, model, register, scene, skeleton]);
  return (
    <>
      <primitive object={model} />
      {skeleton && <primitive object={skeleton} />}
    </>
  );
}
