import {
  ContactShadows,
  Environment,
  Lightformer,
  OrbitControls,
  useAnimations,
  useGLTF,
  useTexture,
} from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bone as BoneIcon, Clapperboard, Grid3x3, Ruler } from "lucide-react";
import { type ReactNode, Suspense, use, useEffect, useMemo, useRef, useState } from "react";
import {
  type Bone,
  Box3,
  type Group,
  type Mesh,
  MeshStandardMaterial,
  type Object3D,
  type PerspectiveCamera,
  SRGBColorSpace,
  SkeletonHelper,
  type SkinnedMesh,
  Sphere,
  type Texture,
  Vector2,
  Vector3,
} from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import {
  type Asset,
  type Scene,
  assetKey,
  generatedMesh,
  loadMannequin,
  loadScene,
  animationCandidates,
  lastMesh,
  selectAnimationMesh,
  setCandidate,
} from "@/api";
import { Thumb } from "@/Thumb";
import { IconButton } from "@/Tip";
import { AnchoredSelectContent, OverlaySelectTrigger } from "@/components/variants/select";
import { Select, SelectItem, SelectValue } from "@/components/ui/select";
import { ClipSelect } from "@/viewers/ClipSelect";
import { fitClip, onTheSpot } from "@/viewers/fit-clip";

export type Materials = Record<string, MeshStandardMaterial>;

// Skeletal meshes marked to show animations from other packs, and the mesh animations last played on, as asset keys.
// Every animation tries the last mesh, so stepping through animations keeps it wherever it fits.
export const sceneOf = (asset: Asset) =>
  asset.kind === "animation"
    ? loadScene(asset, lastMesh(), animationCandidates())
    : loadScene(asset, null, []);
// A slot's baked material is a small glTF ("material"); a slot without one has its textures by map.
const textureUrls = (scene: Scene) => [
  ...new Set(
    Object.values(scene.materials).flatMap(({ material: _material, ...maps }) =>
      Object.values(maps),
    ),
  ),
];
const bakedUrls = (scene: Scene) => [
  ...new Set(
    Object.values(scene.materials).flatMap(({ material }) => (material ? [material] : [])),
  ),
];
// A material with neither has nothing to draw.
export const plain = (scene: Scene) =>
  !Object.values(scene.materials).some((maps) => Object.keys(maps).length);

