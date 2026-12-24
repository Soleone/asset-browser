"""Shared GPU geometry operations. No model imports or inference on replay."""
import math

import cumesh
import numpy as np
import torch
import trimesh

from full_color import see_through


def remesh(vertices, faces, resolution, center, size):
    surface = cumesh.CuMesh()
    surface.init(*cumesh.remeshing.remesh_narrow_band_dc(
        vertices, faces, center=center, scale=size * (resolution + 3) / resolution,
        resolution=resolution, band=1, project_back=0, bvh=cumesh.cuBVH(vertices, faces)))
    return surface


def drop_hidden(surface, grid=None):
    """Keeps the faces a ray can reach from outside, also through glass, and their neighbors. remesh wraps both sides of a wall, so half
    its faces line the closed inside of an object, where they would take half the triangles and texture.
    Props only: rig.py's pose fit needs the hidden layer, or a cape outweighs the legs and turns them by up to 30 degrees."""
    vertices, faces = surface.read()
    corners = vertices[faces.long()]
    normals = torch.nn.functional.normalize(
        torch.linalg.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), dim=1)
    size = float((vertices.amax(0) - vertices.amin(0)).max())
    starts = corners.mean(1) + normals * size * 1e-3
    solid = faces if grid is None else faces[~see_through(grid, corners.mean(1))]
    if len(solid) < 9:  # all glass, and too few for cuBVH
        return
    rays = cumesh.cuBVH(vertices, solid)
    seen = torch.zeros(len(faces), dtype=torch.bool, device="cuda")
    for i in range(128):  # directions spread evenly over a sphere
        z = 1 - (2 * i + 1) / 128
        radius, turn = math.sqrt(1 - z * z), (i + .5) * math.pi * (1 + math.sqrt(5))
        direction = torch.tensor([radius * math.cos(turn), radius * math.sin(turn), z], device="cuda")
        left = torch.nonzero(~seen & (normals @ direction > 0)).ravel()
        if len(left):
            hit = rays.ray_trace(starts[left], direction.expand(len(left), 3))[1]
            seen[left[hit < 0]] = True
    # The neighbors close pinholes in creases no ray got into.
    near = torch.zeros(len(vertices), dtype=torch.bool, device="cuda")
    near[faces[seen].long().ravel()] = True
    surface.remove_faces(near[faces.long()].any(1))  # despite its name, CuMesh keeps the marked faces


def simplify(surface, faces):
    surface.simplify(faces)
    surface.remove_duplicate_faces()
    surface.repair_non_manifold_edges()
    surface.remove_small_connected_components(1e-5)
    surface.fill_holes(max_hole_perimeter=3e-2)
    surface.unify_face_orientations()
    return surface.read()


def replay(path, target, grid, kind):
    mesh = trimesh.load(path, process=False)
    v = torch.tensor(mesh.vertices, device='cuda', dtype=torch.float32)
    f = torch.tensor(mesh.faces, device='cuda', dtype=torch.int32)
    lo, hi = v.amin(0), v.amax(0)
    if grid:
        surface = remesh(v, f, grid, (lo + hi) / 2, float((hi - lo).max()))
    else:
        surface = cumesh.CuMesh()
        surface.init(v, f)
    if kind != "character":
        grid = path.with_suffix('.grid.npz')
        drop_hidden(surface, np.load(grid) if kind == 'prop' and grid.exists() else None)
    points, triangles = simplify(surface, target)
    if not len(triangles) or not points.isfinite().all() or triangles.min() < 0 or triangles.max() >= len(points):
        raise ValueError('Invalid simplified geometry')
    if ((points.amax(0) - points.amin(0)) < (hi - lo) * .9).any():
        raise ValueError('Simplification removed part of the silhouette')
    trimesh.Trimesh(points.cpu().numpy(), triangles.cpu().numpy(), process=False).export(
        path.with_name(f'{path.stem}_{target}.ply'))


if __name__ == '__main__':
    from pathlib import Path
    import sys
    replay(Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4])
