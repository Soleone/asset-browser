type Attribute = { count: number; getComponent(vertex: number, slot: number): number };

// The GLB may interleave positions, joints and weights in one buffer. Read
// attributes through their stride-aware accessors, never their backing arrays.
export function hasIndexWeights(names: string[], joints: Attribute, weights: Attribute) {
  const index = names.map((name) => /^index_0[123]_r$/.test(name));
  for (let i = 0; i < joints.count; i++) {
    for (let slot = 0; slot < 4; slot++) {
      if (index[joints.getComponent(i, slot)] && weights.getComponent(i, slot) > 0) return true;
    }
  }
  return false;
}
