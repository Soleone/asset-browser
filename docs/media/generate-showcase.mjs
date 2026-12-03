// Original, procedural fixtures. See docs/showcase.md for provenance and regeneration.
import { mkdir, writeFile } from "node:fs/promises";
import sharp from "sharp";
// Use the same Three version as the real browser preview, from the web workspace.
import {
  Box3,
  BoxGeometry,
  Color,
  CylinderGeometry,
  Group,
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  TorusGeometry,
  Vector2,
  Vector3,
} from "../../web/node_modules/three/build/three.module.js";
import { GLTFExporter } from "../../web/node_modules/three/examples/jsm/exporters/GLTFExporter.js";

// GLTFExporter uses FileReader for its final Blob, even when the model has no images.
globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};

const out = new URL("../../web/src/showcase/assets/", import.meta.url);
await mkdir(out, { recursive: true });
const save = (file, data) => writeFile(new URL(file, out), data);
const packs = { harbor: "Harbor Workshop", market: "Old Town Market" };
const oak = "#ad7040",
  endgrain = "#71452d",
  brass = "#d7a452",
  iron = "#495e66";
const teal = "#55908b",
  clay = "#c96d51",
  sage = "#7c946e",
  flax = "#dcc491";
const part = (shape, color, x, y, z) => {
  const mesh = new Mesh(shape, new MeshStandardMaterial({ color, roughness: 0.82 }));
  mesh.position.set(x, y, z);
  return mesh;
};
const box = (color, size, at = [0, 0, 0]) => part(new BoxGeometry(...size), color, ...at);
const cylinder = (color, top, bottom, height, at, sides = 12) =>
  part(new CylinderGeometry(top, bottom, height, sides), color, ...at);
const ring = (color, radius, tube, at, tilt = Math.PI / 2) => {
  const mesh = part(new TorusGeometry(radius, tube, 6, 22), color, ...at);
  mesh.rotation.x = tilt;
  return mesh;
};
const turned = (color, profile) =>
  part(
    new LatheGeometry(
      profile.map(([r, y]) => new Vector2(r, y)),
      16,
    ),
    color,
    0,
    0,
    0,
  );
const spread = (count, step, create) =>
  Array.from({ length: count }, (_, i) => create((i - (count - 1) / 2) * step, i));
const beam = (color, from, to, width) => {
  const a = new Vector3(...from),
    b = new Vector3(...to);
  const mesh = box(color, [width, a.distanceTo(b), width], a.clone().lerp(b, 0.5).toArray());
  mesh.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), a.sub(b).normalize());
  return mesh;
};