// The 3D viewer and three.js load only when a panel shows a model, an animation or a material. It stays mounted while
// stepping through assets and keeps showing the last model until the next one has loaded, and loads the neighbours
// ahead so stepping to them is instant.
export default function ModelView({ asset, neighbours }: { asset: Asset; neighbours: Asset[] }) {
  const [pending, setPending] = useState<Scene | null>(null);
  const [shown, setShown] = useState<Scene | null>(null);
  const [ahead, setAhead] = useState<Scene[]>([]);
  const [chosen, setChosen] = useState(0);
  const [candidates, setCandidates] = useState(animationCandidates);
  const [clip, setClip] = useState<string>();
  const [wireframe, setWireframe] = useState(false);
  const [person, setPerson] = useState(false);
  // The mannequin's model once it has loaded; until then, or when no pack has one, a capsule stands in.
  const [mannequin, setMannequin] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void sceneOf(asset).then((scene) => current && setPending(scene));
    return () => {
      current = false;
    };
  }, [asset, chosen]);
  useEffect(() => {
    void Promise.all(neighbours.map(sceneOf)).then(setAhead);
  }, [neighbours]);
  const choose = (mesh: string) => {
    selectAnimationMesh(mesh);
    setChosen((n) => n + 1);
  };
  const candidate = candidates.includes(assetKey(asset));
  const toggleCandidate = () => {
    setCandidates(setCandidate(assetKey(asset), !candidate));
    if (!candidate) selectAnimationMesh(assetKey(asset));
  };
  const sphere = shown !== null && !shown.model && !shown.animation;
  const bare = sphere && plain(shown);
  const url = shown?.model ?? shown?.animation;
  const ownClips = Object.keys(generatedMesh(asset)?.clips ?? {});
  const meshes = pending?.meshes ?? [];
  return (
    <div className="relative">
      <Canvas
        className={`aspect-square w-full rounded-lg bg-muted transition-opacity ${pending !== shown ? "opacity-60" : ""}`}
        camera={{ fov: 35 }}
        // The popup grows in with a scale transform; layout sizes ignore it, so the canvas isn't sized mid-animation.
        resize={{ offsetSize: true }}
      >
        {pending && (
          <Suspense fallback={null}>
            <Loaded scene={pending} onLoaded={setShown} />
          </Suspense>
        )}
        {ahead.map((scene, i) => (
          <Suspense key={i} fallback={null}>
            <Loaded scene={scene} />
          </Suspense>
        ))}
        {person && (
          <Suspense fallback={null}>
            <LoadMannequin onLoaded={setMannequin} />
          </Suspense>
        )}
        {shown && (
          <Suspense fallback={null}>
            <Fit refit={`${url}|${shown.animation}|${person}|${mannequin}`}>
              <WithMaterials scene={shown}>
                {(materials) =>
                  sphere ? (
                    <mesh material={Object.values(materials)[0]}>
                      <sphereGeometry args={[0.5, 64, 32]} />
                    </mesh>
                  ) : (
                    url && (
                      <Model
                        url={url}
                        clipUrl={shown.animation ?? url}
                        clipName={ownClips.length ? clip : undefined}
                        materials={materials}
                        wireframe={wireframe}
                        person={person}
                        mannequin={mannequin}
                      />
                    )
                  )
                }
              </WithMaterials>
            </Fit>
          </Suspense>
        )}
        <Studio />
        <OrbitControls makeDefault />
      </Canvas>
      {/* Until the first model loads, or for a material without textures, the thumbnail stands in. */}
      {(!shown || (bare && shown === pending)) && (
        <div className="absolute inset-0 overflow-hidden rounded-lg">
          <Thumb asset={asset} />
        </div>
      )}
      {!sphere && (
        <div className="absolute top-2 right-2 flex gap-0.5 rounded-lg bg-background/80 p-0.5 backdrop-blur">
          <IconButton
            label="Wireframe"
            size="icon-sm"
            variant={wireframe ? "secondary" : "ghost"}
            onClick={() => setWireframe((w) => !w)}
          >
            <Grid3x3 />
          </IconButton>
          <IconButton
            label="Person for scale"
            size="icon-sm"
            variant={person ? "secondary" : "ghost"}
            onClick={() => setPerson((p) => !p)}
          >
            <Ruler />
          </IconButton>
          {asset.kind === "skeletal-mesh" &&
            (!asset.metadata.generated || asset.metadata.previewRig === "manny") && (
              <IconButton
                label={
                  candidate
                    ? "Animation candidate: animations from other packs that share its bones play on it"
                    : "Make it an animation candidate, so animations from other packs that share its bones play on it"
                }
                size="icon-sm"
                variant={candidate ? "secondary" : "ghost"}
                onClick={toggleCandidate}
              >
                <Clapperboard />
              </IconButton>
            )}
        </div>
      )}
      {ownClips.length > 0 && (
        <ClipSelect clips={ownClips} value={clip ?? ownClips[0]} onChange={setClip} />
      )}
      {pending?.mesh && (
        <Select
          items={meshes.map((m) => ({ value: assetKey(m), label: label(m, asset) }))}
          value={assetKey(pending.mesh)}
          onValueChange={(mesh) => mesh && choose(mesh)}
        >
          <OverlaySelectTrigger
            size="sm"
            className="absolute bottom-2 left-2 max-w-[calc(100%-1rem)]"
            title={label(pending.mesh, asset)}
          >
            <BoneIcon />
            <SelectValue />
          </OverlaySelectTrigger>
          <AnchoredSelectContent>
            {meshes.map((m) => (
              <SelectItem key={assetKey(m)} value={assetKey(m)}>
                {label(m, asset)}
              </SelectItem>
            ))}
            {!candidates.length && (
              <p className="max-w-64 px-2 py-1.5 text-xs text-muted-foreground">
                Mark skeletal meshes from any pack as animation candidates to play animations on
                them.
              </p>
            )}
          </AnchoredSelectContent>
        </Select>
      )}
    </div>
  );
}

