import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  AnimationMixer,
  Box3,
  type Bone,
  type Object3D,
  type PerspectiveCamera,
  Vector3,
} from "three";
import { type Scene, loadScene } from "@/api";
import { fitClip } from "@/viewers/fit-clip";
import {
  type Materials,
  Studio,
  WithMaterials,
  bareSkeleton,
  dress,
  plain,
} from "@/viewers/ModelView";

// What the render page hands the driver (src/render.js), as PNGs with a transparent background: one picture, and for
// an animation a sheet of poses and how far it moves on the ground in meters. Or why it drew nothing.
type Rendered = { still: string; poses?: string; travel?: number } | { skipped: string };
declare global {
  interface Window {
    rendered?: Rendered;
  }
}

const SIZE = 512;
const SHEET = 1024;
// An animation is drawn as a sheet of poses spread over its clip, so a labeler sees the motion, not one frame.
const COLUMNS = 3;
const ROWS = 2;
// A 3/4 view from a little above, like Unreal's thumbnails.
const VIEW = new Vector3(Math.sin(Math.PI / 6), 0.35, Math.cos(Math.PI / 6)).normalize();

// Opened by the driver as /?render&pack=...&path=..., one asset per page load.
export function Render({ pack, path }: { pack: string; path: string }) {
  const [scene, setScene] = useState<Scene | null>(null);
  useEffect(() => {
    void loadScene({ pack, path }, null, []).then(
      (found) => {
        const sphere = !found.model && !found.animation;
        if (sphere && plain(found)) window.rendered = { skipped: "a material without textures" };
        else setScene(found);
      },
      (error: Error) => (window.rendered = { skipped: error.message }),
    );
  }, [pack, path]);
  return (
    // size-128 is SIZE px.
    <div className="size-128">
      <Canvas camera={{ fov: 35 }} dpr={2} gl={{ preserveDrawingBuffer: true, alpha: true }}>
        {scene && (
          <Suspense fallback={null}>
            <WithMaterials scene={scene}>
              {(materials) => <Shoot scene={scene} materials={materials} />}
            </WithMaterials>
          </Suspense>
        )}
        <Studio />
      </Canvas>
    </div>
  );
}

function Shoot({ scene, materials }: { scene: Scene; materials: Materials }) {
  const url = scene.model ?? scene.animation;
  return url ? (
    <Posed url={url} clipUrl={scene.animation ?? url} materials={materials} />
  ) : (
    <Still>
      <mesh material={Object.values(materials)[0]}>
        <sphereGeometry args={[0.5, 64, 32]} />
      </mesh>
    </Still>
  );
}

function Still({ children }: { children: React.ReactNode }) {
  const group = useRef<Object3D>(null);
  useShots(
    () => (group.current ? [0] : []),
    () => {},
    group,
  );
  return <group ref={group}>{children}</group>;
}

function Posed({
  url,
  clipUrl,
  materials,
}: {
  url: string;
  clipUrl: string;
  materials: Materials;
}) {
  const file = useGLTF(url, false, true);
  const { scene } = file;
  const clipFile = useGLTF(clipUrl, false, true);
  const clip = useMemo(
    () => clipFile.animations[0] && fitClip(clipFile.animations[0], clipFile, file),
    [clipFile, file],
  );
  const helper = useMemo(() => bareSkeleton(scene), [scene]);
  const mixer = useMemo(() => new AnimationMixer(scene), [scene]);
  useEffect(() => {
    dress(scene, materials);
    if (clip) mixer.clipAction(clip).play();
  }, [scene, materials, mixer, clip]);
  const group = useRef<Object3D>(null);
  useShots(
    () =>
      clip
        ? Array.from(
            { length: COLUMNS * ROWS },
            (_, i) => (clip.duration * (i + 0.5)) / (COLUMNS * ROWS),
          )
        : [0],
    (time) => mixer.setTime(time),
    group,
  );
  return (
    <group ref={group}>
      <primitive object={scene} />
      {helper && <primitive object={helper} />}
    </group>
  );
}