/** @type {[pack: 'harbor' | 'market', stem: string, caption: string, tags: string[], parts: InstanceType<typeof Mesh>[]][]} */
const models = [
  [
    "harbor",
    "Signal_Lantern",
    "A square brass signal lantern with amber panes, a sloped hood and a hanging ring.",
    ["brass", "lighting", "dock"],
    [
      box(brass, [0.52, 0.09, 0.52], [0, 0.09, 0]),
      box("#ffaa51", [0.36, 0.49, 0.36], [0, 0.37, 0]),
      ...[-0.22, 0.22].flatMap((x) =>
        [-0.22, 0.22].map((z) => box(iron, [0.055, 0.56, 0.055], [x, 0.38, z])),
      ),
      cylinder(brass, 0.23, 0.41, 0.22, [0, 0.73, 0], 4),
      ring(iron, 0.12, 0.021, [0, 0.9, 0], 0),
    ],
  ],
  [
    "harbor",
    "Cargo_Crate",
    "A square shipping crate made of oak slats, with reinforced edges and a diagonal brace.",
    ["wood", "shipping", "storage"],
    [
      box(endgrain, [0.92, 0.83, 0.84], [0, 0.43, 0]),
      ...spread(5, 0.165, (y, i) =>
        box(i % 2 ? "#bb814c" : oak, [0.95, 0.155, 0.87], [0, y + 0.43, 0]),
      ),
      ...[-0.4, 0.4].map((x) => box(endgrain, [0.105, 0.91, 0.93], [x, 0.46, 0])),
      beam("#cd8e51", [-0.37, 0.12, 0.46], [0.37, 0.8, 0.46], 0.09),
    ],
  ],
  [
    "harbor",
    "Mooring_Bollard",
    "A cast iron dock bollard with a broad cap and four brass mounting bolts.",
    ["iron", "dock", "mooring"],
    [
      box(iron, [0.48, 0.09, 0.48], [0, 0.045, 0]),
      turned(iron, [
        [0, 0.08],
        [0.16, 0.08],
        [0.125, 0.25],
        [0.13, 0.57],
        [0.22, 0.57],
        [0.22, 0.65],
        [0.16, 0.69],
        [0, 0.69],
      ]),
      ...[-0.17, 0.17].flatMap((x) =>
        [-0.17, 0.17].map((z) => cylinder(brass, 0.034, 0.034, 0.024, [x, 0.095, z], 6)),
      ),
    ],
  ],
  [
    "harbor",
    "Rope_Coil",
    "A squat coil of golden hemp rope with a loose end curled around the base.",
    ["rope", "hemp", "mooring"],
    [
      ...spread(6, 0.038, (y, i) =>
        ring(i % 2 ? flax : "#bd9458", 0.29 - i * 0.006, 0.028, [0, 0.13 + y, 0]),
      ),
      ...spread(3, 0.044, (x) => ring(flax, 0.33 + x, 0.026, [-0.02, 0.032, 0.02])),
    ],
  ],
  [
    "harbor",
    "Channel_Buoy",
    "A teal channel buoy with a faded cream stripe and an iron lifting loop.",
    ["painted", "marker", "marine"],
    [
      turned(teal, [
        [0, 0.02],
        [0.16, 0.02],
        [0.3, 0.12],
        [0.38, 0.4],
        [0.38, 0.53],
        [0.31, 0.67],
        [0.13, 0.81],
        [0, 0.83],
      ]),
      cylinder(flax, 0.382, 0.385, 0.095, [0, 0.469, 0], 16),
      ring(iron, 0.09, 0.025, [0, 0.89, 0], 0),
    ],
  ],
  [
    "harbor",
    "Dock_Handcart",
    "A low plank handcart with twin spoked wheels and a long pull handle.",
    ["wood", "shipping", "wheels"],
    [
      ...spread(5, 0.12, (z) => box(oak, [0.95, 0.085, 0.114], [0, 0.36, z])),
      ...[-0.24, 0.24].map((z) => box(endgrain, [1.02, 0.08, 0.07], [0, 0.28, z])),
      ...[-0.35, 0.35].flatMap((z) => [
        ring(iron, 0.22, 0.035, [-0.16, 0.25, z], 0),
        ...[0, Math.PI / 3, (Math.PI * 2) / 3].map((angle) => {
          const spoke = box(brass, [0.035, 0.4, 0.033], [-0.16, 0.25, z]);
          spoke.rotation.z = angle;
          return spoke;
        }),
      ]),
      beam(endgrain, [0.3, 0.34, 0], [1.21, 0.55, 0], 0.055),
      box(endgrain, [0.06, 0.06, 0.32], [1.22, 0.55, 0]),
    ],
  ],
  [
    "market",
    "Terracotta_Jar",
    "A wide terracotta storage jar with a flared rim and incised rings around its shoulder.",
    ["clay", "storage", "vessel"],
    [
      turned(clay, [
        [0, 0.01],
        [0.24, 0.01],
        [0.34, 0.13],
        [0.4, 0.37],
        [0.37, 0.57],
        [0.24, 0.69],
        [0.235, 0.78],
        [0.28, 0.8],
        [0.28, 0.85],
        [0.21, 0.85],
        [0.2, 0.72],
        [0.3, 0.52],
        [0.24, 0.23],
        [0, 0.08],
      ]),
      ...[0.48, 0.52, 0.56].map((y, i) => ring("#924f39", 0.387 - i * 0.009, 0.01, [0, y, 0])),
    ],
  ],
  [
    "market",
    "Olive_Amphora",
    "A tall olive-green amphora with two curved handles and a narrow foot.",
    ["ceramic", "storage", "vessel"],
    [
      turned(sage, [
        [0, 0.01],
        [0.14, 0.01],
        [0.17, 0.08],
        [0.29, 0.32],
        [0.32, 0.5],
        [0.27, 0.64],
        [0.12, 0.72],
        [0.12, 0.86],
        [0.16, 0.87],
        [0.16, 0.91],
        [0.093, 0.91],
        [0.09, 0.69],
        [0.19, 0.53],
        [0, 0.17],
      ]),
      ...[-0.23, 0.23].map((x) => ring(sage, 0.13, 0.03, [x, 0.65, 0], 0)),
      ring(brass, 0.161, 0.012, [0, 0.895, 0]),
    ],
  ],
  [
    "market",
    "Glazed_Bowl",
    "A shallow turquoise serving bowl with a foot ring and an ochre rim.",
    ["ceramic", "dish", "vessel"],
    [
      turned(teal, [
        [0, 0.01],
        [0.19, 0.01],
        [0.19, 0.06],
        [0.24, 0.09],
        [0.35, 0.18],
        [0.43, 0.32],
        [0.42, 0.355],
        [0.39, 0.35],
        [0.34, 0.23],
        [0.24, 0.145],
        [0, 0.13],
      ]),
      ring(brass, 0.412, 0.015, [0, 0.34, 0]),
    ],
  ],
  [
    "market",
    "Counter_Scale",
    "A brass balance scale with two suspended weighing pans and a dark wood base.",
    ["brass", "shop", "weights"],
    [
      box(endgrain, [0.61, 0.08, 0.32], [0, 0.04, 0]),
      cylinder(brass, 0.035, 0.075, 0.56, [0, 0.35, 0]),
      box(brass, [0.84, 0.038, 0.046], [0, 0.61, 0]),
      ...[-0.37, 0.37].flatMap((x) => [
        cylinder(brass, 0.17, 0.115, 0.062, [x, 0.31, 0]),
        beam(iron, [x, 0.61, 0], [x - 0.14, 0.34, 0], 0.011),
        beam(iron, [x, 0.61, 0], [x + 0.14, 0.34, 0], 0.011),
        beam(iron, [x, 0.61, 0], [x, 0.34, 0.14], 0.011),
      ]),
    ],
  ],
  [
    "market",
    "Canvas_Awning",
    "A timber produce stall with a rust-and-cream striped canvas canopy.",
    ["canvas", "shop", "wood"],
    [
      ...[-0.48, 0.48].flatMap((x) =>
        [-0.24, 0.24].map((z) => box(endgrain, [0.055, 1.07, 0.055], [x, 0.535, z])),
      ),
      box(oak, [1.04, 0.075, 0.55], [0, 0.47, 0]),
      ...spread(9, 0.12, (x, i) =>
        beam(i % 2 ? flax : clay, [x, 1.23, -0.29], [x, 1.0, 0.33], 0.122),
      ),
    ],
  ],
  [
    "market",
    "Street_Bench",
    "A slatted park bench with cast iron legs and an angled backrest.",
    ["wood", "iron", "seating"],
    [
      ...spread(4, 0.097, (z) => box(oak, [1.18, 0.049, 0.087], [0, 0.38, z])),
      ...spread(3, 0.095, (y) => box(oak, [1.18, 0.083, 0.044], [0, y + 0.62, -0.2 - y * 0.22])),
      ...[-0.47, 0.47].flatMap((x) => [
        beam(iron, [x, 0, 0.21], [x, 0.35, 0.13], 0.055),
        beam(iron, [x, 0, -0.25], [x, 0.73, -0.225], 0.055),
        beam(iron, [x, 0.35, -0.21], [x, 0.35, 0.15], 0.055),
      ]),
    ],
  ],
];