// The lights, shared with the render page so renders look like the viewer.
export function Studio({ resolution = 256 }: { resolution?: number } = {}) {
  return (
    <>
      <directionalLight position={[3, 6, 4]} intensity={1.5} />
      {/* A local studio instead of a downloaded HDR, so metals have something to reflect offline. */}
      <Environment resolution={resolution}>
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
    </>
  );
}

const label = (mesh: { pack: string; name: string }, asset: Asset) =>
  `On ${mesh.name}${mesh.pack === asset.pack ? "" : " (other pack)"}`;

// Loads what a scene draws through the same cached loaders the model uses, so drawing it later doesn't wait.
function Loaded({ scene, onLoaded }: { scene: Scene; onLoaded?: (scene: Scene) => void }) {
  useTexture(textureUrls(scene));
  useEffect(() => onLoaded?.(scene), [scene, onLoaded]);
  return [scene.model, scene.animation, ...bakedUrls(scene)].map(
    (url) => url && <Gltf key={url} url={url} />,
  );
}

function Gltf({ url, onLoaded }: { url: string; onLoaded?: (url: string) => void }) {
  useGLTF(url, false, true);
  useEffect(() => onLoaded?.(url), [url, onLoaded]);
  return null;
}

function LoadMannequin({ onLoaded }: { onLoaded: (url: string) => void }) {
  const url = use(loadMannequin());
  return url && <Gltf url={url} onLoaded={onLoaded} />;
}

// Frames what was drawn once it has been posed. Precise bounds apply the skeleton, which compressed skinned meshes need:
// their vertices keep their real size only in the bind matrix. A bare skeleton has no vertices, so its bones count.
// The shadow of something still is drawn once instead of every frame, which also lets its canvas draw on demand.
export function Fit({
  refit,
  still = false,
  children,
}: {
  refit: unknown;
  still?: boolean;
  children: ReactNode;
}) {
  const group = useRef<Group>(null);
  const frames = useRef(0);
  const [floor, setFloor] = useState<{ y: number; size: number } | null>(null);
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    frames.current = 0;
    invalidate();
  }, [refit, invalidate]);
  useFrame((state) => {
    const camera = state.camera as PerspectiveCamera;
    const controls = state.controls as unknown as { target: Vector3; update(): void } | null;
    // The first frames draw the bind pose before the animation has moved the bones.
    if (++frames.current < 3) invalidate();
    if (frames.current !== 3 || !group.current || !controls) return;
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
          frames={still ? 1 : Infinity}
        />
      )}
    </>
  );
}

export function WithMaterials({
  scene,
  children,
}: {
  scene: Scene;
  children: (materials: Materials) => React.ReactNode;
}) {
  const urls = useMemo(() => textureUrls(scene), [scene]);
  const textures = useTexture(urls);
  const bakes = useMemo(() => bakedUrls(scene), [scene]);
  const baked = useGLTF(bakes, false, true);
  const materials = useMemo(() => {
    const byUrl = new Map(urls.map((url, i) => [url, textures[i]]));
    const bakedByUrl = new Map(
      bakes.map((url, i) => [url, Object.values(baked[i].materials)[0] as MeshStandardMaterial]),
    );
    return Object.fromEntries(
      Object.entries(scene.materials).map(([name, maps]) => [
        name,
        (maps.material && bakedByUrl.get(maps.material)) || standard(maps, byUrl),
      ]),
    );
  }, [scene, urls, textures, bakes, baked]);
  return children(materials);
}

