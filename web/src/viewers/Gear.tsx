import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { Suspense, use, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { type Group, type SkinnedMesh, Vector3 } from "three";
import { type Worn, loadScene } from "@/api";
import type { Handle } from "@/gear/handle";
import { type ModelFile, matrixOf, meshesOf, reshape, restPose } from "@/gear/shape";
import type { Place } from "@/gear/places";
import { Hanger, bodyOf, boneNamed, closedBones, handleOf, mount, openMitts } from "@/gear/wear";
import { type Materials, WithMaterials, dress } from "@/viewers/ModelView";

/** What a character holds and wears. Mounted after the character, so that it moves once the clip has. */
export function Gear({
  url,
  worn,
  onPlaces,
}: {
  url: string;
  worn: Worn[];
  /** Says where this character can hold or wear something, once that is found. */
  onPlaces: (places: Place[]) => void;
}) {
  const file = useGLTF(url, false, true) as unknown as ModelFile;
  const known = useMemo(() => bodyOf(file), [file]);
  const { slots } = known;
  const holding = (side: "l" | "r") =>
    worn.some(({ place }) => place === `hand_${side}` || place === `arm_${side}`);
  const [left, right] = [holding("l"), holding("r")];
  useEffect(
    () =>
      openMitts(file, known, [
        ...(left ? (["l"] as const) : []),
        ...(right ? (["r"] as const) : []),
      ]),
    [file, known, left, right],
  );
  useEffect(() => onPlaces(Object.keys(slots) as Place[]), [slots, onPlaces]);
  return worn.map((item) => (
    <Suspense key={`${item.place}|${item.pack}|${item.path}`} fallback={null}>
      <Loaded
        file={file}
        item={item}
        handFree={!worn.some(({ place }) => place === item.place.replace("arm", "hand"))}
      />
    </Suspense>
  ));
}

type Wearing = { file: ModelFile; item: Worn; handFree: boolean };

function Loaded(props: Wearing) {
  const scene = use(loadScene(props.item, null));
  if (!scene.model) return null;
  return (
    <WithMaterials scene={scene}>
      {(materials) => <Item {...props} url={scene.model!} materials={materials} />}
    </WithMaterials>
  );
}

function Item({
  file,
  item: { place, name, adjust },
  handFree,
  url,
  materials,
}: Wearing & { url: string; materials: Materials }) {
  const itemFile = useGLTF(url, false, true) as unknown as ModelFile;
  const node = useRef<Group>(null);
  const known = useMemo(() => bodyOf(file), [file]);
  const handle = useMemo(() => handleOf(itemFile, place, name), [itemFile, place, name]);
  const model = useMemo(() => {
    const model = itemFile.scene.clone(true);
    if (handle.slim) reshape(model, handle.slim);
    return model;
  }, [itemFile, handle]);
  useEffect(() => dress(model, materials), [model, materials]);
  const on = useMemo(
    () => mount(known, place, handle, adjust, handFree),
    [known, place, handle, adjust, handFree],
  );
  const bone = useMemo(() => on && boneNamed(file.scene, on.bone), [file, on]);
  const closed = useMemo(
    () =>
      on
        ? closedBones(known.body, on.turns).flatMap(({ name, to }) => {
            const bone = boneNamed(file.scene, name);
            return bone ? [{ bone, to }] : [];
          })
        : [],
    [file, known, on],
  );
  // The hand opens again when the item is taken off. Remembered before the first frame closes it.
  useLayoutEffect(() => {
    const before = closed.map(({ bone }) => ({ bone, was: bone.quaternion.clone() }));
    return () => before.forEach(({ bone, was }) => bone.quaternion.copy(was));
  }, [closed]);
  useEffect(
    () => (handle.kind === "hat" && on ? tuckHair(file, known.slots, handle, on.fit) : undefined),
    [file, known, handle, on],
  );
  const hanger = useMemo(() => new Hanger(handle, place), [handle, place]);
  useFrame((_, seconds) => {
    if (!node.current || !bone || !on) return;
    for (const { bone, to } of closed) bone.quaternion.copy(to);
    bone.updateWorldMatrix(true, false);
    node.current.matrix.copy(hanger.move(bone.matrixWorld, on, adjust, Math.min(seconds, 0.1)));
    node.current.visible = true;
  });
  const inner = useMemo(() => matrixOf(handle).invert(), [handle]);
  return (
    <group ref={node} matrixAutoUpdate={false} visible={false}>
      <group matrixAutoUpdate={false} matrix={inner}>
        <primitive object={model} />
      </group>
    </group>
  );
}

/** Presses hair that would stick out of a helmet into its dome, and gives it back when the helmet comes off. */
function tuckHair(
  file: ModelFile,
  { head: slot }: ReturnType<typeof bodyOf>["slots"],
  { inside }: Handle,
  fit: number,
) {
  if (!slot || !inside?.high) return;
  const [wide, deep] = [inside.wide, inside.deep].map((size) => size * fit * 0.455);
  const rim = Math.min(wide + 0.015, inside.high * fit);
  const rest = restPose(file);
  const toHat = matrixOf(slot).invert();
  const restore: (() => void)[] = [];
  for (const mesh of meshesOf(file.scene) as SkinnedMesh[]) {
    if (!mesh.isSkinnedMesh) continue;
    const head = mesh.skeleton.bones.findIndex(({ name }) => name === slot.bone);
    if (head < 0) continue;
    const { geometry } = mesh;
    const { position: own, skinIndex, skinWeight } = geometry.attributes;
    const position = own.clone();
    const to = toHat
      .clone()
      .multiply(rest.get(mesh.skeleton.bones[head])!)
      .multiply(mesh.skeleton.boneInverses[head])
      .multiply(mesh.bindMatrix);
    const back = to.clone().invert();
    const point = new Vector3();
    for (let i = 0; i < position.count; i++) {
      let on = 0;
      for (let k = 0; k < 4; k++)
        if (skinIndex.getComponent(i, k) === head) on += skinWeight.getComponent(i, k);
      if (on < 0.5) continue;
      point.fromBufferAttribute(position, i).applyMatrix4(to);
      const height = point.z + rim;
      if (height < 0) continue;
      const far = Math.hypot(point.x / wide, point.y / deep, height / (rim - 0.015));
      if (far <= 1) continue;
      point.set(point.x / far, point.y / far, height / far - rim).applyMatrix4(back);
      position.setXYZ(i, point.x, point.y, point.z);
    }
    geometry.setAttribute("position", position);
    restore.push(() => geometry.setAttribute("position", own));
  }
  return () => restore.forEach((undo) => undo());
}