// Waits a few frames for the studio lights, poses the model at each time and frames all poses with one camera, so
// movement shows as travel across the sheet.
function useShots(
  times: () => number[],
  pose: (time: number) => void,
  group: React.RefObject<Object3D | null>,
) {
  const { gl, scene, camera } = useThree();
  const frames = useRef(0);
  useFrame(() => {
    if (++frames.current !== 4 || !group.current) return;
    const at = times();
    const boxes = at.map((time) => {
      pose(time);
      group.current!.updateMatrixWorld(true);
      return bounds(group.current!);
    });
    frame(
      camera as PerspectiveCamera,
      boxes.reduce((sum, box) => sum.union(box), new Box3()),
    );
    const shots = at.map((time) => {
      pose(time);
      gl.render(scene, camera);
      const shot = Object.assign(document.createElement("canvas"), {
        width: gl.domElement.width,
        height: gl.domElement.height,
      });
      shot.getContext("2d")!.drawImage(gl.domElement, 0, 0);
      return shot;
    });
    const start = boxes[0].getCenter(new Vector3());
    const end = boxes.at(-1)!.getCenter(new Vector3());
    window.rendered = {
      still: layout([shots[Math.floor((shots.length - 1) / 2)]], 1, SIZE),
      ...(shots.length > 1 && {
        poses: layout(shots, COLUMNS, Math.floor(SHEET / COLUMNS)),
        travel: Math.round(Math.hypot(end.x - start.x, end.z - start.z) * 100) / 100,
      }),
    };
  });
}

// Lays shots out in a grid of square cells as a PNG. The camera frames the bounding box; cropping to what was drawn
// makes the asset fill its cell. All shots share one crop, so movement still shows.
function layout(shots: HTMLCanvasElement[], columns: number, cell: number) {
  const drawn = shots.map(opaque).reduce((sum, rect) => ({
    left: Math.min(sum.left, rect.left),
    top: Math.min(sum.top, rect.top),
    right: Math.max(sum.right, rect.right),
    bottom: Math.max(sum.bottom, rect.bottom),
  }));
  const side = Math.max(drawn.right - drawn.left, drawn.bottom - drawn.top) * 1.08;
  const x = (drawn.left + drawn.right - side) / 2;
  const y = (drawn.top + drawn.bottom - side) / 2;
  const sheet = Object.assign(document.createElement("canvas"), {
    width: cell * columns,
    height: cell * Math.ceil(shots.length / columns),
  });
  const draw = sheet.getContext("2d")!;
  shots.forEach((shot, i) =>
    draw.drawImage(
      shot,
      x,
      y,
      side,
      side,
      (i % columns) * cell,
      Math.floor(i / columns) * cell,
      cell,
      cell,
    ),
  );
  return sheet.toDataURL("image/png");
}

// Moves the camera along VIEW until every corner of the box is inside the picture with a small margin. A bounding
// sphere would leave flat or tall assets small in the middle.
function frame(camera: PerspectiveCamera, box: Box3) {
  const center = box.getCenter(new Vector3());
  camera.position.copy(center).add(VIEW);
  camera.lookAt(center);
  camera.updateMatrixWorld();
  const tan = Math.tan((camera.fov * Math.PI) / 360) * 0.92;
  let distance = 0;
  let depth = 0;
  for (const corner of corners(box)) {
    // In view space with the camera moved back to the center: x and y across the picture, z toward the camera.
    const { x, y, z } = corner.sub(center).applyQuaternion(camera.quaternion.clone().invert());
    distance = Math.max(distance, Math.max(Math.abs(x), Math.abs(y)) / tan + z);
    depth = Math.max(depth, Math.abs(z));
  }
  camera.position.copy(center).add(VIEW.clone().multiplyScalar(distance));
  camera.near = Math.max(distance - depth, distance / 1000) / 2;
  camera.far = (distance + depth) * 2;
  camera.updateProjectionMatrix();
}

const corners = (box: Box3) =>
  [0, 1, 2, 3, 4, 5, 6, 7].map(
    (i) =>
      new Vector3(
        i & 1 ? box.max.x : box.min.x,
        i & 2 ? box.max.y : box.min.y,
        i & 4 ? box.max.z : box.min.z,
      ),
  );

// The rectangle of pixels something was drawn on.
function opaque(canvas: HTMLCanvasElement) {
  const { data, width, height } = canvas
    .getContext("2d")!
    .getImageData(0, 0, canvas.width, canvas.height);
  const rect = { left: width, top: height, right: 0, bottom: 0 };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 8) continue;
      rect.left = Math.min(rect.left, x);
      rect.right = Math.max(rect.right, x + 1);
      rect.top = Math.min(rect.top, y);
      rect.bottom = Math.max(rect.bottom, y + 1);
    }
  }
  return rect;
}

// Precise bounds apply the skeleton, as in the viewer's Fit; a bare skeleton has only bones.
function bounds(object: Object3D) {
  const box = new Box3().setFromObject(object, true);
  object.traverse((child) => {
    if ((child as Bone).isBone) box.expandByPoint(child.getWorldPosition(new Vector3()));
  });
  return box;
}
