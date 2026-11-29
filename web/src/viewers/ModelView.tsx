import {
  ContactShadows,
  Environment,
  Lightformer,
  OrbitControls,
  useAnimations,
  useGLTF,
  useTexture,
} from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  type Bone,
  Box3,
  type Group,
  type Mesh,
  MeshStandardMaterial,
  type PerspectiveCamera,
  SRGBColorSpace,
  SkeletonHelper,
  Sphere,
  type Texture,
  Vector2,
  Vector3,
} from "three";
import { type Asset, type Scene, loadScene } from "@/api";
import { Thumb } from "@/Thumb";
import { Button } from "@/components/ui/button";

type Materials = Record<string, MeshStandardMaterial>;

// The 3D viewer and three.js load only when a panel shows a model, an animation or a material.
export default function ModelView({ asset }: { asset: Asset }) {
  const [scene, setScene] = useState<Scene | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [person, setPerson] = useState(false);
  useEffect(() => {
    void loadScene(asset).then(setScene);
  }, [asset]);
  const sphere = asset.kind === "material";
  const maps = Object.values(scene?.materials ?? {});
  if (!scene || (sphere && !maps.some((m) => Object.keys(m).length)))
    return (
      <div className="overflow-hidden rounded-lg">
        <Thumb asset={asset} />
      </div>
    );
  const url = scene.model ?? scene.animation;
  return (
    <div className="flex flex-col gap-2">
      <Canvas className="aspect-square w-full rounded-lg bg-muted" camera={{ fov: 35 }}>
        <Suspense fallback={null}>
          <Fit refit={person}>
            <WithMaterials scene={scene}>
              {(materials) =>
                sphere ? (
                  <mesh material={Object.values(materials)[0]}>
                    <sphereGeometry args={[0.5, 64, 32]} />
                  </mesh>
                ) : (
                  url && (
                    <Model
                      url={url}
                      clipUrl={scene.animation ?? url}
                      materials={materials}
                      wireframe={wireframe}
                      person={person}
                    />
                  )
                )
              }
            </WithMaterials>
          </Fit>
        </Suspense>
        {/* A local studio instead of a downloaded HDR, so metals have something to reflect offline. */}
        <directionalLight position={[3, 6, 4]} intensity={1.5} />
        <Environment resolution={256}>
          <Lightformer intensity={2} position={[0, 5, -9]} scale={[10, 10, 1]} />
          <Lightformer
            intensity={1.5}
            position={[-6, 2, 2]}
            rotation-y={Math.PI / 2}
            scale={[20, 4, 1]}
          />
          <Lightformer
            intensity={1.5}
            position={[6, 2, 2]}
            rotation-y={-Math.PI / 2}
            scale={[20, 4, 1]}
          />
          <Lightformer intensity={1} position={[0, 2, 8]} rotation-y={Math.PI} scale={[10, 4, 1]} />
        </Environment>
        <OrbitControls makeDefault />
      </Canvas>
      {!sphere && (
        <div className="flex gap-2">
          <Button
            variant={wireframe ? "secondary" : "outline"}
            onClick={() => setWireframe((w) => !w)}
          >
            Wireframe
          </Button>
          <Button variant={person ? "secondary" : "outline"} onClick={() => setPerson((p) => !p)}>
            Person for scale
          </Button>
        </div>
      )}
    </div>
  );
}

// Frames what was drawn once it has been posed. Precise bounds apply the skeleton, which compressed skinned meshes need:
// their vertices keep their real size only in the bind matrix. A bare skeleton has no vertices, so its bones count.
function Fit({ refit, children }: { refit: unknown; children: ReactNode }) {
  const group = useRef<Group>(null);
  const frames = useRef(0);
  const [floor, setFloor] = useState<{ y: number; size: number } | null>(null);
  useEffect(() => void (frames.current = 0), [refit]);
  useFrame((state) => {
    const camera = state.camera as PerspectiveCamera;
    const controls = state.controls as unknown as { target: Vector3; update(): void } | null;
    // The first frames draw the bind pose before the animation has moved the bones.
    if (++frames.current !== 3 || !group.current || !controls) return;
    const box = new Box3().setFromObject(group.current, true);
    group.current.traverse((object) => {
      if ((object as Bone).isBone) box.expandByPoint(object.getWorldPosition(new Vector3()));
    });
    const sphere = box.getBoundingSphere(new Sphere());
    const distance = (sphere.radius * 1.15) / Math.sin((camera.fov * Math.PI) / 360);
    camera.position
      .copy(sphere.center)
      .add(new Vector3(0, 0.35, 1).normalize().multiplyScalar(distance));
    camera.near = distance / 100;
    camera.far = distance * 100;
    camera.updateProjectionMatrix();
    controls.target.copy(sphere.center);
    controls.update();
    setFloor({ y: box.min.y, size: sphere.radius * 4 });
  });
  return (
    <>
      <group ref={group}>{children}</group>
      {floor && (
        <ContactShadows
          position-y={floor.y}
          scale={floor.size}
          far={floor.size / 4}
          opacity={0.5}
        />
      )}
    </>
  );
}

