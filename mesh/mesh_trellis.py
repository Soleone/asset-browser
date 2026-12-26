"""Stage 2: cutout -> high-poly mesh with TRELLIS.2-4B (MIT), or with Pixal3D (MIT) when started
with "pixal3d", in that model's env. Loads once, then takes one JSON request per line on stdin and answers each with
one JSON line; make.py keeps it running between jobs.

{"image": <cutout>, "back": <cutout from behind> or null, "out": <stem>, "seed", "type", "lows", "low_resolution",
"kind"} builds one take.
{"skin_of": <high.ply>, "image": <cutout>, "out": <stem>, "seed"} paints an earlier take's surface to match a new
picture and writes the same files, except the low meshes. TRELLIS only.
{"head_of": <stem>, "image": <cutout>, "kept": <folder>, "face": [left, top, size], "out": <stem>, "seed",
"lows", "low_resolution", "kind"} builds the head of an earlier take several times from the close-up kept/picture.png and puts the one
most like it on, unless it doesn't fit. face is where the face is in the close-up, in shares of its width. Every head stays in
kept: <n>.png shows it, and shape-<n>.npz is what the model made of it. kept/tints.png, if there is one, is the close-up in
the colors to match. With "head": <n> instead of face and seed, that one is
put on. "head" in the .json says which one it has. TRELLIS only.

Writes <stem>.ply (vertex base color), <stem>.material.npy
(roughness and metallic in PLY vertex order), <stem>.grid.npz (the model's own color grid, which has more detail than
the vertices), <stem>_<tris>.ply per "lows"
budget (rebuilt on a coarse voxel grid, then simplified on the GPU, since Blender's decimate stalls on these meshes;
cleanup.py picks them up), <stem>.glb to look at before any baking, and a .json with model, seed, seconds and sizes.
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
import itertools, json, time
from hashlib import sha256
from pathlib import Path

import character_head
import cumesh
import full_color
import tones
from creature import likeness, portrait
from simplify import drop_hidden, for_budgets, remesh, save_preview, simplify
import numpy as np
import torch
import trimesh
from PIL import Image
from offload import waits_in_place

PIXAL = sys.argv[1:] == ["pixal3d"]
MODEL = "TencentARC/Pixal3D" if PIXAL else "microsoft/TRELLIS.2-4B"
# Reducing to 1M takes as long as reducing to 100k, and keeps detail for the bakes and later exports.
MASTER_FACES = 1_000_000
MAX_REBUILT_FACES = 20_000_000
# How closely the colors follow the picture. TRELLIS's own setting is weak and only for part of the way, which left orcs
# orange and crystals white. Without the rescale dark things lose their accents.
FOLLOW_PICTURE = {"guidance_strength": 3.0, "guidance_rescale": 0.7, "guidance_interval": [0.0, 1.0]}
# On a close-up of a face, TRELLIS's own setting is cleaner.
TRELLIS_FOLLOW = {"guidance_strength": 1.0, "guidance_rescale": 0.0, "guidance_interval": [0.6, 0.9]}
# Heads built from one close-up: half of the shapes have eyes that no paint gets right, and some paints smear good ones.
HEAD_SHAPES, HEAD_PAINTS = 4, 2
# Painting time grows with the square of this. A slatted crate at full detail has 34k cells: two minutes and 18 GB.
MAX_SKIN_CELLS = 20_000
if PIXAL:
    from pixal import load, reconstruct, unload, TURN
else:
    from trellis2.pipelines import Trellis2ImageTo3DPipeline, rembg
    from trellis2.pipelines.samplers.classifier_free_guidance_mixin import ClassifierFreeGuidanceSamplerMixin
    from trellis2.representations.mesh.base import Mesh
    TURN = None
    # The checkpoint names briaai/RMBG-2.0 (non-commercial) for background removal; BiRefNet's own weights are MIT.
    _BiRefNet = rembg.BiRefNet
    rembg.BiRefNet = lambda model_name: _BiRefNet("ZhengPeng7/BiRefNet")

    def load():
        # TRELLIS fills 7 billion weights with random numbers before overwriting them all with the checkpoint's.
        fills = {name: fill for name, fill in vars(torch.nn.init).items() if name.endswith("_") and callable(fill)}
        for name in fills:
            setattr(torch.nn.init, name, lambda tensor, *args, **kwargs: tensor)
        try:
            pipeline = Trellis2ImageTo3DPipeline.from_pretrained(MODEL)
        finally:
            for name, fill in fills.items():
                setattr(torch.nn.init, name, fill)
        for holder in (pipeline.image_cond_model, pipeline.rembg_model):
            waits_in_place(holder.model)
        return pipeline

    # make_take fills the holes once the model has left the GPU. A big surface doesn't fit beside it.
    Mesh.fill_holes = lambda self: None
    decode_colors = Trellis2ImageTo3DPipeline.decode_tex_slat

    def decode_colors_alone(self, *args):
        # The shape's decoder left the GPU full of memory it no longer uses, and the driver fails before torch frees it.
        torch.cuda.empty_cache()
        return decode_colors(self, *args)

    Trellis2ImageTo3DPipeline.decode_tex_slat = decode_colors_alone

    # TRELLIS takes one picture. Shown the front and the back in turns, one per step, it puts each on its own side.
    follow_one = ClassifierFreeGuidanceSamplerMixin._inference_model
    turns = itertools.count()

    def follow_in_turns(self, model, x_t, t, cond, neg_cond, *args, **kwargs):
        turn = next(turns) % len(cond)
        return follow_one(self, model, x_t, t, cond[turn:turn + 1], neg_cond[turn:turn + 1], *args, **kwargs)

    ClassifierFreeGuidanceSamplerMixin._inference_model = follow_in_turns

    def reconstruct(pipeline, image, back, seed, type):
        pipeline.cuda()
        views = [pipeline.preprocess_image(Image.open(view)) for view in (image, back) if view]
        pipeline.get_cond = lambda _, resolution: Trellis2ImageTo3DPipeline.get_cond(pipeline, views, resolution)
        try:
            return pipeline.run(views[0], seed=seed, pipeline_type=type, preprocess_image=False,
                                tex_slat_sampler_params=FOLLOW_PICTURE)[0]
        finally:
            del pipeline.get_cond

    def unload(pipeline):
        pipeline.cpu()


def answer(value):
    print(json.dumps({**value, "gb": round(torch.cuda.memory_reserved() / 2**30, 1)}), file=answers, flush=True)


def save_grid(path, coords, attrs, turned, moved):
    layout = pipeline.pbr_attr_layout
    full_color.save(path, coords, torch.cat([attrs[:, layout[key]] for key in ("base_color", "roughness", "metallic", "alpha")], 1),
                    np.block([[turned, np.full((3, 1), moved)], [np.zeros((1, 3)), 1]]))


def on_surface(points, vertices, faces):
    # The rebuilt surface sits up to a voxel off the raw one; colors sampled there come out dark in creases.
    _, face_id, uvw = cumesh.cuBVH(vertices, faces).unsigned_distance(points, return_uvw=True)
    return (vertices[faces[face_id.long()]] * uvw.unsqueeze(-1)).sum(1)


def checksums(ply):
    return {"ply_sha256": sha256(ply.read_bytes()).hexdigest(),
            "material_sha256": sha256(ply.with_suffix(".material.npy").read_bytes()).hexdigest(),
            "grid_sha256": sha256(ply.with_suffix(".grid.npz").read_bytes()).hexdigest()}


def make_lows(out, vertices, faces, lows, low_resolution, kind):
    # Simplifying the detailed surface tears thin walls (plank fronts, robe hems) into holes. A coarse rebuild first
    # merges them into solid shapes; cleanup.py bakes the lost detail back as a normal map.
    low, high = vertices.min(0).values, vertices.max(0).values
    coarse = remesh(vertices, faces, low_resolution, (low + high) / 2, float((high - low).max()))
    grid = np.load(out.with_name(f"{out.name}.grid.npz"))
    if kind != "character":
        # The model paints thin spots into an animal's hide, and what shows through them would be left as scraps.
        drop_hidden(coarse, grid if kind == "prop" else None)
    # Edges with one face are holes or ragged rims: the shape faults a better seed avoids.
    open_edges = {}
    for tris, vertices, faces in for_budgets(coarse, lows, grid):
        # Where more than two faces met, simplify gave each side its own copy of the points: a seam, with nothing open.
        joined = torch.unique(vertices, dim=0, return_inverse=True)[1][faces.long()]
        edges = torch.sort(torch.cat([joined[:, [0, 1]], joined[:, [1, 2]], joined[:, [2, 0]]]), 1).values
        open_edges[tris] = int((torch.unique(edges, dim=0, return_counts=True)[1] == 1).sum())
        trimesh.Trimesh(vertices.cpu().numpy(), faces.cpu().numpy(), process=False).export(
            out.with_name(f"{out.name}_{tris}.ply"))
    return {"open_edges": open_edges, "grids": {tris: low_resolution for tris in lows}}


def make_take(image, back, out, seed, type, lows, low_resolution, kind, build=None):
    """Everything one take allocates on the GPU lives in here, so it is freed before the next take starts.
    build makes the raw surface where the picture alone doesn't."""
    torch.cuda.reset_peak_memory_stats()
    started = time.perf_counter()
    mesh = build() if build else reconstruct(pipeline, image, back, seed, type)
    generate_seconds = time.perf_counter() - started
    # Rebuilding the 14M-face raw surface needs most of a 24 GB card (keeping more than 1M faces pages for minutes),
    # and cumesh allocates outside torch's pool: park the model in RAM and hand back what generation reserved.
    unload(pipeline)
    torch.cuda.empty_cache()
    raw_faces = int(mesh.faces.shape[0])
    raw = cumesh.CuMesh()
    raw.init(mesh.vertices.cuda(), mesh.faces.cuda())
    raw.fill_holes(max_hole_perimeter=3e-2)
    raw_vertices, raw_faces_t = raw.read()
    del raw  # its connectivity buffers for 14M faces would sit beside the simplify below
    resolution = round(1 / mesh.voxel_size)  # TRELLIS meshes live in the unit cube around the origin
    # Rebuilt at full detail, large surfaces come out with 1.6 to 2 times the faces, up to 46M. That fills a 24 GB card,
    # as does simplifying much more than 20M.
    expected_faces = 1.7 * len(raw_faces_t)
    if expected_faces > MAX_REBUILT_FACES:
        # CuMesh halves the grid until it is <= 32 and needs an even number at every step.
        multiple = 32 if type == "1024_cascade" else 64
        resolution = int(resolution * (MAX_REBUILT_FACES / expected_faces) ** 0.5) // multiple * multiple
    surface = remesh(raw_vertices, raw_faces_t, resolution, torch.zeros(3, device="cuda"), 1.0)
    rebuilt_faces = surface.num_faces
    vertices, faces = simplify(surface, MASTER_FACES)
    attrs = mesh.query_attrs(on_surface(vertices, raw_vertices, raw_faces_t)).clamp(0, 1)
    color = attrs[:, pipeline.pbr_attr_layout["base_color"]]
    rgba = (torch.cat([color, torch.ones_like(color[:, :1])], 1) * 255).round().byte().cpu().numpy()
    turn = np.eye(3) if TURN is None else np.array(TURN)
    if TURN is not None:
        vertices = vertices @ torch.tensor(TURN, device="cuda").T
    out.parent.mkdir(parents=True, exist_ok=True)
    ply = out.with_name(f"{out.name}.ply")
    trimesh.Trimesh(vertices.cpu().numpy(), faces.cpu().numpy(), vertex_colors=rgba, process=False).export(ply)
    # Blender's PLY importer keeps RGB but not custom vertex properties. Keep linear material values alongside it.
    material = torch.cat([attrs[:, pipeline.pbr_attr_layout[k]] for k in ("roughness", "metallic")], dim=1)
    # Its cells fill the unit cube the vertices lie in before the turn.
    save_grid(ply.with_suffix(".grid.npz"), mesh.coords, mesh.attrs, turn.T / mesh.voxel_size, .5 / mesh.voxel_size)
    np.save(ply.with_suffix(".material.npy"), (material * 255).round().byte().cpu().numpy())
    stats = {
        "model": MODEL, "image": str(image), "back": bool(back), "seed": seed, "pipeline_type": type,
        "load_seconds": round(load_seconds, 2), "generate_seconds": round(generate_seconds, 2),
        "export_seconds": round(time.perf_counter() - started - generate_seconds, 2),
        "raw_faces": raw_faces, "rebuilt_faces": rebuilt_faces, "resolution": resolution,
        "faces": int(faces.shape[0]), "vertices": int(vertices.shape[0]), "low_resolution": low_resolution,
        **checksums(ply),
        "metallic_mean": round(float(attrs[:, pipeline.pbr_attr_layout["metallic"]].mean()), 3),
        "roughness_mean": round(float(attrs[:, pipeline.pbr_attr_layout["roughness"]].mean()), 3),
        "peak_gib": round(torch.cuda.max_memory_allocated() / 2**30, 2),
    }
    save_preview(ply.with_suffix(".glb"), vertices, faces, color)
    stats |= make_lows(out, vertices, faces, lows, low_resolution, kind)
    ply.with_suffix(".json").write_text(json.dumps(stats, indent=2))