// Rasterize the actual mesh with a fixed, lit catalog camera. Flat silhouettes stay legible at card size.
async function thumbnail(model, bounds, pack) {
  const center = bounds.getCenter(new Vector3());
  const frame = bounds.getSize(new Vector3()).length() * 0.52;
  const camera = new OrthographicCamera(-frame, frame, frame, -frame, 0.1, frame * 10);
  const view = new Vector3(1.8, 1.3, 2.65).normalize();
  camera.position.copy(center).addScaledVector(view, frame * 4);
  camera.lookAt(center);
  camera.updateMatrixWorld();
  const light = new Vector3(-0.6, 1.0, 0.9).normalize();
  const size = 768;
  const rgba = Buffer.alloc(size * size * 4);
  const depth = new Float32Array(size * size).fill(Infinity);
  const edge = (a, b, x, y) => (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
  for (const mesh of model.children) {
    const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
    const points = geo.attributes.position;
    for (let i = 0; i < points.count; i += 3) {
      const [a, b, c] = [i, i + 1, i + 2].map((j) =>
        new Vector3().fromBufferAttribute(points, j).applyMatrix4(mesh.matrixWorld),
      );
      const n = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).normalize();
      if (n.dot(view) <= 1e-5) continue;
      const color = mesh.material.color
        .clone()
        .multiplyScalar(0.43 + 0.67 * Math.max(0, n.dot(light)))
        .getHex();
      for (const v of [a, b, c]) {
        v.project(camera);
        v.x = ((1 + v.x) * size) / 2;
        v.y = ((0.95 - v.y) * size) / 2;
      }
      const area = edge(a, b, c.x, c.y);
      for (
        let y = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y)));
        y < Math.min(size, Math.ceil(Math.max(a.y, b.y, c.y)));
        y++
      ) {
        for (
          let x = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x)));
          x < Math.min(size, Math.ceil(Math.max(a.x, b.x, c.x)));
          x++
        ) {
          const u = edge(b, c, x + 0.5, y + 0.5) / area;
          const v = edge(c, a, x + 0.5, y + 0.5) / area;
          const w = 1 - u - v;
          if (u < 0 || v < 0 || w < 0) continue;
          const z = u * a.z + v * b.z + w * c.z,
            pixel = y * size + x;
          if (z >= depth[pixel]) continue;
          depth[pixel] = z;
          rgba.writeUInt32BE(((color << 8) | 255) >>> 0, pixel * 4);
        }
      }
    }
  }
  const overlay = await sharp(rgba, { raw: { width: size, height: size, channels: 4 } })
    .resize(384)
    .png()
    .toBuffer();
  const shadow = center.clone().setY(bounds.min.y).project(camera);
  const [inside, outside] = pack === "harbor" ? ["#354754", "#17242e"] : ["#514940", "#2f2827"];
  const art = `<defs><radialGradient id="studio"><stop stop-color="${inside}"/><stop offset="1" stop-color="${outside}"/></radialGradient><filter id="soft"><feGaussianBlur stdDeviation="9"/></filter></defs>
    <rect width="384" height="384" fill="url(#studio)"/><ellipse cx="192" cy="${190 - shadow.y * 192}" rx="101" ry="21" fill="#111315" opacity=".67" filter="url(#soft)"/>`;
  return tile(art)
    .composite([{ input: overlay }])
    .webp({ quality: 88 })
    .toBuffer();
}

