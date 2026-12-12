"""Shared GPU geometry operations. No model imports or inference on replay."""
import cumesh
import torch
import trimesh


def remesh(vertices, faces, resolution, center, size):
    surface = cumesh.CuMesh()
    surface.init(*cumesh.remeshing.remesh_narrow_band_dc(
        vertices, faces, center=center, scale=size * (resolution + 3) / resolution,
        resolution=resolution, band=1, project_back=0, bvh=cumesh.cuBVH(vertices, faces)))
    return surface


def simplify(surface, faces):
    surface.simplify(faces)
    surface.remove_duplicate_faces()
    surface.repair_non_manifold_edges()
    surface.remove_small_connected_components(1e-5)
    surface.fill_holes(max_hole_perimeter=3e-2)
    surface.unify_face_orientations()
    return surface.read()


def replay(path, target, grid):
    mesh = trimesh.load(path, process=False)
    v = torch.tensor(mesh.vertices, device='cuda', dtype=torch.float32)
    f = torch.tensor(mesh.faces, device='cuda', dtype=torch.int32)
    lo, hi = v.amin(0), v.amax(0)
    if grid:
        surface = remesh(v, f, grid, (lo + hi) / 2, float((hi - lo).max()))
    else:
        surface = cumesh.CuMesh()
        surface.init(v, f)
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
    replay(Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]))
