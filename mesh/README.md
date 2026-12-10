# Mesh generation

`asset-browser generate --kind prop|character` turns a description into a game-ready mesh in a custom pack:

1. [FLUX.2 [klein] 4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B) (Apache 2.0) draws reference images.
   Characters are drawn over the UE5 mannequin's A-pose, so they fit its skeleton.
2. [BiRefNet](https://huggingface.co/ZhengPeng7/BiRefNet) (MIT) cuts the object out.
3. [TRELLIS.2-4B](https://huggingface.co/microsoft/TRELLIS.2-4B) (MIT) builds three meshes from different seeds. The
   take with the fewest holes wins.
4. Blender, headless, rebuilds the low-poly mesh and unwraps it with xatlas. It bakes base color and normal maps,
   adds a convex collision hull and writes FBX for Unreal, GLB for Browse and a preview render.
5. Characters are rigged on the mannequin skeleton by copying its skin weights (`rig.py`).

`make.py` chains these steps; each one runs in its own Python environment in WSL. Settings per kind are in its
`KINDS` table:

| Kind | Triangles | Rebuild grid | Texture |
| --- | ---: | ---: | ---: |
| Prop | 5,000 | 192 | 2048 |
| Character | 30,000 | 512 | 4096 |

Props stay low because the baked normal map carries the detail. Characters need more triangles and a finer grid,
or faces turn to mush up close.

## Timing

Measured on an RTX 4090 with the Unreal editor open:

- Images: about 2 s each, plus 3 minutes to load the model from `/mnt/d`.
- Meshes: about 70 s per seed, plus about 3 minutes to load TRELLIS.
- Cleanup: about 36 s per take for a 30k character at 4K.
- Total: a character takes about 6 to 8 minutes with three seeds.

Dense props (a chest) can need 20 GB of GPU memory to rebuild; close the editor for those.

## Setup (WSL, NVIDIA GPU)

1. Pick a models folder on WSL's own disk, for fast imports, and use the `hf` cache in `audioModels` for the
   weights:

   ```sh
   export MESH_MODELS=~/.local/share/asset-gen HF_HOME=/mnt/d/workspace/asset-browser-live/audio-models/hf
   ```

2. Unpack [Blender](https://www.blender.org/download/) 5.x for Linux into `$MESH_MODELS` and link its binary as
   `$MESH_MODELS/blender`.
3. Export `SKM_Manny_Simple` from Unreal (Content Browser, right-click, Export, FBX) to
   `$MESH_MODELS/mannequin/SKM_Manny_Simple.fbx`.
4. Run `mesh/setup.sh`. It builds the image and TRELLIS environments (the TRELLIS extensions compile for a few
   minutes), installs xatlas into Blender and renders the mannequin pose.
5. Accept the FLUX.2 klein terms on Hugging Face and log in with `hf auth login`.
6. Set `meshModels` to the models folder, as a WSL path, in `asset-browser config`. That applies to the Windows app
   too, which runs the pipeline through `wsl.exe`. Set `audioModels` (for the `hf` cache) or `HF_HOME`.

## Licenses

- FLUX.2 [klein] 4B: Apache 2.0.
- TRELLIS.2: MIT. Its DINOv3 weights allow commercial use. TRELLIS's own exporter uses nvdiffrast (NVIDIA,
  non-commercial), so `mesh_trellis.py` writes vertex colors and Blender bakes instead.
- BiRefNet: MIT. TRELLIS's default RMBG-2.0 is non-commercial and is swapped out.
