"""Text to game-ready FBX in WSL: reference images, then mesh, cleanup and (characters) a rig on the UE mannequin.

usage: python3 make.py images <kind> <out> <description> [--takes 4] [--seed 0]
       python3 make.py build <kind> <out> <image>... [--height m] [--seeds 42 1 2]
kind is prop or character. Needs MESH_MODELS (the folder setup.sh fills) and HF_HOME. Each stage runs in its own
Python env, so this file needs only the standard library. Progress goes to stdout as "step: ..." lines and each result
as one JSON line. build writes <out>/{cutout,mesh,clean/<take>,rig} and <out>/<image>.json, which lists every take's
open edges and the pick. Characters also report pose and reference checks for each take.
"""
import argparse, json, os, re, subprocess, sys
from pathlib import Path

from selection import pick_character
from master import retain, restore

HERE = Path(__file__).parent
if "HF_HOME" not in os.environ or "MESH_MODELS" not in os.environ:
    sys.exit("Set MESH_MODELS and HF_HOME (see mesh/README.md); without HF_HOME every model downloads again")
MODELS = Path(os.environ["MESH_MODELS"])
IMAGE_PY = MODELS / "image/.venv/bin/python"
TRELLIS = MODELS / "trellis2"
BLENDER = MODELS / "blender"
# setup.sh renders the mannequin's A-pose: characters are drawn over it and rigged on its skeleton.
POSE = MODELS / "mannequin/pose.png"
MANNEQUIN = MODELS / "mannequin/SKM_Manny_Simple.fbx"

# Props keep thin walls solid on a coarse grid and need few triangles; characters need a fine grid, 30k triangles and
# 4K textures for faces to survive up close. Character height is rescaled to the mannequin when rigging.
KINDS = {
    "prop": {"tris": 5000, "low_resolution": 192, "texture": 2048, "seeds": [42, 1, 2]},
    "character": {"tris": 30000, "low_resolution": 512, "texture": 4096, "seeds": [42, 1, 2], "height": 1.8},
}


def step(text):
    print(f"step: {text}", flush=True)


def run(*cmd, env=None):
    # Stage output goes to stderr so stdout stays steps and results.
    subprocess.run([str(c) for c in cmd], check=True, stdout=sys.stderr, env={**os.environ, **(env or {})})


def blender(script, *args):
    run(BLENDER, "-b", "--python-exit-code", 1, "--python", HERE / script, "--", *args)


def images(kind, out, description, takes, seed):
    name = re.sub(r"[^a-z0-9]+", "-", description.lower())[:40].strip("-") or "asset"
    prompts = out / f".{name}.json"
    out.mkdir(parents=True, exist_ok=True)
    prompts.write_text(json.dumps({name: description}))
    step(f"Drawing {takes} reference images")
    pose = ["--pose", POSE] if kind == "character" else []
    try:
        run(IMAGE_PY, HERE / "image.py", out, prompts, "--seeds", *range(seed, seed + takes), *pose)
    finally:
        prompts.unlink()
    print(json.dumps({"images": [str(out / f"{name}-{s}.png") for s in range(seed, seed + takes)]}), flush=True)


def build(kind, out, picks, height, seeds, keep):
    settings = KINDS[kind]
    height = height or settings.get("height")
    if not height:
        sys.exit("props need --height in meters")
    seeds = seeds or settings["seeds"]
    trellis = TRELLIS / "env/bin/python"
    # One process per stage for all images: loading TRELLIS from a Windows drive takes minutes.
    step("Cutting out the reference")
    run(trellis, HERE / "cutout.py", out / "cutout", *picks)
    cutouts = [out / "cutout" / f"{image.stem}.png" for image in picks]
    step(f"Building {len(seeds) * len(cutouts)} meshes (loading the model takes a few minutes)")
    run(trellis, HERE / "mesh_trellis.py", out / "mesh", *cutouts, "--seeds", *seeds, "--lows", settings["tris"],
        "--low-resolution", settings["low_resolution"], env={"PYTHONPATH": str(TRELLIS / "TRELLIS.2")})
    finish(kind, out, picks, cutouts, height, seeds, settings, 'grid', keep)


def replay(kind, out, archive, target, route):
    settings = KINDS[kind]
    if not settings['tris'] <= target <= (120000 if kind == 'character' else 75000):
        raise ValueError('Target outside supported triangle range')
    step('Checking retained inputs')
    recipe = restore(archive, out, kind, settings)
    grid = settings['low_resolution'] if route == 'grid' else 0
    if target != settings['tris'] or not grid:
        step('Simplifying the winning surface')
        run(TRELLIS / 'env/bin/python', HERE / 'simplify.py', out / 'mesh/winner.ply', target, grid)
    finish(kind, out, [out / 'reference.png'], [out / 'winner.png'], recipe['height'],
           [recipe['reconstruction']['seed']], dict(settings, tris=target, low_resolution=grid), route, False, True)


