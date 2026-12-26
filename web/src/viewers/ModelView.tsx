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
import { Clapperboard, Grid3x3, Maximize, Minus, Plus, Ruler } from "lucide-react";
import {
  type ComponentRef,
  type ReactNode,
  type RefObject,
  Suspense,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
  loadMannequin,
  loadScene,
  favoriteMeshes,
  lastMesh,
  setFavoriteMesh,
} from "@/api";
import { Thumb } from "@/Thumb";
import { IconButton } from "@/Tip";
import { fitDirection, type ViewDirection, viewDirection } from "@/viewers/fit-camera";
import { fitClip, inView } from "@/viewers/fit-clip";

export type Materials = Record<string, MeshStandardMaterial>;

type Shown = Pick<Asset, "pack" | "path" | "kind">;
export const sceneOf = (asset: Shown) =>
  loadScene(asset, asset.kind === "animation" ? lastMesh() : null);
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

/** What a page and its viewer tell each other about the playing clip, many times a second and so without rendering. */
export type Playback = {
  /** In seconds. */
  time: number;
  duration: number;
  /** 0 holds it still. */
  speed: number;
  /** Where to go next, null once there. */
  seek: number | null;
};

// The 3D viewer and three.js load only when a panel shows a model, an animation or a material. It stays mounted while
// stepping through assets and keeps showing the last model until the next one has loaded, and loads the neighbours
// ahead so stepping to them is instant.
export default function ModelView({
  asset,
  playing = null,
  neighbours,
  playback,
  covered = false,
  viewDirection: savedDirection,
}: {
  asset: Asset;
  /** The clip a character plays, null while it stands. */
  playing?: Shown | null;
  neighbours: Shown[];
  /** Fills the room it is given and lets the page around it control the clip. */
  playback?: RefObject<Playback>;
  /** Something is open over it, so it draws nothing new. */
  covered?: boolean;
  /** Remembered camera angle across assets in the same detail session. */
  viewDirection?: RefObject<ViewDirection | null>;
}) {
  const [pending, setPending] = useState<Scene | null>(null);
  const [shown, setShown] = useState<Scene | null>(null);
  const [ahead, setAhead] = useState<Scene[]>([]);
  const [favorites, setFavorites] = useState(favoriteMeshes);
  const [wireframe, setWireframe] = useState(false);
  const [person, setPerson] = useState(false);
  const [animated, setAnimated] = useState(false);
  // The mannequin's model once it has loaded; until then, or when no pack has one, a capsule stands in.
  const [mannequin, setMannequin] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    const scene = playing ? loadScene(playing, assetKey(asset)) : sceneOf(asset);
    void scene.then((scene) => current && setPending(scene));
    return () => {
      current = false;
    };
  }, [asset, playing]);
  useEffect(() => {
    void Promise.all(neighbours.map(sceneOf)).then(setAhead);
  }, [neighbours]);
  // Once it is framed, the view is yours: another clip on the same model leaves it where you put it.
  const [framed, setFramed] = useState(0);
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const zoom = (by: number) => {
    if (!controls.current) return;
    const { object, target } = controls.current;
    object.position.sub(target).multiplyScalar(by).add(target);
    controls.current.update();
  };
  const favorite = favorites.includes(assetKey(asset));
  const sphere = shown !== null && !shown.model && !shown.animation;
  const bare = sphere && plain(shown);
  const url = shown?.model ?? shown?.animation;
  const moving = !sphere && animated;
  return (
    <div className={`relative min-w-0 ${playback ? "size-full" : ""}`}>
      <Canvas
        className={`w-full ${playback ? "h-full" : "aspect-square rounded-lg"} bg-muted transition-opacity ${pending !== shown ? "opacity-60" : ""}`}
        frameloop={moving && !covered ? "always" : "demand"}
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
            <Fit
              refit={`${url}|${person}|${mannequin}`}
              reset={framed}
              direction={savedDirection}
              still={!moving}
            >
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
                        clipName={shown.clip}
                        materials={materials}
                        wireframe={wireframe}
                        person={person}
                        mannequin={mannequin}
                        onAnimated={setAnimated}
                        playback={playback}
                      />
                    )
                  )
                }
              </WithMaterials>
            </Fit>
          </Suspense>
        )}
        <Studio />
        <OrbitControls ref={controls} makeDefault />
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
                  favorite
                    ? "Listed first among the characters"
                    : "List it first among the characters"
                }
                size="icon-sm"
                variant={favorite ? "secondary" : "ghost"}
                onClick={() => setFavorites(setFavoriteMesh(assetKey(asset), !favorite))}
              >
                <Clapperboard />
              </IconButton>
            )}
        </div>
      )}
      {!sphere && (
        <div className="absolute right-2 bottom-2 flex flex-col gap-0.5 rounded-lg bg-background/80 p-0.5 backdrop-blur">
          <IconButton label="Zoom in" size="icon-sm" onClick={() => zoom(0.8)}>
            <Plus />
          </IconButton>
          <IconButton label="Zoom out" size="icon-sm" onClick={() => zoom(1.25)}>
            <Minus />
          </IconButton>
          <IconButton label="Frame it again" size="icon-sm" onClick={() => setFramed((n) => n + 1)}>
            <Maximize />
          </IconButton>
        </div>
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

const MAX_CACHED_URLS = 32;
const pinnedUrls = new Map<string, number>();
const lruGltf = new Map<string, Object3D>();
const lruTexture = new Map<string, Texture>();

function disposeScene(scene: Object3D) {
  scene.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of list) {
      if (!mat) continue;
      for (const value of Object.values(mat)) {
        if ((value as Texture | null)?.isTexture) (value as Texture).dispose();
      }
      mat.dispose();
    }
  });
}

