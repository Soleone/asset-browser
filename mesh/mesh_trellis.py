"""Stage 2: reference image -> cutout -> high-poly mesh with TRELLIS.2-4B (MIT). Loads once, then takes one JSON
request per line on stdin and answers each with one JSON line; make.py keeps it running between jobs.

{"cutout": <image>, "out": <png>} cuts the object out with BiRefNet, so the model doesn't build the floor or shadows in.
{"image": <cutout>, "out": <stem>, "seed", "type", "lows", "low_resolution"} builds one take.

Writes <stem>.ply (vertex base color), <stem>.material.npy
(roughness and metallic in PLY vertex order), <stem>_<tris>.ply per "lows"
budget (rebuilt on a coarse voxel grid, then simplified on the GPU, since Blender's decimate stalls on these meshes;
cleanup.py picks them up) and a .json with model, seed, seconds and sizes.
The raw surface is rebuilt and tidied the way TRELLIS's own exporter does it (o_voxel.postprocess.to_glb, remesh=True):
raw, it is full of duplicate and inward faces, so a 20k budget kept as few as 2.7k real triangles.
Exports without o_voxel.to_glb: that bakes through nvdiffrast, whose license is non-commercial. Blender bakes instead.
A failure ends the process: CuMesh can abort after running out of memory, so nothing is worth keeping.
"""
import os, sys
os.environ["PYTORCH_CUDA_ALLOC_CONF"] = "expandable_segments:True"
# TRELLIS prints notices to stdout. Keep the real one for answers.
answers = os.fdopen(os.dup(1), "w")
os.dup2(2, 1)
import json, time
from hashlib import sha256
from pathlib import Path

import cumesh
from simplify import remesh, simplify
import numpy as np
import torch
import trimesh
from PIL import Image
from trellis2.pipelines import Trellis2ImageTo3DPipeline, rembg

MODEL = "microsoft/TRELLIS.2-4B"
# Reducing to 1M takes as long as reducing to 100k, and keeps detail for the bakes and later exports.
MASTER_FACES = 1_000_000
MAX_REBUILT_FACES = 20_000_000
# The checkpoint names briaai/RMBG-2.0 (non-commercial) for background removal; BiRefNet's own weights are MIT.
_BiRefNet = rembg.BiRefNet
rembg.BiRefNet = lambda model_name: _BiRefNet("ZhengPeng7/BiRefNet")


def answer(value):
    print(json.dumps(value), file=answers, flush=True)


def load():
    # TRELLIS fills 7 billion weights with random numbers before overwriting them all with the checkpoint's.
    fills = {name: fill for name, fill in vars(torch.nn.init).items() if name.endswith("_") and callable(fill)}
    for name in fills:
        setattr(torch.nn.init, name, lambda tensor, *args, **kwargs: tensor)
    try:
        return Trellis2ImageTo3DPipeline.from_pretrained(MODEL)
    finally:
        for name, fill in fills.items():
            setattr(torch.nn.init, name, fill)


def cut_out(image, out):
    out.parent.mkdir(parents=True, exist_ok=True)
    pipeline.rembg_model.to("cuda")
    pipeline.rembg_model(Image.open(image).convert("RGB")).save(out)
    pipeline.rembg_model.cpu()


def on_surface(points, vertices, faces):
    # The rebuilt surface sits up to a voxel off the raw one; colors sampled there come out dark in creases.
    _, face_id, uvw = cumesh.cuBVH(vertices, faces).unsigned_distance(points, return_uvw=True)
    return (vertices[faces[face_id.long()]] * uvw.unsqueeze(-1)).sum(1)


def make_take(image, out, seed, type, lows, low_resolution):
    """Everything one take allocates on the GPU lives in here, so it is freed before the next take starts."""
    torch.cuda.reset_peak_memory_stats()
    started = time.perf_counter()
    pipeline.cuda()
    mesh = pipeline.run(Image.open(image), seed=seed, pipeline_type=type)[0]
    generate_seconds = time.perf_counter() - started
    # Rebuilding the 14M-face raw surface needs most of a 24 GB card (keeping more than 1M faces pages for minutes),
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
        # CuMesh halves the grid until it is <= 32 and needs an even number at every step.
        multiple = 32 if type == "1024_cascade" else 64
        resolution = int(resolution * (MAX_REBUILT_FACES / rebuilt_faces) ** 0.5) // multiple * multiple
        del surface
        surface = remesh(raw_vertices, raw_faces_t, resolution, torch.zeros(3, device="cuda"), 1.0)
    vertices, faces = simplify(surface, MASTER_FACES)
    attrs = mesh.query_attrs(on_surface(vertices, raw_vertices, raw_faces_t)).clamp(0, 1)
    color = attrs[:, pipeline.pbr_attr_layout["base_color"]]
    rgba = (torch.cat([color, torch.ones_like(color[:, :1])], 1) * 255).round().byte().cpu().numpy()
    out.parent.mkdir(parents=True, exist_ok=True)
    ply = out.with_name(f"{out.name}.ply")
    trimesh.Trimesh(vertices.cpu().numpy(), faces.cpu().numpy(), vertex_colors=rgba, process=False).export(ply)
    # Blender's PLY importer keeps RGB but not custom vertex properties. Keep linear material values alongside it.
    material = torch.cat([attrs[:, pipeline.pbr_attr_layout[k]] for k in ("roughness", "metallic")], dim=1)
    np.save(ply.with_suffix(".material.npy"), (material * 255).round().byte().cpu().numpy())
    stats = {
        "model": MODEL, "image": str(image), "seed": seed, "pipeline_type": type,
        "load_seconds": round(load_seconds, 2), "generate_seconds": round(generate_seconds, 2),
        "export_seconds": round(time.perf_counter() - started - generate_seconds, 2),
        "raw_faces": raw_faces, "rebuilt_faces": rebuilt_faces, "resolution": resolution,
        "faces": int(faces.shape[0]), "vertices": int(vertices.shape[0]), "low_resolution": low_resolution,
        "ply_sha256": sha256(ply.read_bytes()).hexdigest(),
        "material_sha256": sha256(ply.with_suffix('.material.npy').read_bytes()).hexdigest(),
        "metallic_mean": round(float(attrs[:, pipeline.pbr_attr_layout["metallic"]].mean()), 3),
        "roughness_mean": round(float(attrs[:, pipeline.pbr_attr_layout["roughness"]].mean()), 3),
        "peak_gib": round(torch.cuda.max_memory_allocated() / 2**30, 2),
    }
    ply.with_suffix(".json").write_text(json.dumps(stats, indent=2))
    # Simplifying the detailed surface tears thin walls (plank fronts, robe hems) into holes. A coarse rebuild first
    # merges them into solid shapes; cleanup.py bakes the lost detail back as a normal map.
    low, high = vertices.min(0).values, vertices.max(0).values
    coarse = remesh(vertices, faces, low_resolution, (low + high) / 2, float((high - low).max()))
    for tris in sorted(lows, reverse=True):
        vertices, faces = simplify(coarse, tris)
        trimesh.Trimesh(vertices.cpu().numpy(), faces.cpu().numpy(), process=False).export(
            out.with_name(f"{out.name}_{tris}.ply"))


started = time.perf_counter()
pipeline = load()
load_seconds = time.perf_counter() - started
answer({"ready": MODEL})
for line in sys.stdin:
    request = json.loads(line)
    request["out"] = Path(request["out"])
    if "cutout" in request:
        cut_out(request["cutout"], request["out"])
    else:
        make_take(**request)
        torch.cuda.empty_cache()
    answer({"done": str(request["out"])})
