import { Vector3 } from "three";
import { type Frame, type Shape, frame, hit, quantile } from "@/gear/shape";

/**
 * Where an item is held, hung or worn, from its shape alone.
 * hold: inside its grip, up towards the blade or head, out towards its edge. hang: at the top of its ring, it swings.
 * flat: on the side that lies against the body. pack: on the back panel of a bag. hat: at the top inside.
 */
type Kind = "hold" | "hang" | "flat" | "pack" | "hat";
export type Handle = Frame & {
  kind: Kind;
  /** Half of how thick the grip is, once slimmed. */
  radius?: number;
  /** Slims a grip too thick for a hand, for the points it moves. */
  slim?: (point: Vector3) => void;
  /** The room in a hat. high: 0 when it is open at the top. */
  inside?: { wide: number; deep: number; high: number };
  /** How far a bag's middle lies below and behind its straps, and a hanging item's below its ring. */
  center: Vector3;
};

/** The thickest a hand still closes around, across. */
const HAND = 0.04;
const SAMPLES = 40000;
const swings = /lantern|lamp|\bkeys?\b|bucket|censer|purse|pouch|\bbag|cage|chain|\bbell/i;

/** Points spread evenly over the surface, the same ones every time, with which way each faces. */
function spread({ points, triangles }: Shape) {
  let seed = 1;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normals = triangles.map(([a, b, c]) =>
    new Vector3()
      .subVectors(points[b], points[a])
      .cross(new Vector3().subVectors(points[c], points[a])),
  );
  const areas = normals.map((normal) => normal.length());
  const total = areas.reduce((sum, area) => sum + area, 0);
  const at: Vector3[] = [];
  const facing: Vector3[] = [];
  let owed = 0;
  triangles.forEach(([a, b, c], i) => {
    owed += (areas[i] / total) * SAMPLES;
    if (owed < 1) return;
    const normal = normals[i].clone().normalize();
    for (; owed >= 1; owed--) {
      let u = random();
      let v = random();
      if (u + v > 1) [u, v] = [1 - u, 1 - v];
      at.push(
        points[a]
          .clone()
          .multiplyScalar(1 - u - v)
          .addScaledVector(points[b], u)
          .addScaledVector(points[c], v),
      );
      facing.push(normal);
    }
  });
  return { at, facing };
}

const meanOf = (points: Vector3[]) =>
  points
    .reduce((sum, point) => sum.add(point), new Vector3())
    .multiplyScalar(1 / Math.max(points.length, 1));

/** The three directions a cloud of points spreads in, the longest first (Jacobi's method). */
function axesOf(points: Vector3[], mean: Vector3) {
  const m = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const point of points) {
    const d = [point.x - mean.x, point.y - mean.y, point.z - mean.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[i][j] += d[i] * d[j];
  }
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 30; sweep++)
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ]) {
      if (Math.abs(m[p][q]) < 1e-12) continue;
      const angle = Math.atan2(2 * m[p][q], m[q][q] - m[p][p]) / 2;
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      for (let k = 0; k < 3; k++)
        [m[k][p], m[k][q]] = [c * m[k][p] - s * m[k][q], s * m[k][p] + c * m[k][q]];
      for (let k = 0; k < 3; k++)
        [m[p][k], m[q][k]] = [c * m[p][k] - s * m[q][k], s * m[p][k] + c * m[q][k]];
      for (let k = 0; k < 3; k++)
        [v[k][p], v[k][q]] = [c * v[k][p] - s * v[k][q], s * v[k][p] + c * v[k][q]];
    }
  return [0, 1, 2]
    .toSorted((a, b) => m[b][b] - m[a][a])
    .map((k) => new Vector3(v[0][k], v[1][k], v[2][k]).normalize());
}