function evictCaches() {
  for (const [url, scene] of lruGltf) {
    if (lruGltf.size <= MAX_CACHED_URLS) break;
    if ((pinnedUrls.get(url) ?? 0) > 0) continue;
    lruGltf.delete(url);
    useGLTF.clear(url);
    disposeScene(scene);
  }
  for (const [url, texture] of lruTexture) {
    if (lruTexture.size <= MAX_CACHED_URLS * 3) break;
    if ((pinnedUrls.get(url) ?? 0) > 0) continue;
    lruTexture.delete(url);
    useTexture.clear(url);
    texture.dispose();
  }
}

export function usePinGltf(url: string | null | undefined, scene?: Object3D) {
  useEffect(() => {
    if (!url) return;
    pinnedUrls.set(url, (pinnedUrls.get(url) ?? 0) + 1);
    if (scene) {
      lruGltf.delete(url);
      lruGltf.set(url, scene);
    }
    return () => {
      const next = (pinnedUrls.get(url) ?? 1) - 1;
      if (next <= 0) pinnedUrls.delete(url);
      else pinnedUrls.set(url, next);
      evictCaches();
    };
  }, [url, scene]);
}

function flipTopLeft(loaded: Texture | Texture[]) {
  const list = Array.isArray(loaded) ? loaded : [loaded];
  for (const texture of list) {
    if (texture.flipY) {
      texture.flipY = false;
      texture.needsUpdate = true;
    }
  }
}

// Loads what a scene draws through the same cached loaders the model uses, so drawing it later doesn't wait.
function Loaded({ scene, onLoaded }: { scene: Scene; onLoaded?: (scene: Scene) => void }) {
  useTexture(textureUrls(scene), flipTopLeft);
  useEffect(() => onLoaded?.(scene), [scene, onLoaded]);
  return [scene.model, scene.animation, ...bakedUrls(scene)].map(
    (url) => url && <Gltf key={url} url={url} />,
  );
}

function Gltf({ url, onLoaded }: { url: string; onLoaded?: (url: string) => void }) {
  const { scene } = useGLTF(url, false, true);
  usePinGltf(url, scene);
  useEffect(() => onLoaded?.(url), [url, onLoaded]);
  return null;
}

