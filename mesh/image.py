"""Stage 1: text -> reference images with one of three local models.

usage: python image.py <model> <folder>
model is flux2 (FLUX.2 [klein] 4B, Apache 2.0), flux3 (FLUX 3 Klein, FLUX Kommunity License) or hidream (HiDream-O1,
MIT); each runs in its own Python env. folder holds the model's files; flux2 comes from HF_HOME instead. Loads once, then
takes one JSON request per line on stdin and answers each with one JSON line; make.py keeps it running between jobs.

{"out": <folder>, "prompts": {<name>: <full prompt>}, "seeds": [0, 1], "pose": <png> or null, "examples": [<png>]} writes
<out>/<name>-<seed>.png and a .json beside each with prompt, seed, model and seconds, and says "drawn: <png>" after each. With a pose, the prompt redresses the
figure in that image. examples are pictures that show the look. A failure ends the process.
"""
import hashlib, json, os, sys, time
from pathlib import Path

import torch
from PIL import Image

from offload import waits_in_place


def pictures(pose, examples):
    return [Image.open(path).convert("RGB") for path in [pose, *examples] if path] or None


waiting = []  # parts that leave the GPU between requests, for a mesh model that takes turns with this one


# Each loads a model and returns how to get ready for a request, which returns how to draw one picture of it.
def flux2(folder):
    from diffusers import Flux2KleinPipeline
    pipe = Flux2KleinPipeline.from_pretrained("black-forest-labs/FLUX.2-klein-4B", torch_dtype=torch.bfloat16)
    for part in (pipe.text_encoder, pipe.transformer):
        waits_in_place(part)
    waiting.append(pipe.transformer)
    # The files are only mapped so far, and read when first used, which can take minutes: that is loading, not drawing.
    # Reading them here copies nothing, so FLUX.2 still fits in system memory beside a waiting TRELLIS.
    pipe.text_encoder.to("cuda")
    for weights in pipe.transformer.parameters():
        weights.sum()
    pipe.vae.to("cuda")

    def prepare(prompts, pose, examples):
        # The text encoder and transformer (~16 GB) don't fit together beside the Windows desktop, so they take turns:
        # every prompt is encoded first, then the transformer stays on the GPU until the last picture.
        pipe.text_encoder.to("cuda")
        with torch.no_grad():
            embeds = {prompt: pipe.encode_prompt(prompt=prompt, device="cuda")[0] for prompt in prompts}
        pipe.text_encoder.cpu()
        torch.cuda.empty_cache()
        pipe.transformer.to("cuda")
        image = pictures(pose, examples)
        # A repainted picture keeps the size of the one it was painted over.
        size = {} if pose else {"height": 1024, "width": 1024}
        return lambda prompt, seed: pipe(
            image=image, prompt_embeds=embeds[prompt], **size, guidance_scale=1.0, num_inference_steps=4,
            generator=torch.Generator("cuda").manual_seed(seed)).images[0]
    return prepare


def flux3(folder):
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

    def prepare(prompts, pose, examples):
        references = {"image": pictures(pose, examples)} if pose or examples else {}
        return lambda prompt, seed: pipe(prompt=prompt, height=1024, width=1024, output="images",
                                         generator=torch.Generator().manual_seed(seed), **references)[0]
    return prepare


def hidream(folder):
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
    return lambda prompts, pose, examples: lambda prompt, seed: generate_image(
        model=model, processor=processor, prompt=prompt, ref_image_paths=[str(path) for path in [pose, *examples] if path],
        height=2048, width=2048, num_inference_steps=50, guidance_scale=5.0, shift=3.0, timesteps_list=None,
        scheduler_name="default", seed=seed, keep_original_aspect=bool(pose)).resize((1024, 1024), Image.LANCZOS)


MODELS = {
    "flux2": ("black-forest-labs/FLUX.2-klein-4B", flux2),
    "flux3": ("black-forest-labs/flux-3-image-klein", flux3),
    "hidream": ("HiDream-ai/HiDream-O1-Image", hidream),
}
# Stdout is for answers. Libraries print to it too.
answers = os.fdopen(os.dup(1), "w")
os.dup2(2, 1)


def cap_memory():
    """WSL spills a full card into system memory and crawls for minutes. A cap makes torch reuse its cache, or fail at
    once. Set for each request, since other apps come and go while the model stays loaded."""
    free, total = torch.cuda.mem_get_info()
    free += torch.cuda.memory_reserved()
    torch.cuda.set_per_process_memory_fraction(max(0.1, free / total - 0.03))


def answer():
    print(json.dumps({"gb": round(torch.cuda.memory_reserved() / 2**30, 1)}), file=answers, flush=True)


def begin(number, total):
    print(f"phase: image {number}\nstep: Drawing {f'picture {number} of {total}' if total > 1 else 'the picture'}", file=answers, flush=True)


name_of_model, load = MODELS[sys.argv[1]]
cap_memory()
started = time.perf_counter()
prepare = load(Path(sys.argv[2]))
load_seconds = time.perf_counter() - started
answer()
for line in sys.stdin:
    request = json.loads(line)
    out, prompts, seeds, pose = Path(request["out"]), request["prompts"], request["seeds"], request["pose"]
    drawings = [(name, prompt, seed) for name, prompt in prompts.items() for seed in seeds]
    begin(1, len(drawings))
    out.mkdir(parents=True, exist_ok=True)
    cap_memory()
    torch.cuda.reset_peak_memory_stats()
    draw = prepare(list(prompts.values()), pose, request.get("examples", []))
    for number, (name, prompt, seed) in enumerate(drawings, 1):
        if number > 1:
            begin(number, len(drawings))
        started = time.perf_counter()
        image = draw(prompt, seed)
        seconds = time.perf_counter() - started
        stem = out / f"{name}-{seed}"
        image.save(stem.with_suffix(".png"))
        stem.with_suffix(".json").write_text(json.dumps({
            "model": name_of_model, "prompt": prompt, "pose": pose, "seed": seed, "seconds": round(seconds, 2),
            "sha256": hashlib.sha256(stem.with_suffix(".png").read_bytes()).hexdigest(),
            "batch_load_seconds": round(load_seconds, 2),
            "peak_gib": round(torch.cuda.max_memory_allocated() / 2**30, 2),
        }, indent=2))
        print(f"drawn: {stem.with_suffix('.png')}", file=answers, flush=True)
    for part in waiting:
        part.cpu()
    torch.cuda.empty_cache()
    answer()