/** What an item is, for the place it goes to. */
function kindOf(place: string, name: string, long: boolean, thin: boolean): Kind {
  if (place === "head") return "hat";
  if (place.startsWith("arm")) return "flat";
  if (swings.test(name.replace(/[_-]/g, " ")) && place !== "back") return "hang";
  if (long) return "hold";
  if (thin) return place.startsWith("hand") || place === "mouth" ? "hold" : "flat";
  if (place === "back") return "pack";
  return place.startsWith("hand") || place === "mouth" ? "hold" : "flat";
}

export function findHandle(shape: Shape, place: string, name: string): Handle {
  const { at, facing } = spread(shape);
  const mean = meanOf(at);
  const axes = axesOf(at, mean);
  const along = at.map((point) => {
    const d = point.clone().sub(mean);
    return axes.map((axis) => d.dot(axis));
  });
  const range = (k: number, low = 0.005, high = 0.995) => {
    const values = along.map((q) => q[k]);
    return [quantile(values, low), quantile(values, high)];
  };
  const size = [0, 1, 2].map((k) => {
    const [low, high] = range(k);
    return high - low;
  });
  const deviation = (k: number) =>
    Math.sqrt(along.reduce((sum, q) => sum + q[k] ** 2, 0) / along.length);
  const long = deviation(0) > 2.6 * deviation(1) && size[0] > 0.2;
  const kind = kindOf(place, name, long, size[2] < 0.35 * size[1]);
  const done = (found: Frame & Partial<Handle>): Handle => ({ kind, center: mean, ...found });
  const ys = at.map((point) => point.y);
  const [bottom, top] = [quantile(ys, 0), quantile(ys, 1)];
  const up = new Vector3(0, 1, 0);
  const front = new Vector3(0, 0, 1);

  if (kind === "hold") return done(long ? grip(along, axes, mean) : clasp(at, mean));
  if (kind === "hang") {
    const ring = at.filter((point) => point.y > top - Math.max(0.012, 0.02 * (top - bottom)));
    const flat = Math.abs(axes[2].y) < 0.9 ? axes[2] : front;
    return done(frame(meanOf(ring).setY(top - 0.006), up, flat));
  }
  if (kind === "pack") {
    const middle = new Vector3(
      ...(["x", "y", "z"] as const).map((k) =>
        quantile(
          at.map((point) => point[k]),
          0.5,
        ),
      ),
    );
    // Straps stick out far but have little surface, so the bag's middle lies away from them.
    const reach = (way: Vector3) => {
      const values = at.map((point) => point.dot(way));
      return quantile(values, 1) - quantile(values, 0);
    };
    const side = new Vector3(1, 0, 0);
    const deep = reach(side) < 0.8 * reach(front) ? side : front;
    const lean = at.map((point) => point.dot(deep));
    const straps = quantile(lean, 1) + quantile(lean, 0) > 2 * quantile(lean, 0.5) ? 1 : -1;
    const out = deep.clone().multiplyScalar(-straps);
    const across = new Vector3().crossVectors(up, out);
    const width = reach(across);
    const panel = at.filter(
      (point, i) =>
        facing[i].dot(out) < -0.7 && Math.abs(point.clone().sub(middle).dot(across)) < 0.25 * width,
    );
    const back = panel.length
      ? quantile(
          panel.map((point) => point.dot(out)),
          0.5,
        )
      : middle.dot(out);
    const origin = middle.clone().addScaledVector(out, back - middle.dot(out));
    return done(frame(origin.setY(bottom + 0.72 * (top - bottom)), up, out));
  }
  if (kind === "hat") {
    // Under the top, since a brim or a chin strap can reach far to one side.
    const crown = meanOf(at.filter((point) => point.y > top - 0.25 * (top - bottom)));
    const center = crown.setY((bottom + top) / 2);
    const dome = hit(shape, center, up)?.point;
    // A crown is open at the top and rests a hand's breadth down the head.
    const peak = dome?.y ?? Math.min(top, bottom + 0.07);
    const level = center.clone().setY(peak - 0.35 * (peak - bottom));
    const walls = [new Vector3(1, 0, 0), front].map((way) => {
      const [one, other] = [1, -1].map(
        (sign) => hit(shape, level, way.clone().multiplyScalar(sign))?.distance,
      );
      const edges = at.map((point) => point.dot(way));
      const [low, high] =
        one && other
          ? [level.dot(way) - other, level.dot(way) + one]
          : [quantile(edges, 0), quantile(edges, 1)];
      // The room inside need not lie in the middle of the brim.
      level.addScaledVector(way, (low + high) / 2 - level.dot(way));
      return high - low;
    });
    const wide = Math.min(...walls);
    return done({
      ...frame(level.setY(peak), up, front),
      inside: { wide, deep: Math.min(walls[1], 1.4 * wide), high: dome ? peak - bottom : 0 },
    });
  }
  // The front of a shield bulges and its back is flat or hollow, unless a handle or straps stick out far.
  const depth = along.map((q) => q[2]);
  const bulge = [1, -1].map((side) => {
    const outer = depth.flatMap((d, i) => (facing[i].dot(axes[2]) * side > 0.5 ? [d * side] : []));
    return outer.length ? quantile(outer, 0.99) - quantile(outer, 0.3) : 0;
  });
  let away = bulge[0] >= bulge[1] ? 1 : -1;
  if (Math.abs(bulge[0] - bulge[1]) > 0.06) away = -away;
  const side = axes[2].clone().multiplyScalar(away);
  const behind = quantile(
    depth.map((d) => -d * away),
    0.9,
  );
  return done(
    frame(
      mean.clone().addScaledVector(side, -behind),
      Math.abs(side.y) < 0.9 ? up : front.clone().negate(),
      side,
    ),
  );
}