function LoadMannequin({ onLoaded }: { onLoaded: (url: string) => void }) {
  const url = use(loadMannequin());
  return url && <Gltf url={url} onLoaded={onLoaded} />;
}

type OrbitTarget = {
  target: Vector3;
  update(): void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
};

// Frames what was drawn once it has been posed. Precise bounds apply the skeleton, which compressed skinned meshes need:
// their vertices keep their real size only in the bind matrix. A bare skeleton has no vertices, so its bones count.
// The shadow of something still is drawn once instead of every frame, which also lets its canvas draw on demand.
export function Fit({
  refit,
  reset = 0,
  direction,
  still = false,
  children,
}: {
  refit: unknown;
  /** Changing this resets the camera back to the default angle instead of keeping the current one. */
  reset?: unknown;
  /** Shared ref to remember the chosen camera angle even if the viewer unmounts between assets. */
  direction?: RefObject<ViewDirection | null>;
  still?: boolean;
  children: ReactNode;
}) {
  const group = useRef<Group>(null);
  const frames = useRef(0);
  const fitted = useRef(false);
  const lastReset = useRef(reset);
  const ownDirection = useRef<ViewDirection | null>(null);
  const savedDirection = direction ?? ownDirection;
  const [floor, setFloor] = useState<{ y: number; size: number } | null>(null);
  const invalidate = useThree((state) => state.invalidate);
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls as unknown as OrbitTarget | null);
  useEffect(() => {
    frames.current = 0;
    invalidate();
  }, [refit, reset, invalidate]);
  useEffect(() => {
    if (!controls?.addEventListener) return;
    const remember = () => {
      if (!fitted.current) return;
      const current = viewDirection(camera.position, controls.target);
      if (current) savedDirection.current = current;
    };
    controls.addEventListener("change", remember);
    return () => {
      remember();
      controls.removeEventListener?.("change", remember);
    };
  }, [camera, controls, savedDirection]);
  useFrame((state) => {
    const cam = state.camera as PerspectiveCamera;
    const orbit = state.controls as unknown as OrbitTarget | null;
    // The first frames draw the bind pose before the animation has moved the bones.
    if (++frames.current < 3) invalidate();
    if (frames.current !== 3 || !group.current || !orbit) return;
    const box = new Box3().setFromObject(group.current, true);
    group.current.traverse((object) => {
      if ((object as Bone).isBone) box.expandByPoint(object.getWorldPosition(new Vector3()));
    });
    const sphere = box.getBoundingSphere(new Sphere());
    // In a picture taller than wide, the width is what it has to fit.
    const distance =
      (sphere.radius * 1.15) / Math.sin((cam.fov * Math.PI) / 360) / Math.min(1, cam.aspect);
    const isReset = reset !== lastReset.current;
    lastReset.current = reset;
    if (isReset) {
      savedDirection.current = null;
    } else if (fitted.current) {
      const current = viewDirection(cam.position, orbit.target);
      if (current) savedDirection.current = current;
    }
    const dir = fitDirection(savedDirection.current, isReset);
    cam.position.copy(sphere.center).addScaledVector(dir, distance);
    cam.near = distance / 100;
    cam.far = distance * 100;
    cam.updateProjectionMatrix();
    orbit.target.copy(sphere.center);
    orbit.update();
    fitted.current = true;
    setFloor({ y: box.min.y, size: sphere.radius * 4 });
    invalidate();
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
  const textures = useTexture(urls, flipTopLeft);
  const bakes = useMemo(() => bakedUrls(scene), [scene]);
  const baked = useGLTF(bakes, false, true);
  useEffect(() => {
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      pinnedUrls.set(url, (pinnedUrls.get(url) ?? 0) + 1);
      if (textures[i]) {
        lruTexture.delete(url);
        lruTexture.set(url, textures[i]);
      }
    }
    for (let i = 0; i < bakes.length; i++) {
      const url = bakes[i];
      pinnedUrls.set(url, (pinnedUrls.get(url) ?? 0) + 1);
      if (baked[i]?.scene) {
        lruGltf.delete(url);
        lruGltf.set(url, baked[i].scene);
      }
    }
    return () => {
      for (const url of [...urls, ...bakes]) {
        const next = (pinnedUrls.get(url) ?? 1) - 1;
        if (next <= 0) pinnedUrls.delete(url);
        else pinnedUrls.set(url, next);
      }
      evictCaches();
    };
  }, [urls, textures, bakes, baked]);
  const { materials, created } = useMemo(() => {
    const byUrl = new Map(urls.map((url, i) => [url, textures[i]]));
    const bakedByUrl = new Map(
      bakes.map((url, i) => [url, Object.values(baked[i].materials)[0] as MeshStandardMaterial]),
    );
    const owned: MeshStandardMaterial[] = [];
    const entries = Object.entries(scene.materials).map(([name, maps]) => {
      const fromBake = maps.material && bakedByUrl.get(maps.material);
      if (fromBake) return [name, fromBake] as const;
      const mat = standard(maps, byUrl);
      owned.push(mat);
      return [name, mat] as const;
    });
    return { materials: Object.fromEntries(entries), created: owned };
  }, [scene, urls, textures, bakes, baked]);
  useEffect(
    () => () => {
      for (const mat of created) mat.dispose();
    },
    [created],
  );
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
  useEffect(
    () => () => {
      figure.traverse((object) => (object as SkinnedMesh).skeleton?.dispose());
    },
    [figure],
  );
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
  onAnimated,
  playback,
}: {
  url: string;
  clipUrl: string;
  /** Which of its animations plays, the first without. */
  clipName?: string;
  materials: Materials;
  wireframe: boolean;
  person: boolean;
  mannequin: string | null;
  onAnimated: (animated: boolean) => void;
  playback?: RefObject<Playback>;
}) {
  const file = useGLTF(url, false, true);
  // A copy, since the popup may show the character that stands on the page behind it.
  const scene = useMemo(() => cloneSkinned(file.scene), [file]);
  useEffect(
    () => () => scene.traverse((object) => (object as SkinnedMesh).skeleton?.dispose()),
    [scene],
  );
  // An animation plays on its mesh; without one, clipUrl is url itself and the clip plays on the bare skeleton.
  const clipFile = useGLTF(clipUrl, false, true);
  usePinGltf(url, file.scene);
  usePinGltf(clipUrl, clipFile.scene);
  const invalidate = useThree((state) => state.invalidate);
  // A new array on every render would make drei stop the clip on the next render.
  const clips = useMemo(() => {
    const { animations } = clipFile;
    const clip = animations.find(({ name }) => name === clipName) ?? animations[0];
    return clip ? [inView(fitClip(clip, clipFile, file))] : [];
  }, [clipFile, clipName, file]);
  const [clip] = clips;
  const { mixer } = useAnimations(clips, scene);
  useFrame(() => {
    if (!playback || !clip) return;
    const now = playback.current;
    const action = mixer.clipAction(clip, scene);
    mixer.timeScale = now.speed;
    if (now.seek !== null) {
      action.time = now.seek;
      now.seek = null;
      mixer.update(0);
    }
    now.time = action.time;
    now.duration = clip.duration;
  });
  // Where the clip was when its character last changed, so the next one goes on from there.
  const left = useRef({ clipFile, clipName, time: 0 });
  useEffect(() => {
    onAnimated(Boolean(clip));
    if (!clip) return;
    const action = mixer.clipAction(clip, scene).play();
    if (left.current.clipFile === clipFile && left.current.clipName === clipName)
      action.time = left.current.time;
    return () => {
      left.current = { clipFile, clipName, time: action.time };
      mixer.stopAllAction();
    };
  }, [mixer, clip, scene, clipFile, clipName, onAnimated]);
  useEffect(() => {
    dress(scene, materials, wireframe);
    invalidate();
  }, [scene, materials, wireframe, invalidate]);
  const helper = useMemo(() => bareSkeleton(scene), [scene]);
  useEffect(() => () => helper?.dispose(), [helper]);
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
