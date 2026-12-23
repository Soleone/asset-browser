# Mesh generation

The Generate page and `asset-browser draft` turn a description into a game-ready mesh in a custom pack:

1. An image model draws pictures. Characters are drawn over the UE5 mannequin's A-pose, so they fit its skeleton.
   `open_hands.py` straightens and spreads the mannequin's fingers first: over its own curled hands, characters got mittens.
2. [BiRefNet](https://huggingface.co/ZhengPeng7/BiRefNet) (MIT) cuts the object out.
3. [TRELLIS.2-4B](https://huggingface.co/microsoft/TRELLIS.2-4B) (MIT) builds the mesh.
4. Blender unwraps the low-poly mesh with xatlas and bakes base color, normal, roughness and metallic maps.
   It adds collision, in up to 16 convex parts ([CoACD](https://github.com/SarahWeiii/CoACD), MIT) where a single hull would close an
   arch or a crate, and writes FBX for Unreal, GLB for Browse and a preview render.
5. For characters, `rig.py` transfers mannequin skin weights, smooths them along connected edges, limits them to eight
   influences and tests both legs in bent poses. A stretch spike over 10 cm, a forearm offset over 2 cm or a failed
   reference alignment becomes a warning on the take. `stretched_edges` counts edges growing by over 2 cm in either pose.
   These are heuristics, not a cloth or animation simulation. The published `.glb.json` keeps them under `pose`.
   Bulky coats stay on the body when an arm lifts, while wide sleeves and shoulder plates follow the arm.
   `clothing_vertices` in the rig JSON counts what was moved off the arms. A sleeve the mesh model fused to the coat still stretches.
   Where a hand has four or five separate fingers, they are moved onto the mannequin's joints and bend with animations;
   `fingers` counts them. Other hands, and those of characters made before open hands, move as one piece.

A skin runs the same steps with `--skin-of <master>`: FLUX.2 klein paints over the retained picture, the retained cutout lends its outline, and TRELLIS.2's texture stage paints the retained surface. Its shape encoder reads that surface in, so the mesh itself never changes.

Each step is a command of `make.py` (`images`, `cutout`, `mesh` and `finish`) and runs in its own Python environment in WSL.
The app keeps `make.py serve` running, so TRELLIS loads once and waits in system memory between jobs. If TRELLIS crashes,
usually out of GPU memory, that step fails and the model starts again with the next one. Settings per kind are in the
`KINDS` table:

| Kind | Triangles | Rebuild grid | Texture |
| --- | ---: | ---: | ---: |
| Prop | 5,000 | 192 | 2048 |
| Character | 30,000 | 512 | 4096 |

Props stay low because the baked normal map carries the detail. Characters need more triangles and a finer grid,
or faces turn to mush up close.

The rebuild wraps both sides of every wall, so a closed object gets a second layer inside that nobody can see.
For props, `drop_hidden` in `simplify.py` removes what no ray from outside reaches, before simplifying. That nearly doubles the
triangles and adds about a third more texture resolution on the visible side. Open insides, such as a crate's, stay.
Characters keep the hidden layer: without it a cape outweighs the legs in the rig's pose fit, and they turn wrongly.
Test it with `$MESH_MODELS/trellis2/env/bin/python test/mesh_hidden_test.py`, which needs the GPU.

The coarse rebuild also pads the shape. Before unwrapping, `cleanup.py` moves each simplified vertex at most
one grid cell toward the nearest point of the high-poly source. It backs off at folds, collapsing triangles
and new intersections between triangles without shared vertices. If the checks don't converge, it keeps the
original mesh. This improves fit without adding triangles; it doesn't repair existing holes or restore missing
anatomy. Check `lod<budget>_refit` in the cleanup JSON. For manual bakes pass the same `--low-resolution` as
in `mesh_trellis.py`; omit it to keep the original positions. `make.py` passes it automatically.
`QUALITIES` sets what TRELLIS itself spends: `standard` runs `1024_cascade`, `draft` runs `512`. The high-poly mesh always keeps up to 1M faces. In a benchmark of props from 100k to 1M faces, the size
changed the GPU work by about a second and the bake by about 5 s per take, while 100k lost visible detail.

`make.py finish` writes everything needed to do it again into `winner.master`: colored high PLY, aligned scalar data if present, matching simplified PLY, source, cutout and a checksummed recipe. No model tensors. `python3 mesh/make.py export prop /tmp/new-job winner.master 75000 direct` runs the CuMesh environment and Blender, without loading AI models. Use an empty output folder. `grid` at the original target reads the saved simplified PLY. The application also caches the original FBX for exact restoration. Run `python3 test/mesh_master_test.py` for archive integrity and a model-free replay check.

Test the geometry guards with `$MESH_MODELS/blender -b --python-exit-code 1 --python test/mesh_surface_test.py`.

Characters also recover detail from the front-view cutout directly on the baked base color. `reference_detail.py`
checks silhouette overlap and head alignment, then blends fine contrast onto visible face and upper-body texels.
It skips poor matches and never changes geometry. Check `referenceDetail` in the published `.glb.json` to see if
it ran. Review eyes and seams from an angle: the silhouette check can't detect every mismatch inside the outline.
Test the visibility and alignment checks with `$MESH_MODELS/trellis2/env/bin/python test/mesh_reference_test.py`.

`mesh_trellis.py` saves linear roughness and metallic in `<take>.material.npy`, in the high-poly PLY's vertex
order. Keep the pair together if re-baking. Without this file, older meshes still use the matte fallback. FBX
and GLB both pack occlusion in red, roughness in green and metallic in blue; the FBX texture is named `T_<name>_ORM`. Test both exports with
`$MESH_MODELS/trellis2/env/bin/python test/mesh_materials_test.py` from the repository root.

Textures don't come from the vertices: `<take>.grid.npz` keeps the mesh model's own color grid, which holds several
times more detail. `cleanup.py` bakes where on the surface every texel lies, and `full_color.py` reads the grid there.
Meshes made before it was kept still bake from their vertices.

`cleanup.py --occlusion` also bakes ambient occlusion, which `make.py` always asks for. It goes in the red of the packed
texture. FBX has no slot for that one, so it travels in the roughness slot and the importer finds it by its name.
`--pivot hangs|wall|door|lid` moves the origin from the base to where a game holds the prop (`PIVOTS` in `cleanup.py`).
`--glow 3` bakes an emissive texture from the base color of the parts in `--glow-colors`, or the brightest ones;
`palette` in the cleanup JSON lists the mesh's main colors to choose from (`glow.py`). A master remembers both, so a
new export has the same textures as the one before.

Glass needs no option. The grid keeps TRELLIS.2's opacity, which is about .5 on glass and .98 or more on anything else.
`drop_hidden` then leaves what shows through, and the opacity goes into the alpha of the base color. In the GLB glass faces have
a blended material of their own. The FBX keeps one, and the importer makes its instance masked, with dithering. Characters
stay solid, or their empty heads would show behind their glasses.

`make.py finish --match` gives the mesh the colors of its cutout (`tones.py`): it looks for the view where both
overlap best and learns from there how far each color is off. Below 70% overlap only brightness and strength follow.
Test it with `$MESH_MODELS/trellis2/env/bin/python test/mesh_tones_test.py`.

`make.py finish --underside "plain planks"` paints the side the mesh model never saw: `underside.py` renders the shape
from straight below, FLUX.2 klein paints over it, and the result goes back onto the high-poly's vertex colors before
baking. The master keeps the painted surface.

Use Browse or `fetch` to import into Unreal. Dragging the FBX directly into Interchange treats roughness as
shininess and leaves metallic disconnected. `unreal/import_generated.py` instead puts every import on
one two-sided material per project, `Generated/M_Generated`, whose texture parameters, `GlowStrength` and switches the
imported instance sets. It is made once and never overwritten, so edits to it show on all generated assets. After changing the exporter or importer,
check the saved parent graph and linear scalar maps in a fresh project. On characters, check that the imported
bone tree starts at `root`, not `pelvis`, and includes `ik_foot_root` and `ik_hand_root`. An assigned skeleton
alone does not prove that Unreal merged the bone tree.

## Timing

Measured on an RTX 4090 with the Unreal editor closed, with the weights on WSL's own disk (setup step 6):

- FLUX.2 klein images: about 2 s each, plus 3 minutes to load the model from `/mnt/d`.
- First draft of a prop, loading TRELLIS included: 86 s. Loading from `/mnt/d` adds about 2 minutes.
- Standard prop with TRELLIS still loaded: 77 s per take, so about 4 minutes when all three takes are needed.
- Generation alone, across six test assets: 15 to 20 s for a draft, 25 to 68 s at standard quality.

The 1536 resolution is not offered: it took 2 to 4 times as long and ran out of memory on a dense prop. Dense props
(a chest) can need 20 GB of GPU memory to rebuild; close the editor for those.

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
   minutes), installs xatlas and CoACD into Blender and renders the mannequin pose.
   If you set this up before December 22, 2026, run the last two commands of `setup.sh` again: they add CoACD and `pose-open.png`.
5. Accept the FLUX.2 klein terms on Hugging Face and log in with `hf auth login`.
6. Optional: copy the TRELLIS weights to WSL's own disk, in `$MESH_MODELS/trellis2/hf`, laid out like `HF_HOME`
   (`hub/models--microsoft--TRELLIS.2-4B`, `--TRELLIS-image-large`, `--facebook--dinov3-vitl16-pretrain-lvd1689m` and
   `--ZhengPeng7--BiRefNet`, 17 GB). `make.py` uses them from there when the folder exists.
7. Set `meshModels` to the models folder, as a WSL path, in `asset-browser config`. That applies to the Windows app
   too, which runs the pipeline through `wsl.exe`. Set `audioModels` (for the `hf` cache) or `HF_HOME`.

### Other models

Each is optional: a folder in `$MESH_MODELS` with its Python environment in `env` and its files in `model`, or links to them.
**Models** on the Generate page or `asset-browser models install <model>` installs one with `install.py`, which needs `uv` and `git` in WSL.
While it is incomplete the folder holds `.installing`. To remove one, delete its folder and restart the app.
After **Change folder** in **Models**, everything here except `env` is a link into the chosen folder, which `$MESH_MODELS/downloads` links to
(`model_files.py`, also for `trellis2/hf`). Delete the model's folder there too.

| Folder | Also needs | Contents |
| --- | --- | --- |
| `flux3` | | [FLUX 3 Klein](https://huggingface.co/black-forest-labs/flux-3-image-klein), diffusers parts only (19 GB) |
| `hidream` | `code`: its repository | HiDream-O1-Image (33 GB) |
| `pixal3d` | `code`: its repository, `hf` and `torch`: caches with MoGe-1 and DINOv3 | [Pixal3D](https://huggingface.co/TencentARC/Pixal3D) (23 GB) |

## Licenses

- FLUX 3 Klein: FLUX Kommunity License, accepted on Hugging Face. Read it before publishing what it draws.
- HiDream-O1-Image: MIT.
- Pixal3D: MIT. `pixal.py` uses MoGe-1 (MIT) for the camera instead of MoGe-2, which is non-commercial.
- FLUX.2 [klein] 4B: Apache 2.0.
- TRELLIS.2: MIT. Its DINOv3 weights allow commercial use. TRELLIS's own exporter uses nvdiffrast (NVIDIA,
  non-commercial), so `mesh_trellis.py` writes vertex colors and Blender bakes instead.
- BiRefNet: MIT. TRELLIS's default RMBG-2.0 is non-commercial and is swapped out.
