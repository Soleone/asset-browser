"""Paints the underside of a mesh, which the mesh models guess from a picture taken above. Runs in the TRELLIS env.

usage: python underside.py view <mesh.ply> <view.png>      its shape from straight below, for image.py to paint over
       python underside.py paint <mesh.ply> <painted.png>  that painting back onto the mesh, in the mesh's own tones
"""
import json, sys
from hashlib import sha256
from pathlib import Path

import cumesh
import cv2
import numpy as np
import torch
import trimesh
from PIL import Image

SIZE = 1024
MARGIN = 1.15


def from_below(mesh):
    """The pixel of every vertex, and the face and height seen at every pixel. X goes right and Y down."""
    low, high = mesh.bounds
    scale = SIZE / (max((high - low)[:2]) * MARGIN)
    center = (low + high)[:2] / 2
    cols, rows = ((mesh.vertices[:, :2] - center) * scale + SIZE / 2).astype(int).T
    y, x = (np.mgrid[:SIZE, :SIZE] + 0.5 - SIZE / 2) / scale
    origins = np.dstack([x + center[0], y + center[1], np.full((SIZE, SIZE), low[2] - 0.1)]).reshape(-1, 3)
    rays = torch.tensor(origins, dtype=torch.float32, device="cuda")
    up = torch.tensor([0.0, 0, 1], device="cuda").expand(rays.shape).contiguous()
    surface = cumesh.cuBVH(torch.tensor(np.asarray(mesh.vertices), dtype=torch.float32, device="cuda"),
                           torch.tensor(np.asarray(mesh.faces), dtype=torch.int32, device="cuda"))
    points, faces, _ = surface.ray_trace(rays, up)
    return (rows, cols), faces.cpu().numpy().reshape(SIZE, SIZE), points[:, 2].cpu().numpy().reshape(SIZE, SIZE)


def view(path, out):
    mesh = trimesh.load(path, process=False)
    _, faces, _ = from_below(mesh)
    # One color all over: the painter would keep the smears the mesh has. The shading shows it the shape.
    shade = 1 + 1.5 * np.abs(mesh.face_normals[:, 2:])
    colors = (np.median(mesh.visual.vertex_colors[:, :3], 0) * shade).clip(0, 255)
    Image.fromarray(np.where(faces[..., None] >= 0, colors[faces], 255).astype(np.uint8)).save(out)


def lab(rgb):
    return cv2.cvtColor((rgb[None] / 255).astype(np.float32), cv2.COLOR_RGB2LAB)[0]


def paint(path, painting):
    mesh = trimesh.load(path, process=False)
    pixels, _, heights = from_below(mesh)
    seen = np.abs(mesh.vertices[:, 2] - heights[pixels]) < 0.004 * max(mesh.extents)
    # Walls show up as slivers from below, so they keep their own color.
    weight = (seen * np.clip((np.abs(mesh.vertex_normals[:, 2]) - 0.3) / 0.3, 0, 1))[:, None]
    under = weight[:, 0] > 0.5
    colors = mesh.visual.vertex_colors[:, :3].astype(np.float32)
    new, rest = lab(np.asarray(Image.open(painting).convert("RGB"))[pixels]), lab(colors[~seen])
    new = (new - new[under].mean(0)) * np.minimum(1, 1.5 * rest.std(0) / new[under].std(0)) + np.median(rest, 0)
    new = cv2.cvtColor(new[None].astype(np.float32), cv2.COLOR_LAB2RGB)[0] * 255
    mesh.visual.vertex_colors[:, :3] = (colors + weight * (new - colors)).round().clip(0, 255)
    mesh.export(path)
    # The guessed material has smears too, such as a strip of metal in the wood.
    material = path.with_suffix(".material.npy")
    values = np.load(material)
    values[:] = (values + weight * (np.median(values[under], 0) - values)).round()
    np.save(material, values)
    # A master only keeps files that match the checksums in the mesh's notes.
    sums = {"ply_sha256": path, "material_sha256": material}
    notes = path.with_suffix(".json")
    notes.write_text(json.dumps(json.loads(notes.read_text()) |
                                {key: sha256(file.read_bytes()).hexdigest() for key, file in sums.items()}))


if __name__ == "__main__":
    action, mesh, picture = sys.argv[1:]
    {"view": view, "paint": paint}[action](Path(mesh), picture)
