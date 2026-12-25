"""Shared GPU geometry operations. No model imports or inference on replay."""
import json
import math
import struct

import cumesh
import numpy as np
import torch
import trimesh

from full_color import see_through

PREVIEW_FACES = 150_000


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


def save_preview(path, vertices, faces, color):
    """A colored GLB of the detailed surface, light enough for a browser. glTF wants linear colors and Y up."""
    detailed, detailed_faces = vertices, faces
    preview = cumesh.CuMesh()
    preview.init(vertices, faces)
    vertices, faces = simplify(preview, PREVIEW_FACES)
    _, face_id, uvw = cumesh.cuBVH(detailed, detailed_faces).unsigned_distance(vertices, return_uvw=True)
    color = (color[detailed_faces[face_id.long()].long()] * uvw.unsqueeze(-1)).sum(1).clamp(0, 1)
    linear = torch.where(color <= 0.04045, color / 12.92, ((color + 0.055) / 1.055) ** 2.4)
    rgba = (torch.cat([linear, torch.ones_like(linear[:, :1])], 1) * 65535).round().cpu().numpy().astype(np.uint16)
    points = (vertices @ torch.tensor([[1., 0, 0], [0, 0, -1], [0, 1, 0]], device=vertices.device)).cpu().numpy()
    triangles = faces.cpu().numpy().astype(np.uint32)
    views, accessors, data = [], [], b""
    for array, kind, target in ((points.astype(np.float32), "VEC3", 34962), (rgba, "VEC4", 34962),
                                (triangles.reshape(-1), "SCALAR", 34963)):
        raw = array.tobytes()
        views.append({"buffer": 0, "byteOffset": len(data), "byteLength": len(raw), "target": target})
        accessors.append({"bufferView": len(views) - 1, "count": len(array), "type": kind,
                          "componentType": {"float32": 5126, "uint16": 5123, "uint32": 5125}[str(array.dtype)]})
        data += raw
    accessors[0] |= {"min": points.min(0).tolist(), "max": points.max(0).tolist()}
    accessors[1]["normalized"] = True
    scene = json.dumps({
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "materials": [{"pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 0.8}, "doubleSided": True}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "COLOR_0": 1}, "indices": 2, "material": 0}]}],
        "buffers": [{"byteLength": len(data)}], "bufferViews": views, "accessors": accessors}).encode()
    scene += b" " * (-len(scene) % 4)
    with open(path, "wb") as out:
        out.write(struct.pack("<4sII", b"glTF", 2, 28 + len(scene) + len(data)))
        out.write(struct.pack("<I4s", len(scene), b"JSON") + scene + struct.pack("<I4s", len(data), b"BIN\0") + data)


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