function WithMaterials({
  scene,
  children,
}: {
  scene: Scene;
  children: (materials: Materials) => React.ReactNode;
}) {
  const urls = useMemo(
    () => [...new Set(Object.values(scene.materials).flatMap((maps) => Object.values(maps)))],
    [scene],
  );
  const textures = useTexture(urls);
  const materials = useMemo(() => {
    const byUrl = new Map(urls.map((url, i) => [url, textures[i]]));
    return Object.fromEntries(
      Object.entries(scene.materials).map(([name, maps]) => [name, standard(maps, byUrl)]),
    );
  }, [scene, urls, textures]);
  return children(materials);
}

function standard(maps: Record<string, string>, textures: Map<string, Texture>) {
  const get = (map: string) => {
    const texture = maps[map] ? textures.get(maps[map]) : undefined;
    // glTF UVs start at the top left.
    if (texture) texture.flipY = false;
    return texture ?? null;
  };
  const material = new MeshStandardMaterial({ roughness: 1, metalness: maps.orm ? 1 : 0 });
  material.map = get("baseColor");
  if (material.map) material.map.colorSpace = SRGBColorSpace;
  material.normalMap = get("normal");
  // Unreal normal maps point green down (DirectX), three.js expects green up.
  material.normalScale = new Vector2(1, -1);
  // ORM packs ambient occlusion, roughness and metalness into R, G and B, the channels three.js reads.
  material.aoMap = material.roughnessMap = material.metalnessMap = get("orm");
  return material;
}

const PERSON_HEIGHT = 1.8;

function Model({
  url,
  clipUrl,
  materials,
  wireframe,
  person,
}: {
  url: string;
  clipUrl: string;
  materials: Materials;
  wireframe: boolean;
  person: boolean;
}) {
  const { scene } = useGLTF(url, false, true);
  // An animation plays on its mesh; without one, clipUrl is url itself and the clip plays on the bare skeleton.
  const clip = useGLTF(clipUrl, false, true).animations[0];
  const { mixer } = useAnimations(clip ? [clip] : [], scene);
  useEffect(() => {
    if (!clip) return;
    mixer.clipAction(clip, scene).play();
    return () => void mixer.stopAllAction();
  }, [mixer, clip, scene]);
  useEffect(() => {
    scene.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      const own = mesh.material as MeshStandardMaterial;
      mesh.material = materials[own.name] ?? own;
      (mesh.material as MeshStandardMaterial).wireframe = wireframe;
    });
  }, [scene, materials, wireframe]);
  const helper = useMemo(() => {
    let hasMesh = false;
    scene.traverse((object) => void (hasMesh ||= (object as Mesh).isMesh));
    // An animation without a mesh to play on shows its bare skeleton.
    return hasMesh ? null : new SkeletonHelper(scene);
  }, [scene]);
  // Measured once the model has been drawn and posed, with precise bounds for the reason Fit gives.
  const bounds = useMemo(
    () => (person ? new Box3().setFromObject(scene, true) : null),
    [scene, person],
  );
  return (
    <>
      <primitive object={scene} />
      {helper && <primitive object={helper} />}
      {bounds && (
        <mesh position={[bounds.max.x + 0.4, bounds.min.y + PERSON_HEIGHT / 2, 0]}>
          <capsuleGeometry args={[0.22, PERSON_HEIGHT - 0.44]} />
          <meshStandardMaterial transparent opacity={0.35} />
        </mesh>
      )}
    </>
  );
}