def tints_of(kept):
    """The close-up in the colors its head gets."""
    tints = kept / "tints.png"
    return tints if tints.exists() else kept / "picture.png"


def show_head(points, colors, view, kept, number):
    """Draws a head with the tints it gets once it is put on."""
    match = tones.tinting(points.cpu().numpy(), colors.cpu().numpy(), np.asarray(Image.open(tints_of(kept)).convert("RGBA")) / 255)
    shown, covered = (part.cpu().numpy() for part in likeness.seen(points, colors, view, 512))
    rgba = np.dstack([match(shown.reshape(-1, 3)).reshape(shown.shape), covered]) * 255
    Image.fromarray(rgba.clip(0, 255).round().astype(np.uint8)).save(kept / f"{number}.png")


@torch.no_grad()
def closest_head(kept, face, seed, kind):
    """Builds a head several times. Returns the one that looks most like its picture, and its number."""
    pipeline.cuda()
    picture = pipeline.preprocess_image(Image.open(kept / "picture.png"))
    coarse, fine = (pipeline.get_cond([picture], resolution) for resolution in (512, 1024))
    wanted = torch.tensor(np.asarray(picture), dtype=torch.float32, device="cuda") / 255
    models, closest, least, number = pipeline.models, None, np.inf, None
    for i in range(HEAD_SHAPES):
        torch.manual_seed(seed + i)
        shape, resolution = pipeline.sample_shape_slat_cascade(
            coarse, fine, models["shape_slat_flow_model_512"], models["shape_slat_flow_model_1024"], 512, 1024,
            pipeline.sample_sparse_structure(coarse, 32))
        view, latents = None, {"coords": shape.coords, "shape": shape.feats}
        for paint in range(HEAD_PAINTS):
            texture = pipeline.sample_tex_slat(fine, models["tex_slat_flow_model_1024"], shape, TRELLIS_FOLLOW)
            mesh = pipeline.decode_latent(shape, texture, resolution)[0]
            points = (mesh.coords + .5) * mesh.voxel_size - .5
            colors = mesh.attrs[:, pipeline.pbr_attr_layout["base_color"]].clamp(0, 1)
            view = view or likeness.find_view(points, colors, wanted)
            off = (likeness.missing if kind == "character" else likeness.difference)(points, colors, view, wanted, face)
            made = i * HEAD_PAINTS + paint
            print(f"head {made}: off by {off:.3f}", file=sys.stderr)
            show_head(points, colors, view, kept, made)
            latents[f"paint_{paint}"] = texture.feats
            if off < least:
                closest, least, number = mesh, off, made
            del mesh, points, colors, texture
            torch.cuda.empty_cache()
        # Half precision is far finer than what can be seen.
        np.savez(kept / f"shape-{i}.npz", resolution=resolution, **{
            name: values.cpu().numpy().astype(np.int32 if name == "coords" else np.float16) for name, values in latents.items()})
    return closest, number


