import {
  type Bone,
  BufferAttribute,
  Matrix4,
  type Mesh,
  type Object3D,
  Quaternion,
  type SkinnedMesh,
  Vector3,
} from "three";

/** What a loaded glTF file is read for here. Its scene may be in the middle of a clip, so the pose is read from the file. */
export type ModelFile = {
  scene: Object3D;
  parser: {
    json: {
      nodes?: {
        translation?: number[];
        rotation?: number[];
        scale?: number[];
        matrix?: number[];
      }[];
    };
    associations: Map<unknown, { nodes?: number }>;
  };
};

/** A surface in meters: up is y. */
export type Shape = { points: Vector3[]; triangles: [number, number, number][] };
type Bones = Map<string, { rest: Matrix4; parent: string | null }>;
/** A character at rest. weights says how much each point follows a bone. */
export type Body = Shape & { bones: Bones; weights: Map<string, number>[] };

export function restPose({ scene, parser }: ModelFile) {
  const rest = new Map<Object3D, Matrix4>();
  const visit = (object: Object3D, above: Matrix4) => {
    const index = parser.associations.get(object)?.nodes;
    const node = index === undefined ? undefined : parser.json.nodes?.[index];
    const local = new Matrix4();
    if (node?.matrix) local.fromArray(node.matrix);
    else if (node)
      local.compose(
        new Vector3(...(node.translation ?? [0, 0, 0])),
        new Quaternion(...(node.rotation ?? [0, 0, 0, 1])),
        new Vector3(...(node.scale ?? [1, 1, 1])),
      );
    const world = above.clone().multiply(local);
    rest.set(object, world);
    for (const child of object.children) visit(child, world);
  };
  visit(scene, new Matrix4());
  return rest;
}

export function meshesOf(scene: Object3D) {
  const meshes: Mesh[] = [];
  scene.traverse((object) => void ((object as Mesh).isMesh && meshes.push(object as Mesh)));
  return meshes;
}

function addTriangles(shape: Shape, { geometry }: Mesh, start: number) {
  const { index } = geometry;
  const count = index?.count ?? geometry.attributes.position.count;
  const at = (i: number) => start + (index?.getX(i) ?? i);
  for (let i = 0; i + 2 < count; i += 3) shape.triangles.push([at(i), at(i + 1), at(i + 2)]);
}

export function readShape(file: ModelFile): Shape {
  const rest = restPose(file);
  const shape: Shape = { points: [], triangles: [] };
  for (const mesh of meshesOf(file.scene)) {
    const { position } = mesh.geometry.attributes;
    addTriangles(shape, mesh, shape.points.length);
    for (let i = 0; i < position.count; i++)
      shape.points.push(
        new Vector3().fromBufferAttribute(position, i).applyMatrix4(rest.get(mesh)!),
      );
  }
  return shape;
}

export function readBody(file: ModelFile): Body {
  const rest = restPose(file);
  const bones: Bones = new Map();
  file.scene.traverse((object) => {
    if (!(object as Bone).isBone) return;
    const parent = object.parent && (object.parent as Bone).isBone ? object.parent.name : null;
    bones.set(object.name, { rest: rest.get(object)!, parent });
  });
  const body: Body = { points: [], triangles: [], bones, weights: [] };
  for (const mesh of meshesOf(file.scene) as SkinnedMesh[]) {
    if (!mesh.isSkinnedMesh) continue;
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
    const { skeleton, bindMatrix } = mesh;
    const moves = skeleton.bones.map((bone, i) =>
      rest.get(bone)!.clone().multiply(skeleton.boneInverses[i]).multiply(bindMatrix),
    );
    addTriangles(body, mesh, body.points.length);
    const from = new Vector3();
    const moved = new Vector3();
    for (let i = 0; i < position.count; i++) {
      const point = new Vector3();
      const weights = new Map<string, number>();
      from.fromBufferAttribute(position, i);
      for (let k = 0; k < 4; k++) {
        const weight = skinWeight.getComponent(i, k);
        if (!weight) continue;
        const bone = skinIndex.getComponent(i, k);
        point.addScaledVector(moved.copy(from).applyMatrix4(moves[bone]), weight);
        const { name } = skeleton.bones[bone];
        weights.set(name, (weights.get(name) ?? 0) + weight);
      }
      body.points.push(point);
      body.weights.push(weights);
    }
  }
  return body;
}

/** Where a ray first meets the surface, from either side. */
export function hit({ points, triangles }: Shape, origin: Vector3, direction: Vector3) {
  let nearest = Infinity;
  const [ox, oy, oz] = origin.toArray();
  const [dx, dy, dz] = direction.toArray();
  for (const [a, b, c] of triangles) {
    const p = points[a];
    const q = points[b];
    const r = points[c];
    const ux = q.x - p.x;
    const uy = q.y - p.y;
    const uz = q.z - p.z;
    const vx = r.x - p.x;
    const vy = r.y - p.y;
    const vz = r.z - p.z;
    const hx = dy * vz - dz * vy;
    const hy = dz * vx - dx * vz;
    const hz = dx * vy - dy * vx;
    const det = ux * hx + uy * hy + uz * hz;
    if (Math.abs(det) < 1e-14) continue;
    const sx = ox - p.x;
    const sy = oy - p.y;
    const sz = oz - p.z;
    const u = (sx * hx + sy * hy + sz * hz) / det;
    if (u < 0 || u > 1) continue;
    const kx = sy * uz - sz * uy;
    const ky = sz * ux - sx * uz;
    const kz = sx * uy - sy * ux;
    const v = (dx * kx + dy * ky + dz * kz) / det;
    if (v < 0 || u + v > 1) continue;
    const t = (vx * kx + vy * ky + vz * kz) / det;
    if (t > 1e-6 && t < nearest) nearest = t;
  }
  return nearest < Infinity
    ? { distance: nearest, point: origin.clone().addScaledVector(direction, nearest) }
    : null;
}

/** Moves the points of a model that stands still, without touching the file the loader shares. */
export function reshape(scene: Object3D, move: (point: Vector3) => void) {
  scene.updateMatrixWorld(true);
  for (const mesh of meshesOf(scene)) {
    const { position } = mesh.geometry.attributes;
    const array = new Float32Array(position.count * 3);
    const back = mesh.matrixWorld.clone().invert();
    const point = new Vector3();
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      move(point);
      point.applyMatrix4(back).toArray(array, i * 3);
    }
    mesh.geometry = mesh.geometry.clone().setAttribute("position", new BufferAttribute(array, 3));
  }
}

/** A share of the values from the smallest, 0.5 for the middle one. */
export function quantile(values: number[], share: number) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = share * (sorted.length - 1);
  const low = Math.floor(at);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low);
}

/** A place on a body or an item: laying one on the other attaches them. */
export type Frame = { origin: Vector3; up: Vector3; out: Vector3 };

export function frame(origin: Vector3, up: Vector3, out: Vector3): Frame {
  const u = up.clone().normalize();
  return { origin, up: u, out: out.clone().projectOnPlane(u).normalize() };
}

/** Up is z and out is y. */
export const matrixOf = ({ origin, up, out }: Frame) =>
  new Matrix4()
    .makeBasis(new Vector3().crossVectors(out, up), out, up)
    .setPosition(origin.x, origin.y, origin.z);
