# Motion generation

Text to animation for UE5 Manny, on this machine with an NVIDIA GPU. `mesh/make.py motion` runs both steps, for the Generate page:

1. `generate.py` makes raw takes with [Kimodo](https://github.com/nv-tlabs/kimodo) and marks the ones that clearly miss the description (`take_gate.py`), like a walk that goes nowhere.
2. `fit.py` puts them on Manny in Blender, with the feet on the floor and the hands off the body where a small nudge is enough (`grounding.py`). For a loop it first cuts out the part that repeats best and fades its end into its start (`looping.py`).

**Add to project** makes the FBX for Unreal with `fbx.py`, from the saved GLB.

The model takes one to two minutes to load and stays loaded for the next motion. Then it needs about 10 seconds a take, and up to a minute to put them on Manny. A take goes on Manny while the next is generated, and shows up as soon as it is ready. The same description, length and seed give the same take again. Fingers don't move.

## Setup

- The meshes setup in [mesh/README.md](../mesh/README.md): this uses its `MESH_MODELS` folder, Blender and `HF_HOME`.
- A pack in the library with Unreal's full `SKM_Manny` (161 bones). Takes are fitted on his body.
- Kimodo in `$MESH_MODELS/kimodo`. On Windows **Models** installs it. In WSL, tested with Kimodo `e1c219c` and SOMA-X `01ab5b5`:

```sh
cd "$MESH_MODELS" && mkdir kimodo && cd kimodo
git clone https://github.com/nv-tlabs/kimodo.git
git clone https://github.com/NVlabs/SOMA-X.git
uv venv .venv --python 3.11
uv pip install --python .venv/bin/python cmake
uv pip install --python .venv/bin/python ./SOMA-X ./kimodo
```

- The models in `HF_HOME`, about 17 GB. Accept the license of Meta Llama 3 on Hugging Face first. Nothing downloads while generating.

```sh
for model in nvidia/Kimodo-SOMA-RP-v1.2 meta-llama/Meta-Llama-3-8B-Instruct McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp-supervised; do
  hf download "$model"
done
```

The text encoder runs in system memory and needs about 16 GB free; the GPU needs about 6 GB.