@torch.no_grad()
def kept_head(kept, number):
    from trellis2.modules.sparse import SparseTensor
    pipeline.cuda()
    i, paint = divmod(number, HEAD_PAINTS)
    with np.load(kept / f"shape-{i}.npz") as latents:
        coords = torch.tensor(latents["coords"], device="cuda")
        shape, texture = (SparseTensor(feats=torch.tensor(latents[name], dtype=torch.float32, device="cuda"), coords=coords)
                          for name in ("shape", f"paint_{paint}"))
        return pipeline.decode_latent(shape, texture, int(latents["resolution"]))[0]


def make_head(head_of, image, kept, out, lows, low_resolution, kind, seed=None, face=None, head=None):
    """Builds the head of the take head_of from a close-up of its picture, or takes one built before, and puts it on."""
    head_image, chosen = kept / "picture.png", head is not None

    def build():
        nonlocal head
        if head is not None:
            return kept_head(kept, head)
        mesh, head = closest_head(kept, face, seed, kind)
        return mesh

    make_take(head_image, None, out, seed, "1024_cascade", [], low_resolution, kind, build)
    started = time.perf_counter()

    def load(stem):
        mesh = trimesh.load(stem.with_name(f"{stem.name}.ply"), process=False)
        material = np.load(stem.with_name(f"{stem.name}.material.npy"))
        return np.asarray(mesh.vertices), np.asarray(mesh.faces), np.asarray(mesh.visual.vertex_colors)[:, :3] / 255, material

    if kind == "character":  # a head somebody chose goes on even if its seam shows
        joined = character_head.join(load(head_of), load(out), image, tints_of(kept), whatever_it_costs=chosen)
    else:
        joined = portrait.join(load(head_of), load(out), image, head_image)
    if not joined:
        return
    (vertices, faces, color, material), recolor, recolor_head, moved, seam = joined
    ply = head_of.with_name(f"{head_of.name}.ply")
    rgba = np.c_[color, np.ones(len(color))].clip(0, 1) * 255
    trimesh.Trimesh(vertices, faces, vertex_colors=rgba.round().astype(np.uint8), process=False).export(ply)
    np.save(ply.with_suffix(".material.npy"), material)
    full_color.join(ply.with_suffix(".grid.npz"), out.with_name(f"{out.name}.grid.npz"), recolor, recolor_head, moved, seam)
    notes = ply.with_suffix(".json")
    stats = json.loads(notes.read_text())
    vertices, faces, color = (torch.tensor(np.ascontiguousarray(part), dtype=kind, device="cuda") for part, kind in
                              ((vertices, torch.float32), (faces, torch.int32), (color, torch.float32)))
    save_preview(ply.with_suffix(".glb"), vertices, faces, color)
    stats |= make_lows(head_of, vertices, faces, lows, low_resolution, kind)
    stats |= {"faces": len(faces), "vertices": len(vertices), "head": head,
              "head_seconds": round(time.perf_counter() - started, 2), **checksums(ply)}
    notes.write_text(json.dumps(stats, indent=2))


