"""Fit a simplified Blender mesh to its high-poly bake source before UV unwrapping."""
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree


def refit(mesh, source, limit):
    """Fit the coarse shell to the bake source, backing off at folds and layer crossings."""
    # CuMesh can split a seam into coincident vertices. Move them together without welding the topology.
    positions = np.array([v.co[:] for v in mesh.vertices], dtype=np.float32)
    start, index = np.unique(positions, axis=0, return_inverse=True)
    index = index.ravel()
    faces = index[np.asarray([p.vertices[:] for p in mesh.polygons])]
    triangles = faces.tolist()
    target = np.array([source.closest_point_on_mesh(Vector(p))[1][:] for p in start], dtype=np.float32)
    move = target - start
    move *= limit / np.maximum(limit, np.linalg.norm(move, axis=1, keepdims=True))

    def normals(points):
        a, b, c = points[faces].transpose(1, 0, 2)
        return np.cross(b - a, c - a)

    def crossings(points):
        tree = BVHTree.FromPolygons(points.tolist(), triangles, all_triangles=True)
        return {(i, j) for i, j in tree.overlap(tree) if i < j and set(triangles[i]).isdisjoint(triangles[j])}

    original = crossings(start)
    before = normals(start)
    area = np.linalg.norm(before, axis=1)
    for attempt in range(24):
        points = start + move
        after = normals(points)
        # Keep half the projected area and limit normal rotation to about 37 degrees.
        bad = (before * after).sum(1) < area * np.maximum(.5 * area, .8 * np.linalg.norm(after, axis=1))
        for i, j in crossings(points) - original:
            bad[i] = bad[j] = True
        if not bad.any():
            mesh.vertices.foreach_set("co", points[index].ravel())
            mesh.update()
            return True
        # Restoring a vertex can affect its neighbors. Recheck before committing any positions.
        move[faces[bad]] *= .5 if attempt < 5 else 0
    return False
