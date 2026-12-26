"""Run with $MESH_MODELS/blender -b --python-exit-code 1 --python test/mesh_apart_test.py."""
from pathlib import Path
import sys

import bmesh
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mesh/creature'))
from apart import SLACK, Solid, smooth


def ball(radius, middle, turned=False):
    """A round shell around a point, or one that faces inward."""
    b = bmesh.new()
    bmesh.ops.create_icosphere(b, subdivisions=3, radius=radius)
    v = np.array([x.co[:] for x in b.verts]) + middle
    f = np.array([[x.index for x in t.verts] for t in b.faces])
    b.free()
    return v, f[:, ::-1] if turned else f


# Two balls on a joint each. The first has a hidden layer inside and a hole in its skin.
parts = [ball(.2, (0, 0, .3)), ball(.17, (0, 0, .3), True), ball(.1, (.6, 0, .3))]
parts[0] = parts[0][0], parts[0][1][1:]
first = np.cumsum([0, *(len(v) for v, _ in parts)])
v = np.concatenate([p[0] for p in parts])
f = np.concatenate([p[1] + n for p, n in zip(parts, first)])
w = np.zeros((len(v), 2))
w[:first[2], 0] = w[first[2]:, 1] = 1
solid = Solid(v, f, w)
big, small = (solid.part(w[:, k] > .9) for k in range(2))

# Each is filled up to its middle, and no ball sticks out of it.
for part, radius, middle in ((big, .2, (0, 0, .3)), (small, .1, (.6, 0, .3))):
    assert abs(part.r.max() - radius) < 2.5 * SLACK, part.r.max()
    assert (np.linalg.norm(part.at - middle, axis=1) + part.r).max() < radius + SLACK

# The balls go where their joint goes.
T = np.tile(np.eye(4), (3, 2, 1, 1))
T[2, 1, 0, 3] = -.4
assert np.allclose(small.move(T)[2], small.at - [.4, 0, 0]) and np.allclose(big.move(T)[2], big.at)

# A correction in a clip that repeats goes over from its end to its start.
x = np.zeros((30, 1))
x[0] = 1
assert smooth(x, True)[-1] > .05 and smooth(x, False)[-1] < 1e-6
print('ok')
