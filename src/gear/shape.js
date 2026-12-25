import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Matrix4, Vector3 } from 'three';

// A surface in meters, up is y: points, and triangles as three places in them. A character at rest has bones too, with
// where each is and its parent, and per point how much it follows each bone.
export async function readModel(file) {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const root = (await io.read(file)).getRoot();
  const model = { points: [], triangles: [], bones: new Map(), weights: [] };
  const placed = node => new Matrix4().fromArray(node.getWorldMatrix());
  for (const skin of root.listSkins()) {
    const joints = new Set(skin.listJoints());
    for (const joint of joints) {
      const parent = joint.getParentNode();
      model.bones.set(joint.getName(), { rest: placed(joint), parent: joints.has(parent) ? parent.getName() : null });
    }
  }
  for (const node of root.listNodes()) {
    for (const part of node.getMesh()?.listPrimitives() ?? []) addPart(model, part, placed(node), node.getSkin(), placed);
  }
  return model;
}

function addPart(model, part, placement, skin, placed) {
  const start = model.points.length;
  const position = part.getAttribute('POSITION');
  const indices = part.getIndices();
  const count = indices?.getCount() ?? position.getCount();
  const at = i => start + (indices?.getScalar(i) ?? i);
  for (let i = 0; i + 2 < count; i += 3) model.triangles.push([at(i), at(i + 1), at(i + 2)]);
  const joints = skin?.listJoints() ?? [];
  const binds = skin?.getInverseBindMatrices();
  const moves = joints.map((joint, i) => placed(joint).multiply(new Matrix4().fromArray(binds.getElement(i, []))));
  for (let i = 0; i < position.getCount(); i++) {
    const own = new Vector3(...position.getElement(i, []));
    const weights = new Map();
    if (!skin) {
      model.points.push(own.applyMatrix4(placement));
      model.weights.push(weights);
      continue;
    }
    const point = new Vector3();
    const shares = part.getAttribute('WEIGHTS_0').getElement(i, []);
    part
      .getAttribute('JOINTS_0')
      .getElement(i, [])
      .forEach((bone, k) => {
        if (!shares[k]) return;
        point.addScaledVector(own.clone().applyMatrix4(moves[bone]), shares[k]);
        const name = joints[bone].getName();
        weights.set(name, (weights.get(name) ?? 0) + shares[k]);
      });
    model.points.push(point);
    model.weights.push(weights);
  }
}

// Where a ray first meets the surface, from either side.
export function hit({ points, triangles }, origin, direction) {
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
  return nearest < Infinity ? { distance: nearest, point: origin.clone().addScaledVector(direction, nearest) } : null;
}

// A share of the values from the smallest, 0.5 for the middle one.
export function quantile(values, share) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = share * (sorted.length - 1);
  const low = Math.floor(at);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low);
}

// A place on a body or an item: laying one on the other attaches them.
export function frame(origin, up, out) {
  const u = up.clone().normalize();
  return { origin, up: u, out: out.clone().projectOnPlane(u).normalize() };
}

// Up is z and out is y.
export const matrixOf = ({ origin, up, out }) =>
  new Matrix4().makeBasis(new Vector3().crossVectors(out, up), out, up).setPosition(origin.x, origin.y, origin.z);
