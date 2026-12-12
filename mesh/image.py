"""Stage 1: text -> reference images with FLUX.2 [klein] 4B (Apache 2.0).

usage: python image.py <out_dir> <prompts.json> [--seeds 0 1 2 3] [--pose pose.png]
prompts.json maps a name to a description. With --pose, each image redresses the figure in the pose image (a
character on the mannequin's pose and proportions) instead of making a prop. Writes <out_dir>/<name>-<seed>.png and a .json beside each
with prompt, seed, model and seconds.
"""
import argparse, hashlib, json, time
from pathlib import Path

import torch
from diffusers import Flux2KleinPipeline
from PIL import Image

MODEL = "black-forest-labs/FLUX.2-klein-4B"
# Mesh models want one whole object, on a plain background, lit flat, seen from 3/4.
PROP = (
    "{subject}. A single object, the whole object in frame and centered, isolated on a plain light grey background, "
    "three-quarter view from slightly above, soft even neutral studio lighting, no cast shadows, no text. "
    "Dark fantasy dungeon game prop, weathered, realistic PBR materials."
)
CHARACTER = (
    "Turn the grey mannequin into {subject}. Keep exactly the same pose with arms down and out, the same body "
    "proportions, size and position in the frame, the same front view and the plain grey background. Full body, "
    "hands open, soft even neutral lighting, no cast shadows. Dark fantasy game character, realistic PBR materials."
)

parser = argparse.ArgumentParser()
parser.add_argument("out", type=Path)
parser.add_argument("prompts", type=Path)
parser.add_argument("--seeds", type=int, nargs="+", default=[0, 1, 2, 3])
parser.add_argument("--steps", type=int, default=4)
parser.add_argument("--pose", type=Path)
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)
style = CHARACTER if args.pose else PROP
pose = Image.open(args.pose).convert("RGB") if args.pose else None
prompts = {name: style.format(subject=subject) for name, subject in json.loads(args.prompts.read_text()).items()}

# The text encoder and transformer (~16 GB) don't fit together beside the Windows desktop, so encode every
# prompt first, then drop the encoder and keep the transformer on the GPU.
started = time.perf_counter()
pipe = Flux2KleinPipeline.from_pretrained(MODEL, torch_dtype=torch.bfloat16)
pipe.text_encoder.to("cuda")
with torch.no_grad():
    embeds = {name: pipe.encode_prompt(prompt=prompt, device="cuda")[0] for name, prompt in prompts.items()}
pipe.text_encoder = None
torch.cuda.empty_cache()
pipe.transformer.to("cuda")
pipe.vae.to("cuda")
load_seconds = time.perf_counter() - started
print(f"loaded and encoded in {load_seconds:.1f}s")

for name, prompt in prompts.items():
    for seed in args.seeds:
        started = time.perf_counter()
        image = pipe(
            image=pose, prompt_embeds=embeds[name], height=1024, width=1024, guidance_scale=1.0,
            num_inference_steps=args.steps, generator=torch.Generator("cuda").manual_seed(seed),
        ).images[0]
        seconds = time.perf_counter() - started
        stem = args.out / f"{name}-{seed}"
        image.save(stem.with_suffix(".png"))
        stem.with_suffix(".json").write_text(json.dumps({
            "model": MODEL, "prompt": prompt, "pose": str(args.pose) if args.pose else None, "seed": seed, "steps": args.steps, "seconds": round(seconds, 2),
            "sha256": hashlib.sha256(stem.with_suffix(".png").read_bytes()).hexdigest(),
            "batch_load_seconds": round(load_seconds, 2),
            "peak_gib": round(torch.cuda.max_memory_allocated() / 2**30, 2),
        }, indent=2))
        print(f"{stem.name}: {seconds:.2f}s")
