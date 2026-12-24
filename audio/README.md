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

[Stable Audio 3 Medium](https://huggingface.co/stabilityai/stable-audio-3-medium) runs on the RTX 4090 from native Windows and WSL. The setup below includes a standalone smoke test; once it works, [generate into custom packs](../docs/supplydrop-guide.md#generate-sounds) from Browse or the CLI. Keep the generation environment separate from the captioner's because the generator pins an older PyTorch. Powered by Stability AI.

### WSL

Keep the Python environment on WSL's Linux filesystem for fast imports. The checkpoint cache can be shared with the captioner on `/mnt/d`.

```sh
# Set this to your existing audio models folder if you have one.
HF_HOME=/mnt/d/workspace/asset-browser-live/audio-models/hf
export HF_HOME HF_TOKEN_PATH="$HOME/.cache/huggingface/token"
venv="$HOME/.local/share/supplydrop/audio-models/generate/.venv"
# Set generatePython to this venv's bin/python in Supplydrop's settings if it sits outside audioModels.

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

`HF_HOME` above should match the `hf` subfolder of your `audioModels` setting (or set `HF_HUB_CACHE` for the backend).

Measured with the checkpoint already downloaded, starting with 22.45 GiB free. Peak is PyTorch CUDA memory allocated, not total card usage or the amount of free VRAM required.

| Operation | Seconds | Peak allocated |
| --- | ---: | ---: |
| Model load from `/mnt/d` | 74.15 | 8.70 GiB |
| First take (4 s) | 13.46 | 5.03 GiB |
| Warm take (2 s) | 2.83 | 5.01 GiB |
| Warm take (5 s) | 2.74 | 5.05 GiB |
| Warm take (10 s) | 2.52 | 5.06 GiB |

All four test WAVs were verified as 44.1 kHz stereo at the requested lengths.

### Native Windows

**Models** on the Generate page installs it when `meshModels` is a Windows folder. By hand:

Tested with Python 3.12, PyTorch 2.7.1 + CUDA 12.8, and a [community Flash Attention 2.8.3 wheel](https://github.com/kingbri1/flash-attention/releases/tag/v2.8.3) labeled for PyTorch 2.7.0. Both a standalone CUDA kernel test and generation passed with 2.7.1 on the RTX 4090. In PowerShell, with [`uv`](https://docs.astral.sh/uv/) available:

```powershell
$root = 'D:\workspace\asset-browser-live\audio-models'
$venv = "$root\generate\windows\.venv"
$python = "$venv\Scripts\python.exe"
$env:HF_HUB_CACHE = "$root\generate\windows\hub"

uv venv $venv --python 3.12
uv pip install --python $python --index-url https://download.pytorch.org/whl/cu128 torch==2.7.1 torchaudio==2.7.1
uv pip install --python $python 'stable-audio-3 @ https://github.com/Stability-AI/stable-audio-3/archive/4007b6f2987bcb760626c2b4ae3e3541753984e9.zip'
uv pip install --python $python --no-deps 'https://github.com/kingbri1/flash-attention/releases/download/v2.8.3/flash_attn-2.8.3%2Bcu128torch2.7.0cxx11abiFALSE-cp312-cp312-win_amd64.whl#sha256=916ae4d818d2b5a02b3b25e8431251b88a01ce98d08315495dd78242d81f7182'
```

On a fresh cache, approve the model terms and run `& "$venv\Scripts\hf.exe" auth login`, then `& "$venv\Scripts\hf.exe" download stabilityai/stable-audio-3-medium`. For the local test, the checkpoint was already downloaded in WSL. Native Windows could not follow WSL's cache symlinks, so the Windows cache snapshot was populated with NTFS hard links to the actual files on the same drive rather than downloading the weights again.

```powershell
& "$venv\Scripts\stable-audio.exe" --model medium --device cuda --prompt 'Heavy wooden door creaks open' --duration 4 --steps 8 --seed 42 --output "$env:TEMP\stable-audio-door.wav"
```

With the checkpoint cached, the Windows run loaded the model in 24.77 s (8.70 GiB peak PyTorch allocation) and generated three 1.25 to 1.85 s metal cell-door unlock WAVs in 1.57 to 2.78 s each (5.01 GiB peak). These are single-run observations, not a controlled comparison with WSL. Unreal remained open, but Audio Flamingo Next was not loaded. Avoid running captioning and generation together until that combination is tested.

### Model licenses

**Licenses.** The checkpoint's [Stability AI Community License](https://huggingface.co/stabilityai/stable-audio-3-medium/blob/main/LICENSE.md) requires [registration](https://stability.ai/community-license) for commercial use of the model. If you and your affiliates exceed US$1 million in annual revenue, the community license ends and you must request a separate license. The license says you own the generated outputs as between you and Stability AI, to the extent the law permits. It also specifies license-copy, notice, and “Powered by Stability AI” attribution requirements when distributing the model or making a product or service using it available to others. The bundled T5Gemma encoder is subject to separate [Gemma Terms of Use](https://huggingface.co/stabilityai/stable-audio-3-medium/blob/main/LICENSE_GEMMA.md), including use and redistribution restrictions.