def make_skin(skin_of, image, out, seed):
    """New colors and materials for the vertices of an earlier take, from TRELLIS's own texture stage. Its shape encoder
    stands in for the shape stage, which only knows the meshes it made itself."""
    import o_voxel
    from flex_gemm.ops.grid_sample import grid_sample_3d
    from trellis2 import models
    from trellis2.modules.sparse import SparseTensor
    torch.cuda.reset_peak_memory_stats()
    started = time.perf_counter()
    encoder = models.from_pretrained(f"{MODEL}/ckpts/shape_enc_next_dc_f16c32_fp16").eval().cuda()
    mesh = trimesh.load(skin_of, process=False)
    vertices = torch.tensor(np.asarray(mesh.vertices), dtype=torch.float32)
    faces = torch.tensor(np.asarray(mesh.faces))
    # A long object reaches the very edge of the grid, where nothing is painted: both ends of a key came out black.
    inside = vertices * 0.99
    grid_size = 1024
    while len(torch.unique(((inside + 0.5) * grid_size / 16).int().cuda(), dim=0)) > MAX_SKIN_CELLS:
        grid_size -= 64
    with torch.no_grad():
        cells, points, crossings = o_voxel.convert.mesh_to_flexible_dual_grid(
            inside, faces, grid_size=grid_size, aabb=[[-0.5] * 3, [0.5] * 3], face_weight=1.0, boundary_weight=0.2,
            regularization_weight=1e-2, timing=False)
        coords = torch.cat([torch.zeros_like(cells[:, :1]), cells], 1)
        grid = SparseTensor(feats=points * grid_size - cells, coords=coords).to("cuda")
        shape = encoder(grid, grid.replace(crossings.cuda()))
        del encoder, grid
        torch.cuda.empty_cache()  # what the encoder reserved would push sampling out of a 24 GB card
        pipeline.cuda()
        torch.manual_seed(seed)
        cond = pipeline.get_cond([pipeline.preprocess_image(Image.open(image))], 1024)
        texture = pipeline.decode_tex_slat(pipeline.sample_tex_slat(
            cond, pipeline.models["tex_slat_flow_model_1024"], shape, FOLLOW_PICTURE), None)
        attrs = grid_sample_3d(texture.feats.float(), texture.coords,
                               shape=torch.Size([*texture.shape, *texture.spatial_shape]),
                               grid=((inside.cuda() + 0.5) * grid_size).reshape(1, -1, 3), mode="trilinear")[0].clamp(0, 1)
    out.parent.mkdir(parents=True, exist_ok=True)
    grid = out.with_name(f"{out.name}.grid.npz")
    save_grid(grid, texture.coords[:, 1:], texture.feats, np.eye(3) * 0.99 * grid_size, grid_size / 2)
    del texture, shape
    unload(pipeline)
    torch.cuda.empty_cache()
    ply, material = out.with_name(f"{out.name}.ply"), out.with_name(f"{out.name}.material.npy")
    color = attrs[:, pipeline.pbr_attr_layout["base_color"]]
    mesh.visual.vertex_colors[:, :3] = (color * 255).round().byte().cpu().numpy()
    mesh.export(ply)
    values = torch.cat([attrs[:, pipeline.pbr_attr_layout[k]] for k in ("roughness", "metallic")], dim=1)
    np.save(material, (values * 255).round().byte().cpu().numpy())
    save_preview(out.with_name(f"{out.name}.glb"), vertices.cuda(), faces.cuda().int(), color)
    out.with_name(f"{out.name}.json").write_text(json.dumps({
        "model": MODEL, "image": str(image), "seed": seed, "pipeline_type": "skin", "resolution": grid_size,
        "generate_seconds": round(time.perf_counter() - started, 2),
        "faces": int(faces.shape[0]), "vertices": int(vertices.shape[0]),
        "ply_sha256": sha256(ply.read_bytes()).hexdigest(), "material_sha256": sha256(material.read_bytes()).hexdigest(),
        "grid_sha256": sha256(grid.read_bytes()).hexdigest(),
        "peak_gib": round(torch.cuda.max_memory_allocated() / 2**30, 2)}, indent=2))


started = time.perf_counter()
pipeline = load()
for part in pipeline.models.values():
    waits_in_place(part)
load_seconds = time.perf_counter() - started
answer({"ready": MODEL})
for line in sys.stdin:
    request = json.loads(line)
    request["out"] = Path(request["out"])
    if "head_of" in request:
        make_head(**{**request, "head_of": Path(request["head_of"]), "kept": Path(request["kept"])})
    else:
        (make_skin if "skin_of" in request else make_take)(**request)
    torch.cuda.empty_cache()
    answer({"done": str(request["out"])})
