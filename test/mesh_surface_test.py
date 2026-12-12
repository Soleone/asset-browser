"""Run with $MESH_MODELS/blender -b --python-exit-code 1 --python test/mesh_surface_test.py."""
from pathlib import Path
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mesh'))
from surface_fit import refit


def fit(points, targets):
    class Source:
        def closest_point_on_mesh(self, point):
            return True, Vector(targets.get(tuple(point), point)), None, 0

    mesh = bpy.data.meshes.new('test')
    triangles = [(i, i + 1, i + 2) for i in range(0, len(points), 3)]
    mesh.from_pydata(points, [], triangles)
    assert refit(mesh, Source(), 1.0)
    assert len(mesh.polygons) == len(triangles) and len(mesh.vertices) == len(points)
    return [v.co.copy() for v in mesh.vertices]


# Pulling the common tip past the first triangle's base would flip it. Back off on both sides of the split.
tip = (0, .5, 0)
seam = fit([(-1, 0, 0), (1, 0, 0), tip, tip, (1, 1, 0), (-1, 1, 0)], {tip: (0, -.5, 0)})
assert seam[2] == seam[3] and .25 <= seam[2].y < .5

# Two disjoint triangles would cross without flipping. An unrelated face should still move one cell.
wall = [(0, -1, -1), (0, 1, -1), (0, 0, 1)]
free = [(3, 0, 0), (4, 0, 0), (3, 1, 0)]
targets = {p: (p[0], p[1], 2) for p in free}
targets[(.25, 0, 0)] = (-.125, 0, 0)
result = fit(wall + [(.25, 0, 0), (.25, 1, 0), (.25, 0, 1)] + free, targets)
assert 0 < result[3].x < .25, result[3]
assert all(p.z == 1 for p in result[-3:])
