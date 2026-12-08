# Audio models

`import` captions sounds with [Audio Flamingo Next](https://huggingface.co/nvidia/audio-flamingo-next-captioner-hf) and
finds sounds that sound alike with [CLAP2](https://huggingface.co/laion/clap2-large-audioxl-s1B), through `worker.py`.
Both need an NVIDIA GPU: captions run in bf16 with 19 GiB of video memory free (about 1.5 s a sound on a 4090) and in
8-bit with 10 GiB (about 7 s), so close games and editors for a long run.

Make a folder for the models, set it as `audioModels` in the settings file, and in it, with [uv](https://docs.astral.sh/uv/):

```
uv venv .venv --python 3.12
uv pip install --python .venv torch torchaudio torchvision --index-url https://download.pytorch.org/whl/cu128
uv pip install --python .venv "transformers>=5.24" accelerate bitsandbytes librosa soundfile "open_clip_torch>=4.2"
```

The models download to `hf` in that folder on first use, about 20 GB.

## Sound generation spike

[Stable Audio 3 Medium](https://huggingface.co/stabilityai/stable-audio-3-medium) runs on the RTX 4090 from WSL. This is a standalone test, not an Asset Browser command yet. Keep the Python environment on WSL's Linux filesystem for fast imports and separate from the captioner's environment because the generator pins an older PyTorch. The checkpoint cache can be shared with the captioner on `/mnt/d`.

```sh
# Set this to your existing audio models folder if you have one.
HF_HOME=/mnt/d/workspace/asset-browser-live/audio-models/hf
export HF_HOME HF_TOKEN_PATH="$HOME/.cache/huggingface/token"
venv="$HOME/.local/share/asset-browser/audio-models/generate/.venv"

uv venv "$venv" --python 3.12
uv pip install --python "$venv/bin/python" --index-url https://download.pytorch.org/whl/cu126 torch==2.7.1 torchaudio==2.7.1
uv pip install --python "$venv/bin/python" 'stable-audio-3 @ git+https://github.com/Stability-AI/stable-audio-3.git@4007b6f2987bcb760626c2b4ae3e3541753984e9'
uv pip install --python "$venv/bin/python" --no-deps https://github.com/Dao-AILab/flash-attention/releases/download/v2.8.3/flash_attn-2.8.3%2Bcu12torch2.7cxx11abiTRUE-cp312-cp312-linux_x86_64.whl
```

Accept the model terms on Hugging Face, then run `"$venv/bin/hf" auth login` in WSL and approve it in the browser. The explicit `HF_TOKEN_PATH` keeps the login in WSL, outside the shared cache. Download the roughly 10.4 GB checkpoint and run one test:

```sh
"$venv/bin/hf" download stabilityai/stable-audio-3-medium
HF_HUB_OFFLINE=1 "$venv/bin/stable-audio" --model medium --device cuda \
  --prompt 'Heavy wooden door creaks open' --duration 4 --steps 8 --seed 42 \
  --output /tmp/stable-audio-door.wav
```

Measured with the checkpoint already downloaded, starting with 22.45 GiB free. Peak is PyTorch CUDA memory allocated, not total card usage or the amount of free VRAM required.

| Operation | Seconds | Peak allocated |
| --- | ---: | ---: |
| Model load from `/mnt/d` | 74.15 | 8.70 GiB |
| First take (4 s) | 13.46 | 5.03 GiB |
| Warm take (2 s) | 2.83 | 5.01 GiB |
| Warm take (5 s) | 2.74 | 5.05 GiB |
| Warm take (10 s) | 2.52 | 5.06 GiB |

All four test WAVs were verified as 44.1 kHz stereo at the requested lengths. Windows Python did not have Flash Attention installed, and the upstream wheel used here is Linux-only; native Windows generation was not tested. Running alongside Audio Flamingo Next was not tested either: Unreal was open again when the standalone test finished. For now, close GPU-heavy apps and avoid running captioning and generation at the same time.

**Licenses.** The checkpoint's [Stability AI Community License](https://huggingface.co/stabilityai/stable-audio-3-medium/blob/main/LICENSE.md) requires [registration](https://stability.ai/community-license) for commercial use of the model. If you and your affiliates exceed US$1 million in annual revenue, the community license ends and you must request a separate license. The license says you own the generated outputs as between you and Stability AI, to the extent the law permits. It also specifies license-copy, notice, and “Powered by Stability AI” attribution requirements when distributing the model or making a product or service using it available to others. The bundled T5Gemma encoder is subject to separate [Gemma Terms of Use](https://huggingface.co/stabilityai/stable-audio-3-medium/blob/main/LICENSE_GEMMA.md), including use and redistribution restrictions.
