import { closeSync, openSync, readSync } from 'node:fs';

function multiply(a, b) {
  return Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + i % 4] * b[(i - i % 4) + k], 0));
}

function matrixOf({ matrix, translation: [x, y, z] = [0, 0, 0], rotation: [a, b, c, w] = [0, 0, 0, 1], scale: [u, v, s] = [1, 1, 1] }) {
  return matrix ?? [
    (1 - 2 * (b * b + c * c)) * u, 2 * (a * b + c * w) * u, 2 * (a * c - b * w) * u, 0,
    2 * (a * b - c * w) * v, (1 - 2 * (a * a + c * c)) * v, 2 * (b * c + a * w) * v, 0,
    2 * (a * c + b * w) * s, 2 * (b * c - a * w) * s, (1 - 2 * (a * a + b * b)) * s, 0,
    x, y, z, 1];
}

// Width, depth and height of a GLB in centimeters, like Unreal's. Reads only its JSON, where every mesh notes its bounds.
export function meshSizeCm(file) {
  const fd = openSync(file);
  let gltf;
  try {
    const header = Buffer.alloc(20);
    readSync(fd, header, 0, 20, 0);
    const json = Buffer.alloc(header.readUInt32LE(12));
    readSync(fd, json, 0, json.length, 20);
    gltf = JSON.parse(json);
  } finally { closeSync(fd); }
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  const visit = (index, parent) => {
    const node = gltf.nodes[index];
    const world = multiply(parent, matrixOf(node));
    for (const { attributes } of gltf.meshes?.[node.mesh]?.primitives ?? []) {
      const { min, max } = gltf.accessors[attributes.POSITION];
      for (let corner = 0; corner < 8; corner++) {
        const point = [0, 1, 2].map(axis => (corner >> axis & 1 ? max : min)[axis]);
        for (const axis of [0, 1, 2]) {
          const at = world[axis] * point[0] + world[4 + axis] * point[1] + world[8 + axis] * point[2] + world[12 + axis];
          low[axis] = Math.min(low[axis], at);
          high[axis] = Math.max(high[axis], at);
        }
      }
    }
    node.children?.forEach(child => visit(child, world));
  };
  gltf.scenes[gltf.scene ?? 0].nodes.forEach(index => visit(index, matrixOf({})));
  // glTF's Y points up.
  const size = [0, 2, 1].map(axis => Math.round((high[axis] - low[axis]) * 1000) / 10);
  if (!size.every(Number.isFinite)) throw new Error('No mesh in the file');
  return size;
}
