"""Stage 2: reference image -> high-poly mesh with TRELLIS.2-4B (MIT).

usage: python mesh_trellis.py <out_dir> <image>... [--type 1024_cascade] [--seeds 42 7]
Writes <out_dir>/<stem>.ply (vertex base color; <stem>-s<seed> with several seeds), <stem>.material.npy
(roughness and metallic in PLY vertex order), <stem>_<tris>.ply per --lows
budget (rebuilt on a coarse voxel grid, then simplified on the GPU, since Blender's decimate stalls on these meshes;
cleanup.py picks them up) and a .json with model, seed, seconds and sizes.
The raw surface is rebuilt and tidied the way TRELLIS's own exporter does it (o_voxel.postprocess.to_glb, remesh=True):
raw, it is full of duplicate and inward faces, so a 20k budget kept as few as 2.7k real triangles.
Exports without o_voxel.to_glb: that bakes through nvdiffrast, whose license is non-commercial. Blender bakes instead.
"""
import os
os.environ["PYTORCH_CUDA_ALLOC_CONF"] = "expandable_segments:True"
import argparse, json, time
from pathlib import Path

import cumesh
import numpy as np
import torch
import trimesh
from PIL import Image
from trellis2.pipelines import Trellis2ImageTo3DPipeline, rembg

MODEL = "microsoft/TRELLIS.2-4B"
MAX_REBUILT_FACES = 20_000_000
# The checkpoint names briaai/RMBG-2.0 (non-commercial) for background removal; BiRefNet's own weights are MIT.
_BiRefNet = rembg.BiRefNet
rembg.BiRefNet = lambda model_name: _BiRefNet("ZhengPeng7/BiRefNet")

parser = argparse.ArgumentParser()
parser.add_argument("out", type=Path)
parser.add_argument("images", type=Path, nargs="+")
parser.add_argument("--type", default="1024_cascade", choices=["512", "1024", "1024_cascade", "1536_cascade"])
parser.add_argument("--seeds", type=int, nargs="+", default=[42], help="one take per seed, to pick the best shape")
parser.add_argument("--faces", type=int, default=1_000_000, help="simplify the raw mesh to at most this many faces")
parser.add_argument("--lows", type=int, nargs="+", default=[5000, 10000], help="also write meshes simplified to these")
parser.add_argument("--low-resolution", type=int, default=192,
                    help="voxel grid across the object that low meshes are rebuilt on before simplifying")
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)

started = time.perf_counter()
pipeline = Trellis2ImageTo3DPipeline.from_pretrained(MODEL)
pipeline.cuda()
load_seconds = time.perf_counter() - started

def remesh(vertices, faces, resolution, center, size):
    """Rebuilds the surface on a voxel grid of `resolution` cells across `size`: closed, no duplicate or inward faces."""
    surface = cumesh.CuMesh()
    surface.init(*cumesh.remeshing.remesh_narrow_band_dc(
        vertices, faces, center=center, scale=size * (resolution + 3) / resolution,
        resolution=resolution, band=1, project_back=0, bvh=cumesh.cuBVH(vertices, faces)))
    return surface


def on_surface(points, vertices, faces):
    # The rebuilt surface sits up to a voxel off the raw one; colors sampled there come out dark in creases.
    _, face_id, uvw = cumesh.cuBVH(vertices, faces).unsigned_distance(points, return_uvw=True)
    return (vertices[faces[face_id.long()]] * uvw.unsqueeze(-1)).sum(1)


def simplify(surface, faces):
    surface.simplify(faces)
    surface.remove_duplicate_faces()
    surface.repair_non_manifold_edges()
    surface.remove_small_connected_components(1e-5)
    surface.fill_holes(max_hole_perimeter=3e-2)
    surface.unify_face_orientations()
    return surface.read()


