# Mesh generation

`asset-browser generate --kind prop|character` turns a description into a game-ready mesh in a custom pack:

1. [FLUX.2 [klein] 4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B) (Apache 2.0) draws reference images.
   Characters are drawn over the UE5 mannequin's A-pose, so they fit its skeleton.
2. [BiRefNet](https://huggingface.co/ZhengPeng7/BiRefNet) (MIT) cuts the object out.
3. [TRELLIS.2-4B](https://huggingface.co/microsoft/TRELLIS.2-4B) (MIT) builds three meshes from different seeds.
4. Blender unwraps the low-poly mesh with xatlas and bakes base color, normal, roughness and metallic maps.
   It adds a convex collision hull and writes FBX for Unreal, GLB for Browse and a preview render.
5. Props keep the take with the fewest open edges. For characters, `rig.py` transfers mannequin skin weights,
   smooths them along connected edges, limits them to eight influences and tests both legs in bent poses.
   `selection.py` compares all rigged takes. It avoids large increases in open edges, stretch spikes over 10 cm
   and forearm offsets over 2 cm, then prefers successful reference alignment. It counts edges growing by over
   2 cm in either pose and breaks near ties (within 10%) by open edges. These are heuristics, not a cloth or
   animation simulation. Check `candidates` in the published `.glb.json` for per-take measurements.

`make.py` chains these steps; each one runs in its own Python environment in WSL. Settings per kind are in its
`KINDS` table:

| Kind | Triangles | Rebuild grid | Texture |
| --- | ---: | ---: | ---: |
| Prop | 5,000 | 192 | 2048 |
| Character | 30,000 | 512 | 4096 |

Props stay low because the baked normal map carries the detail. Characters need more triangles and a finer grid,
or faces turn to mush up close.

The coarse rebuild also pads the shape. Before unwrapping, `cleanup.py` moves each simplified vertex at most
one grid cell toward the nearest point of the high-poly source. It backs off at folds, collapsing triangles
and new intersections between triangles without shared vertices. If the checks don't converge, it keeps the
original mesh. This improves fit without adding triangles; it doesn't repair existing holes or restore missing
anatomy. Check `lod<budget>_refit` in the cleanup JSON. For manual bakes pass the same `--low-resolution` as
in `mesh_trellis.py`; omit it to keep the original positions. `make.py` passes it automatically.
For a replayable build pass `--retain` to `make.py build`. Only the winning take goes into `<image>.master`: colored high PLY, aligned scalar data if present, matching simplified PLY, source, cutout and a checksummed recipe. No model tensors. `python3 mesh/make.py export prop /tmp/new-job <image>.master 75000 direct` runs the CuMesh environment and Blender, without loading AI models. Use an empty output folder. `grid` at the original target reads the saved simplified PLY. The application also caches the original FBX for exact restoration. Run `python3 test/mesh_master_test.py` for archive integrity and a model-free replay check.

Test the geometry guards with `$MESH_MODELS/blender -b --python-exit-code 1 --python test/mesh_surface_test.py`.

Characters also recover detail from the front-view cutout directly on the baked base color. `reference_detail.py`
checks silhouette overlap and head alignment, then blends fine contrast onto visible face and upper-body texels.
It skips poor matches and never changes geometry. Check `referenceDetail` in the published `.glb.json` to see if
it ran. Review eyes and seams from an angle: the silhouette check can't detect every mismatch inside the outline.
Test the visibility and alignment checks with `$MESH_MODELS/trellis2/env/bin/python test/mesh_reference_test.py`.

`mesh_trellis.py` saves linear roughness and metallic in `<take>.material.npy`, in the high-poly PLY's vertex
order. Keep the pair together if re-baking. Without this file, older meshes still use the matte fallback. FBX
embeds separate grayscale images; GLB packs roughness in green and metallic in blue. Test both exports with
`$MESH_MODELS/trellis2/env/bin/python test/mesh_materials_test.py` from the repository root.

Use Browse or `fetch` to import into Unreal. Dragging the FBX directly into Interchange treats roughness as
shininess and leaves metallic disconnected. `unreal/import_generated.py` instead gives the imported instance a
two-sided `M_GeneratedPBR` parent with four explicit texture inputs. After changing the exporter or importer,
check the saved parent graph and linear scalar maps in a fresh project. On characters, check that the imported
bone tree starts at `root`, not `pelvis`, and includes `ik_foot_root` and `ik_hand_root`. An assigned skeleton
alone does not prove that Unreal merged the bone tree.

## Timing

Measured on an RTX 4090 with the Unreal editor open:

- Images: about 2 s each, plus 3 minutes to load the model from `/mnt/d`.
- Meshes: about 70 s per seed, plus about 3 minutes to load TRELLIS.
- Cleanup: about 55 s for a 30k mesh at 4K with material maps, plus about 12 s for character detail (measured
  separately on a 4090).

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