const tile = (art) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="384" height="384" viewBox="0 0 384 384">${art}</svg>`,
    ),
  );
const assets = [];
for (const [pack, stem, caption, tags, parts] of models) {
  const name = `SM_${stem}`;
  const model = new Group().add(...parts);
  model.name = name;
  const bounds = new Box3().setFromObject(model);
  const file = `${name}.glb`,
    preview = `${name}.webp`;
  const bytes = Buffer.from(await new GLTFExporter().parseAsync(model, { binary: true }));
  await save(file, bytes);
  await save(preview, await thumbnail(model, bounds, pack));
  const triangles = parts.reduce(
    (sum, mesh) =>
      sum + (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3,
    0,
  );
  const size = bounds
    .getSize(new Vector3())
    .toArray()
    .map((m) => Math.round(m * 100))
    .join(" × ");
  assets.push({
    pack,
    name,
    kind: "static-mesh",
    caption,
    tags,
    file,
    preview,
    bytes: bytes.length,
    facts: [
      ["Triangles", String(triangles)],
      ["Size (W × H × D)", `${size} cm`],
    ],
  });
}

/** @type {[pack: 'harbor' | 'market', name: string, caption: string, tags: string[], base: string, accent: string, rows: number][]} */
const textures = [
  [
    "harbor",
    "T_Painted_Planks",
    "A seamless swatch of weathered teal planks, with dark seams and worn grain.",
    ["wood", "painted", "tileable"],
    "#47776f",
    "#1e4748",
    6,
  ],
  [
    "market",
    "T_Terracotta_Pavers",
    "A tileable swatch of staggered clay pavers with warm tonal variation and recessed joints.",
    ["clay", "floor", "tileable"],
    "#b16b52",
    "#623e36",
    8,
  ],
];
for (const [pack, name, caption, tags, base, accent, rows] of textures) {
  const color = new Color(base);
  const art =
    `<rect width="384" height="384" fill="${accent}"/>` +
    spread(rows, 384 / rows, (_, i) => {
      const h = 384 / rows,
        y = i * h + 2;
      const fill = `#${color
        .clone()
        .multiplyScalar(0.76 + ((i * 7) % 9) / 20)
        .getHexString()}`;
      const width = pack === "market" ? 96 : 384;
      return Array.from({ length: 384 / width + 1 }, (_, j) => {
        const x = j * width - (i % 2) * (width / 2);
        return `<rect x="${x}" y="${y}" width="${width - 3}" height="${h - 4}" rx="2" fill="${fill}"/><path d="M${x + 7} ${y + h * 0.25}h${width - 16}m${10 - width} ${h * 0.31}h${width - 29}" stroke="${accent}" opacity=".36" stroke-width="2"/>`;
      }).join("");
    }).join("");
  const file = `${name}.webp`;
  const bytes = await tile(art).webp({ quality: 88 }).toBuffer();
  await save(file, bytes);
  assets.push({
    pack,
    name,
    kind: "texture",
    caption,
    tags,
    file,
    preview: file,
    bytes: bytes.length,
    facts: [
      ["Resolution", "384 × 384 px"],
      ["Channels", "RGB"],
    ],
  });
}

await save("catalog.json", JSON.stringify({ packs, assets }, null, 2) + "\n");