def make_take(path, seed, stem):
    """Everything one take allocates on the GPU lives in here, so it is freed before the next take starts."""
    torch.cuda.reset_peak_memory_stats()
    started = time.perf_counter()
    pipeline.cuda()
    mesh = pipeline.run(Image.open(path), seed=seed, pipeline_type=args.type)[0]
    generate_seconds = time.perf_counter() - started
    # Rebuilding the 14M-face raw surface needs most of a 24 GB card (more than --faces 1M and it pages for minutes),
    # and cumesh allocates outside torch's pool: park the model in RAM and hand back what generation reserved.
    pipeline.cpu()
    torch.cuda.empty_cache()
    raw_faces = int(mesh.faces.shape[0])
    raw = cumesh.CuMesh()
    raw.init(mesh.vertices.cuda(), mesh.faces.cuda())
    raw.fill_holes(max_hole_perimeter=3e-2)
    raw_vertices, raw_faces_t = raw.read()
    del raw  # its connectivity buffers for 14M faces would sit beside the simplify below
    resolution = round(1 / mesh.voxel_size)  # TRELLIS meshes live in the unit cube around the origin
    surface = remesh(raw_vertices, raw_faces_t, resolution, torch.zeros(3, device="cuda"), 1.0)
    rebuilt_faces = surface.num_faces
    if rebuilt_faces > MAX_REBUILT_FACES:
        # Seeds come out at 27M to 46M faces; simplifying more than about 20M runs out of memory on a 24 GB card.
        resolution = int(resolution * (MAX_REBUILT_FACES / rebuilt_faces) ** 0.5) // 32 * 32  # cumesh halves it to <= 32
        del surface
        surface = remesh(raw_vertices, raw_faces_t, resolution, torch.zeros(3, device="cuda"), 1.0)
    vertices, faces = simplify(surface, args.faces)
    attrs = mesh.query_attrs(on_surface(vertices, raw_vertices, raw_faces_t)).clamp(0, 1)
    color = attrs[:, pipeline.pbr_attr_layout["base_color"]]
    rgba = (torch.cat([color, torch.ones_like(color[:, :1])], 1) * 255).round().byte().cpu().numpy()
    out = args.out / f"{stem}.ply"
    trimesh.Trimesh(vertices.cpu().numpy(), faces.cpu().numpy(), vertex_colors=rgba, process=False).export(out)
    # Blender's PLY importer keeps RGB but not custom vertex properties. Keep linear material values alongside it.
    material = torch.cat([attrs[:, pipeline.pbr_attr_layout[k]] for k in ("roughness", "metallic")], dim=1)
    np.save(out.with_suffix(".material.npy"), (material * 255).round().byte().cpu().numpy())
    stats = {
        "model": MODEL, "image": str(path), "seed": seed, "pipeline_type": args.type,
        "load_seconds": round(load_seconds, 2), "generate_seconds": round(generate_seconds, 2),
        "export_seconds": round(time.perf_counter() - started - generate_seconds, 2),
        "raw_faces": raw_faces, "rebuilt_faces": rebuilt_faces, "resolution": resolution,
        "faces": int(faces.shape[0]), "low_resolution": args.low_resolution,
        "metallic_mean": round(float(attrs[:, pipeline.pbr_attr_layout["metallic"]].mean()), 3),
        "roughness_mean": round(float(attrs[:, pipeline.pbr_attr_layout["roughness"]].mean()), 3),
        "peak_gib": round(torch.cuda.max_memory_allocated() / 2**30, 2),
    }
    out.with_suffix(".json").write_text(json.dumps(stats, indent=2))
    print(json.dumps(stats))
    # Simplifying the detailed surface tears thin walls (plank fronts, robe hems) into holes. A coarse rebuild first
    # merges them into solid shapes; cleanup.py bakes the lost detail back as a normal map.
    low, high = vertices.min(0).values, vertices.max(0).values
    coarse = remesh(vertices, faces, args.low_resolution, (low + high) / 2, float((high - low).max()))
    for tris in sorted(args.lows, reverse=True):
        vertices, faces = simplify(coarse, tris)
        trimesh.Trimesh(vertices.cpu().numpy(), faces.cpu().numpy(), process=False).export(
            out.with_name(f"{stem}_{tris}.ply"))


for path, seed in [(p, s) for p in args.images for s in args.seeds]:
    make_take(path, seed, path.stem if len(args.seeds) == 1 else f"{path.stem}-s{seed}")
    torch.cuda.empty_cache()
