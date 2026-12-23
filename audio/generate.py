"""Stable Audio 3 Medium worker. Stdout is reserved for JSON lines."""
import json
import secrets
import sys

out = sys.stdout
sys.stdout = sys.stderr


def send(message):
    print(json.dumps(message), file=out, flush=True)


def held():
    return round(torch.cuda.memory_reserved() / 2**30, 1)


def failure(error):
    text = str(error)
    if any(word in text.lower() for word in ("gated repo", "401 client", "403 client", "offline", "disk cache", "couldn't connect", "localentrynotfound")):
        return ("Model files are not accessible. Accept the model terms at "
                "https://huggingface.co/stabilityai/stable-audio-3-medium, then log in and download the model as described in audio/README.md.")
    if "out of memory" in text.lower():
        return "The GPU ran out of memory. Stop sound captioning or close other GPU-heavy apps, then try again."
    return text or type(error).__name__


try:
    import soundfile
    import torch
    from stable_audio_3 import StableAudioModel

    if not torch.cuda.is_available():
        raise RuntimeError("Stable Audio 3 Medium needs an NVIDIA CUDA GPU.")
    from flash_attn import flash_attn_func

    # Verify the wheel has a working kernel for this GPU; import alone is not enough.
    q = torch.zeros((1, 4, 1, 64), device="cuda", dtype=torch.float16)
    flash_attn_func(q, q, q)
    torch.cuda.synchronize()
    del q
    model = StableAudioModel.from_pretrained("medium", device="cuda")
except Exception as error:
    send({"error": failure(error)})
    sys.exit(1)

send({"ready": "stable-audio-3-medium", "gb": held()})
for line in sys.stdin:
    try:
        request = json.loads(line)
        seed = request.get("seed")
        if seed is None:
            seed = secrets.randbelow(2**32)
        audio = model.generate(prompt=request["prompt"], duration=request["duration"], steps=8, seed=seed)
        audio = audio[0].float().cpu().T.numpy()
        peak = abs(audio).max()
        if not 0 < peak < float("inf"):
            raise RuntimeError("The model returned empty or invalid audio.")
        if peak > 0.89:
            audio *= 0.89 / peak
        soundfile.write(request["out"], audio, model.model_config["sample_rate"], format="WAV", subtype="PCM_24")
        send({"file": request["out"], "seed": seed, "gb": held()})
    except Exception as error:
        send({"error": failure(error)})
