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