def finish(kind, out, picks, cutouts, height, seeds, settings, route, keep, replaying=False):
    for source, cutout in zip(picks, cutouts):
        reference = ["--reference", cutout] if kind == "character" else []
        takes = {}
        candidates = {}
        for i, seed in enumerate(seeds):
            take = f"{cutout.stem}-s{seed}" if len(seeds) > 1 else cutout.stem
            step(f"Cleaning up take {i + 1} of {len(seeds)}")
            blender("cleanup.py", out / "mesh" / f"{take}.ply", out / "clean" / take, "--height", height,
                    "--tris", settings["tris"], "--texture", settings["texture"],
                    "--low-resolution", settings["low_resolution"], *reference)
            stats = json.loads((out / "clean" / take / f"{take}.json").read_text())
            takes[take] = stats[f"lod{settings['tris']}_open_edges"]
            if kind == "character":
                step(f"Rigging and checking take {i + 1} of {len(seeds)}")
                fbx = out / "clean" / take / f"{take}_{settings['tris']}.fbx"
                try:
                    blender("rig.py", MANNEQUIN, fbx, out / "rig")
                except subprocess.CalledProcessError:
                    # A malformed candidate (e.g. a missing arm) must not discard the other rigs.
                    print(f"Skipping {take}: rigging failed", file=sys.stderr)
                    candidates[take] = {"rig_failed": True}
                    continue
                rig = json.loads((out / "rig" / f"{take}.json").read_text())
                candidates[take] = {
                    "open_edges": takes[take], "reference_detail": stats["reference_detail"],
                    "forearm_cm": max(rig["limb_offset_cm"][f"lowerarm_{s}"] for s in ("l", "r")),
                    "max_stretch_mm": rig["max_stretch_mm"], "stretched_edges": rig["stretched_edges"],
                }
        pick = pick_character(candidates) if kind == "character" else min(takes, key=takes.get)
        low = out / "clean" / pick / f"{pick}_{settings['tris']}"
        result = {"kind": kind, "image": str(cutout), "open_edges": takes, "pick": pick, "glb": f"{low}.glb",
                  "preview": f"{low}-preview.png", "fbx": f"{low}.fbx", "stats": f"{low.parent / pick}.json"}
        stats = json.loads(Path(result["stats"]).read_text())
        reconstruction = json.loads((out / "mesh" / f"{pick}.json").read_text())
        lod = f"lod{settings['tris']}"
        warnings = []
        if route == 'grid' and not stats[f"{lod}_refit"]:
            warnings.append("Surface refit skipped; kept original simplified geometry.")
        if not (out / "mesh" / f"{pick}.material.npy").exists():
            warnings.append("Missing scalar maps; used matte fallback.")
        result["delivery"] = {"seed": reconstruction["seed"], "pipeline": reconstruction["pipeline_type"],
                              "model": reconstruction["model"], "cutoutModel": "ZhengPeng7/BiRefNet",
                              "bakeSeconds": stats[f"{lod}_s"], "requestedTriangles": settings["tris"],
                              "triangles": stats[f"{lod}_tris"], "sourceTriangles": stats["input_tris"],
                              "textureSize": settings["texture"], "grid": settings["low_resolution"],
                              "route": route, "recipe": 1, "refit": stats.get(f"{lod}_refit", False), "warnings": warnings}
        if kind == "character":
            if not candidates[pick]["reference_detail"]:
                warnings.append("Reference alignment failed; kept baked color.")
            if candidates[pick]["forearm_cm"] > 2:
                warnings.append("Forearm offset exceeds 2 cm.")
            if candidates[pick]["max_stretch_mm"] > 100:
                warnings.append("Pose test stretched an edge by more than 10 cm.")
            result["candidates"] = candidates
            result["reference_detail"] = candidates[pick]["reference_detail"]
            result["fbx"] = str(out / "rig" / f"{pick}_rigged.fbx")
            result["rig"] = str(out / "rig" / f"{pick}.json")
        if replaying:
            if not 0 < result['delivery']['triangles'] <= settings['tris'] * 1.05:
                raise ValueError('Invalid export triangle count')
            if kind == 'character' and (candidates[pick]['forearm_cm'] > 2 or candidates[pick]['max_stretch_mm'] > 100):
                raise ValueError('Unsafe character deformation; keeping previous delivery')
        if keep:
            archive = out / f'{cutout.stem}.master'
            retain(archive, out / 'mesh' / f'{pick}.ply', source, cutout, kind, settings, height, reconstruction)
            result['master'] = str(archive)
        (out / f"{cutout.stem}.json").write_text(json.dumps(result, indent=2))
        print(json.dumps(result), flush=True)


parser = argparse.ArgumentParser()
sub = parser.add_subparsers(dest="step", required=True)
p = sub.add_parser("images")
p.add_argument("kind", choices=KINDS)
p.add_argument("out", type=Path)
p.add_argument("description")
p.add_argument("--takes", type=int, default=4)
p.add_argument("--seed", type=int, default=0)
p = sub.add_parser("build")
p.add_argument("kind", choices=KINDS)
p.add_argument("out", type=Path)
p.add_argument("picks", type=Path, nargs="+")
p.add_argument("--height", type=float)
p.add_argument("--seeds", type=int, nargs="+")
p.add_argument('--retain', action='store_true')
p = sub.add_parser('preview')
p.add_argument('fbx', type=Path)
p = sub.add_parser('export')
p.add_argument('kind', choices=KINDS)
p.add_argument('out', type=Path)
p.add_argument('archive', type=Path)
p.add_argument('target', type=int)
p.add_argument('route', choices=['grid', 'direct'])
args = parser.parse_args()
if args.step == "images":
    images(args.kind, args.out, args.description, args.takes, args.seed)
elif args.step == 'preview':
    step('Preparing animation preview')
    blender('preview.py', args.fbx)
elif args.step == 'export':
    replay(args.kind, args.out, args.archive, args.target, args.route)
else:
    build(args.kind, args.out, args.picks, args.height, args.seeds, args.retain)