/** Something without a grip, such as a bottle or a book, is held around its middle. */
function clasp(at: Vector3[], mean: Vector3) {
  const near = at.filter((point) => Math.abs(point.y - mean.y) < 0.02);
  const xs = near.map((point) => point.x);
  const zs = near.map((point) => point.z);
  const width = near.length ? quantile(xs, 0.98) - quantile(xs, 0.02) : HAND;
  const depth = near.length ? quantile(zs, 0.98) - quantile(zs, 0.02) : HAND;
  return {
    ...frame(mean.clone(), new Vector3(0, 1, 0), new Vector3(0, 0, 1)),
    radius: Math.min(width, depth) / 2,
  };
}

/** The grip of something long: its round, thin stretch, at the end away from the blade or head. */
function grip(along: number[][], axes: Vector3[], mean: Vector3) {
  const lengths = along.map(([x]) => x);
  const low = quantile(lengths, 0);
  const high = quantile(lengths, 1);
  const n = Math.max(24, Math.floor((high - low) / 0.015));
  const step = (high - low) / n;
  const edge = (i: number) => low + i * step;
  const slices: number[][][] = Array.from({ length: n }, () => []);
  for (const q of along)
    slices[Math.min(n - 1, Math.max(0, Math.floor((q[0] - low) / step)))].push(q);
  const cuts = slices.map((slice) => {
    if (slice.length < 12) return null;
    const [y0, y1, z0, z1] = [1, 2].flatMap((k) => {
      const values = slice.map((q) => q[k]);
      return [quantile(values, 0.03), quantile(values, 0.97)];
    });
    const [wide, deep] = [y1 - y0, z1 - z0];
    return {
      middle: [(y0 + y1) / 2, (z0 + z1) / 2],
      across: Math.max(wide, deep),
      round: Math.max(wide, deep) < 1.45 * Math.max(Math.min(wide, deep), 1e-6),
    };
  });
  const whole = cuts.flatMap((cut) => (cut ? [cut] : []));
  const rounds = whole.filter((cut) => cut.round).map((cut) => cut.across);
  const widest = rounds.length
    ? 1.3 * quantile(rounds, 0.4)
    : 1.2 *
      quantile(
        whole.map((cut) => cut.across),
        0,
      );
  const good = cuts.map(
    (cut) => cut !== null && (cut.round || !rounds.length) && cut.across < widest,
  );
  // Bands and rings around a shaft are no reason to split it.
  let best = [0, n - 1];
  let longest = 0;
  let start = -1;
  let last = -1;
  for (let i = 0; i <= n; i++) {
    if (i < n && good[i]) {
      if (start < 0) start = i;
      last = i;
    } else if (start >= 0 && (i === n || (i - last) * step > 0.06)) {
      if (last - start + 1 > longest) [best, longest] = [[start, last], last - start + 1];
      start = -1;
    }
  }
  const [first, end] = best;
  const count = (from: number, to: number) =>
    slices.slice(from, to).reduce((sum, slice) => sum + slice.length, 0);
  const toward = count(end + 1, n) * (n - end) >= count(0, first) * first ? 1 : -1;
  const run = (end - first + 1) * step;
  const inRun = (i: number) => i >= first && i <= end && good[i];
  const at =
    run < 0.3
      ? (edge(first) + edge(end + 1)) / 2
      : high - low > 1.4
        ? Math.min(Math.max(0, edge(first) + 0.05), edge(end + 1) - 0.05)
        : toward > 0
          ? edge(first) + Math.max(0.09, 0.22 * run)
          : edge(end + 1) - Math.max(0.09, 0.22 * run);
  const held = cuts.filter((cut, i) => cut && inRun(i)).map((cut) => cut!);
  const usual = [0, 1].map((k) =>
    held.length
      ? quantile(
          held.map((cut) => cut.middle[k]),
          0.5,
        )
      : 0,
  );
  const line = (x: number) => {
    const t = Math.min(n - 1, Math.max(0, (x - low) / step - 0.5));
    const i = Math.floor(t);
    const middle = (j: number) => (j < n && good[j] ? cuts[j]!.middle : usual);
    return [0, 1].map((k) => middle(i)[k] + (middle(i + 1)[k] - middle(i)[k]) * (t - i));
  };
  const thick = held.length
    ? quantile(
        held.map((cut) => cut.across),
        0.5,
      )
    : HAND;
  // The way the blade is widest. An axe's is on one side.
  const head = slices.slice(...(toward > 0 ? [end + 1, n] : [0, first])).flat();
  let edgeWay = [1, 0];
  if (head.length > 50) {
    const middle = [1, 2].map((k) => head.reduce((sum, q) => sum + q[k], 0) / head.length);
    let [yy, zz, yz] = [0, 0, 0];
    for (const [, y, z] of head) {
      yy += (y - middle[0]) ** 2;
      zz += (z - middle[1]) ** 2;
      yz += (y - middle[0]) * (z - middle[1]);
    }
    const angle = Math.atan2(2 * yz, yy - zz) / 2;
    edgeWay = [Math.cos(angle), Math.sin(angle)];
    const here = line(at);
    if ((middle[0] - here[0]) * edgeWay[0] + (middle[1] - here[1]) * edgeWay[1] < 0)
      edgeWay = edgeWay.map((v) => -v);
  }
  const place = (x: number, [y, z]: number[]) =>
    new Vector3()
      .addScaledVector(axes[0], x)
      .addScaledVector(axes[1], y)
      .addScaledVector(axes[2], z);
  const k = Math.min(1, HAND / thick);
  const slim = (point: Vector3) => {
    const d = point.clone().sub(mean);
    const x = d.dot(axes[0]);
    const inside = Math.min(x - edge(first), edge(end + 1) - x);
    const ease = Math.min(1, Math.max(0, inside / 0.012 + 0.5));
    if (!ease) return;
    const s = 1 - (1 - k) * ease;
    const middle = line(x);
    const [y, z] = [d.dot(axes[1]), d.dot(axes[2])].map((v, i) => middle[i] + (v - middle[i]) * s);
    point.copy(mean).add(place(x, [y, z]));
  };
  return {
    ...frame(
      mean.clone().add(place(at, line(at))),
      axes[0].clone().multiplyScalar(toward),
      place(0, edgeWay),
    ),
    radius: (thick * k) / 2,
    ...(k < 1 && { slim }),
  };
}
