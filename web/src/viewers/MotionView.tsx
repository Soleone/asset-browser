import { OrbitControls, useAnimations, useGLTF } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { Suspense, use, useEffect, useMemo, useRef, useState } from "react";
import { Box3, type Mesh, MeshStandardMaterial, type SkinnedMesh, Vector3 } from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { loadMannequin } from "@/api";
import { onTheSpot } from "@/viewers/fit-clip";
import { Fit, Studio } from "@/viewers/ModelView";

const material = new MeshStandardMaterial({ color: "#9a9a9a", roughness: 0.6 });

/** A take that isn't in the catalog yet, playing on Manny. Pauses off-screen takes to keep GPU load low. */
export default function MotionView({ url }: { url: string }) {
  const manny = use(loadMannequin());
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={container} className="size-full">
      <Canvas
        dpr={1}
        frameloop={visible ? "always" : "demand"}
        camera={{ fov: 35 }}
        resize={{ offsetSize: true }}
      >
        <Suspense fallback={null}>
          {manny && <Performer manny={manny} url={url} still={!visible} />}
        </Suspense>
        <Studio resolution={64} />
        <OrbitControls makeDefault />
      </Canvas>
    </div>
  );
}

function Performer({ manny, url, still }: { manny: string; url: string; still: boolean }) {
  const { scene } = useGLTF(manny, false, true);
  const file = useGLTF(url, false, true);
  useEffect(() => () => useGLTF.clear(url), [url]);
  const animations = useMemo(() => file.animations.map(onTheSpot), [file]);
  // Takes play side by side, so each needs a body of its own.
  const body = useMemo(() => {
    const body = cloneSkinned(scene);
    body.traverse((object) => {
      if ((object as Mesh).isMesh) (object as Mesh).material = material;
    });
    return body;
  }, [scene]);
  useEffect(
    () => () => {
      body.traverse((object) => (object as SkinnedMesh).skeleton?.dispose());
    },
    [body],
  );
  const { mixer } = useAnimations(animations, body);
  useEffect(() => {
    const clip = animations[0];
    if (clip) mixer.clipAction(clip, body).play();
    return () => void mixer.stopAllAction();
  }, [mixer, animations, body]);
  // Everything walked through has to fit in the picture, not only where it starts.
  const path = useMemo(() => {
    const track = animations[0]?.tracks.find(({ name }) => name === "root.position");
    const box = new Box3();
    if (track) box.setFromArray(track.values);
    else box.expandByPoint(new Vector3());
    return box.expandByVector(new Vector3(0.4, 0, 0.4));
  }, [animations]);
  const size = path.getSize(new Vector3());
  const center = path.getCenter(new Vector3());
  return (
    <Fit refit={url} still={still}>
      <primitive object={body} />
      <mesh visible={false} position={center}>
        <boxGeometry args={[size.x, size.y, size.z]} />
      </mesh>
    </Fit>
  );
}
