"""Stage 1: text -> reference images with one of three local models.

usage: python image.py <model> <folder> <out_dir> <prompts.json> [--seeds 0 1 2 3] [--pose pose.png]
model is flux2 (FLUX.2 [klein] 4B, Apache 2.0), flux3 (FLUX 3 Klein, FLUX Kommunity License) or hidream (HiDream-O1,
MIT); each runs in its own Python env. folder holds the model's files; flux2 comes from HF_HOME instead.
prompts.json maps a name to a full prompt. With --pose, the prompt redresses the figure in the pose image. --examples are pictures that show the look. Writes
<out_dir>/<name>-<seed>.png and a .json beside each with prompt, seed, model and seconds.
"""
import argparse, hashlib, json, sys, time
from pathlib import Path

import torch
from PIL import Image


def pictures(pose, examples):
    return [Image.open(path).convert("RGB") for path in [pose, *examples] if path] or None


def flux2(folder, prompts, pose, examples):
    from diffusers import Flux2KleinPipeline
    # The text encoder and transformer (~16 GB) don't fit together beside the Windows desktop, so encode every
    # prompt first, then drop the encoder and keep the transformer on the GPU.
    pipe = Flux2KleinPipeline.from_pretrained("black-forest-labs/FLUX.2-klein-4B", torch_dtype=torch.bfloat16)
    pipe.text_encoder.to("cuda")
    with torch.no_grad():
        embeds = {prompt: pipe.encode_prompt(prompt=prompt, device="cuda")[0] for prompt in prompts}
    pipe.text_encoder = None
    torch.cuda.empty_cache()
    pipe.transformer.to("cuda")
    pipe.vae.to("cuda")
    image = pictures(pose, examples)
    # A repainted picture keeps the size of the one it was painted over.
    size = {} if pose else {"height": 1024, "width": 1024}
    return lambda prompt, seed: pipe(
        image=image, prompt_embeds=embeds[prompt], **size, guidance_scale=1.0, num_inference_steps=4,
        generator=torch.Generator("cuda").manual_seed(seed)).images[0]


def flux3(folder, prompts, pose, examples):
    from diffusers import ComponentsManager, ModularPipeline
    index = folder / "modular_model_index.json"  # names the parts by their online address
    index.write_text(index.read_text().replace('"black-forest-labs/flux-3-image-klein"', json.dumps(str(folder))))
    manager = ComponentsManager()
    manager.enable_auto_cpu_offload(device="cuda")
    blocks = ModularPipeline.from_pretrained(str(folder)).blocks
    blocks.sub_blocks.pop("prompt_upsampler")
    pipe = blocks.init_pipeline(str(folder), components_manager=manager)
    pipe.load_components(dtype={"vae": torch.float32, "default": torch.bfloat16})
    # One part on the GPU at a time. Set after loading: adding a part resets the manager to its default strategy,
    # which reads free memory past our cap and kept the text encoder beside the transformer.
    manager.set_offload_strategy(lambda hooks, **_: hooks)
    references = {"image": pictures(pose, examples)} if pose or examples else {}
    return lambda prompt, seed: pipe(prompt=prompt, height=1024, width=1024, output="images",
                                     generator=torch.Generator().manual_seed(seed), **references)[0]


def hidream(folder, prompts, pose, examples):
    sys.path.insert(0, str(folder.parent / "code"))
    from transformers import AutoProcessor
    from inference import add_special_tokens, get_tokenizer
    from models.pipeline import generate_image
    import models.qwen3_vl_transformers as qwen

    def attention(q, k, v, softmax_scale, causal):
        # PyTorch's own flash kernel in place of the flash_attn package ([batch, tokens, heads, dim]).
        q, k, v = (x.transpose(1, 2) for x in (q, k, v))
        repeat = q.shape[1] // k.shape[1]
        k, v = k.repeat_interleave(repeat, 1), v.repeat_interleave(repeat, 1)
        return torch.nn.functional.scaled_dot_product_attention(q, k, v, is_causal=causal).transpose(1, 2)

    qwen._flash_attn_func = attention
    processor = AutoProcessor.from_pretrained(folder)
    model = qwen.Qwen3VLForConditionalGeneration.from_pretrained(
        folder, torch_dtype=torch.bfloat16, device_map="cuda").eval()
    add_special_tokens(get_tokenizer(processor))
    # It only draws well at 2048; the mesh models read 1024.
    return lambda prompt, seed: generate_image(
        model=model, processor=processor, prompt=prompt, ref_image_paths=[str(path) for path in [pose, *examples] if path],
        height=2048, width=2048, num_inference_steps=50, guidance_scale=5.0, shift=3.0, timesteps_list=None,
        scheduler_name="default", seed=seed, keep_original_aspect=bool(pose)).resize((1024, 1024), Image.LANCZOS)


MODELS = {
    "flux2": ("black-forest-labs/FLUX.2-klein-4B", flux2),
    "flux3": ("black-forest-labs/flux-3-image-klein", flux3),
    "hidream": ("HiDream-ai/HiDream-O1-Image", hidream),
}
parser = argparse.ArgumentParser()
parser.add_argument("model", choices=MODELS)
parser.add_argument("folder", type=Path)
parser.add_argument("out", type=Path)
parser.add_argument("prompts", type=Path)
parser.add_argument("--seeds", type=int, nargs="+", default=[0, 1, 2, 3])
parser.add_argument("--pose", type=Path)
parser.add_argument("--examples", type=Path, nargs="+", default=[])
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)
prompts = json.loads(args.prompts.read_text())
name_of_model, load = MODELS[args.model]
# WSL spills a full card into system memory and crawls for minutes. A cap makes torch reuse its cache, or fail at once.
free, total = torch.cuda.mem_get_info()
torch.cuda.set_per_process_memory_fraction(max(0.1, free / total - 0.03))
print(f"{free / 2**30:.1f} GiB of the GPU is free", file=sys.stderr)
started = time.perf_counter()
draw = load(args.folder, list(prompts.values()), args.pose, args.examples)
load_seconds = time.perf_counter() - started
print(f"loaded in {load_seconds:.1f}s")

for name, prompt in prompts.items():
    for seed in args.seeds:
        started = time.perf_counter()
        image = draw(prompt, seed)
        seconds = time.perf_counter() - started
        stem = args.out / f"{name}-{seed}"
        image.save(stem.with_suffix(".png"))
        stem.with_suffix(".json").write_text(json.dumps({
            "model": name_of_model, "prompt": prompt, "pose": str(args.pose) if args.pose else None, "seed": seed,
            "seconds": round(seconds, 2),
            "sha256": hashlib.sha256(stem.with_suffix(".png").read_bytes()).hexdigest(),
            "batch_load_seconds": round(load_seconds, 2),
            "peak_gib": round(torch.cuda.max_memory_allocated() / 2**30, 2),
        }, indent=2))
        print(f"{stem.name}: {seconds:.2f}s")