function standard(maps: Record<string, string>, textures: Map<string, Texture>) {
  const get = (map: string) => {
    const texture = maps[map] ? textures.get(maps[map]) : undefined;
    // glTF UVs start at the top left. A texture loaded ahead was already uploaded flipped, so it uploads again.
    if (texture?.flipY) {
      texture.flipY = false;
      texture.needsUpdate = true;
    }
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

export function dress(scene: Object3D, materials: Materials, wireframe = false) {
  scene.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    const own = mesh.material as MeshStandardMaterial;
    mesh.material = materials[own.name] ?? own;
    (mesh.material as MeshStandardMaterial).wireframe = wireframe;
  });
}

// An animation without a mesh to play on shows its bare skeleton.
export function bareSkeleton(scene: Object3D) {
  let hasMesh = false;
  scene.traverse((object) => void (hasMesh ||= (object as Mesh).isMesh));
  return hasMesh ? null : new SkeletonHelper(scene);
}

const PERSON_HEIGHT = 1.8;
const mannequinMaterial = new MeshStandardMaterial({ color: "#9a9a9a", roughness: 0.6 });

// Stands the mannequin, scaled to a person's height, on the model's floor next to it.
function Mannequin({ url, beside }: { url: string; beside: Box3 }) {
  const { scene } = useGLTF(url, false, true);
  const figure = useMemo(() => {
    // A copy, since the mannequin may also be the model shown.
    const figure = cloneSkinned(scene);
    figure.traverse((object) => {
      if ((object as Mesh).isMesh) (object as Mesh).material = mannequinMaterial;
    });
    // Precise bounds read the bone matrices, which are only filled when drawn.
    figure.updateMatrixWorld(true);
    figure.traverse((object) => (object as SkinnedMesh).skeleton?.update());
    const box = new Box3().setFromObject(figure, true);
    const scale = PERSON_HEIGHT / (box.max.y - box.min.y);
    figure.scale.setScalar(scale);
    figure.position.set(
      beside.max.x + 0.2 - box.min.x * scale,
      beside.min.y - box.min.y * scale,
      -((box.min.z + box.max.z) / 2) * scale,
    );
    return figure;
  }, [scene, beside]);
  return <primitive object={figure} />;
}

function Model({
  url,
  clipUrl,
  clipName,
  materials,
  wireframe,
  person,
  mannequin,
}: {
  url: string;
  clipUrl: string;
  /** Which of its animations plays, the first without. */
  clipName?: string;
  materials: Materials;
  wireframe: boolean;
  person: boolean;
  mannequin: string | null;
}) {
  const file = useGLTF(url, false, true);
  const { scene } = file;
  // An animation plays on its mesh; without one, clipUrl is url itself and the clip plays on the bare skeleton.
  const clipFile = useGLTF(clipUrl, false, true);
  // A new array on every render would make drei stop the clip on the next render.
  const clips = useMemo(() => {
    const { animations } = clipFile;
    const clip = animations.find(({ name }) => name === clipName) ?? animations[0];
    return clip ? [onTheSpot(fitClip(clip, clipFile, file))] : [];
  }, [clipFile, clipName, file]);
  const [clip] = clips;
  const { mixer } = useAnimations(clips, scene);
  useEffect(() => {
    if (!clip) return;
    mixer.clipAction(clip, scene).play();
    return () => void mixer.stopAllAction();
  }, [mixer, clip, scene]);
  useEffect(() => dress(scene, materials, wireframe), [scene, materials, wireframe]);
  const helper = useMemo(() => bareSkeleton(scene), [scene]);
  // Measured once the model has been drawn and posed, with precise bounds for the reason Fit gives.
  const bounds = useMemo(
    () => (person ? new Box3().setFromObject(scene, true) : null),
    [scene, person],
  );
  return (
    <>
      <primitive object={scene} />
      {helper && <primitive object={helper} />}
      {bounds && mannequin && <Mannequin url={mannequin} beside={bounds} />}
      {bounds && !mannequin && (
        <mesh position={[bounds.max.x + 0.4, bounds.min.y + PERSON_HEIGHT / 2, 0]}>
          <capsuleGeometry args={[0.22, PERSON_HEIGHT - 0.44]} />
          <meshStandardMaterial transparent opacity={0.35} />
        </mesh>
      )}
    </>
  );
}
