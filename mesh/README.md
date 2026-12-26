# Mesh generation

The Generate page and `supplydrop draft` turn a description into a game-ready mesh in a custom pack:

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
   `fingers` counts them. Their weights are smoothed less than the rest, or they could not close. On other hands `mitten.py` lets all fingers but the thumb close
   as one. A hand whose fingers point every which way stays stiff.

A skin runs the same steps with `--skin-of <master>`: FLUX.2 klein paints over the retained picture, the retained cutout lends its outline, and TRELLIS.2's texture stage paints the retained surface. Its shape encoder reads that surface in, so the mesh itself never changes.

Each step is a command of `make.py` (`images`, `cutout`, `mesh` and `finish`) and runs in its own Python environment in WSL.
The app keeps `make.py serve` running, which keeps the last model loaded, of any kind; TRELLIS waits in system memory between
jobs. If TRELLIS crashes, usually out of GPU memory, that step fails and the model starts again with the next one. Settings per
kind are in the `KINDS` table:

| Kind | Triangles | Rebuild grid | Texture |
| --- | ---: | ---: | ---: |
| Prop | 5,000 | 192 | 2048 |
| Character | 30,000 | 512 | 4096 |
| Creature | 20,000 | 512 | 2048 |

Props stay low because the baked normal map carries the detail. Characters need more triangles and a finer grid,
or faces turn to mush up close. Creatures need the finer grid as well: at 192 a wolf's toes and a centaur's fingers fuse,
and more triangles don't bring them back. The page starts creatures at 40,000: the rig replaces the generated wings, which
take about half of a dragon's.

What that costs in a game, measured with 24 running wolves at 1440p on an RTX 4090, in GPU ms per frame (empty room 4.02):

| Triangles | 20k | 40k | 60k | 120k |
| --- | ---: | ---: | ---: | ---: |
| Normal mesh | 4.63 | 4.79 | 4.88 | 5.20 |
| Nanite | 5.04 | 5.16 | 5.30 | 5.59 |

Nanite also took about 820 MB more video memory, so creatures are normal meshes. Part of that is a fixed cost that a game already
using Nanite has paid. A finer grid doesn't help small props: with the normal map 192 and 512 look alike, and 384 tore holes in thin soil.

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
alone does not prove that Unreal merged the bone tree. The importer leaves assets that exist alone, so import a changed rig under a new name.

## Creatures

`make.py finish creature --build wolf` rigs and animates a mesh with the scripts in `creature/`, on the CPU, in about a
minute after the bake. FLUX paints over a neutral grey animal (`creature/pose-legs.png`, `pose-hanging.png` for lions and horses, `pose-heavy.png` for bears, bulls, boars
and badgers, or one of its own for everything that isn't an ordinary animal on four legs), so every mesh stands the way its rig expects. For the animals on four upright legs, in order:

| Script | What it does |
| --- | --- |
| `prep.py` | Turns the mesh to face -Y at 1.5 m, the length every later step is tuned for. `gate.py` refuses fused legs and large holes. |
| `shape.py` | Gives it the legs and tail of its build, since a pose picture gives every animal drawn over it the same ones. `BUILDS` in `make.py` lists them. |
| `mouth.py` | Cuts the closed muzzle open and adds a lining, teeth and a tongue, each small enough to stay hidden in the closed mouth. |
| `rig.py` | Finds the joints from the surface (`fit.py`) and weights the skin (`weights.py`). |
| `plant.py` | Idle, Walk, Trot (`walk.py`) and Run, with feet locked to the ground at one speed. Hooves gallop and keep their front knees straight under load. |
| `clips.py` | The other clips, keyed by hand in degrees and hip heights in `CLIPS`. Hooves kick instead of swiping and pouncing. |
| `bake.py` | Back to the asked size; writes GLB, FBX, the preview and `rigged.json` with each clip's length and speed. |

Lizards and snakes share only `mouth.py` and `bake.py` with those. `straighten.py` finds the line through the middle of the
body and lays it out straight, whatever curve it was drawn in; `reptile.py` puts a chain of joints along it, finds a
lizard's legs by flooding up from the toes, and makes all clips by bending that line, so a snake follows its own track.
`straighten.py` refuses a lizard with loose parts, fewer than four legs on the ground, a left
and a right leg of very different size, or a leg that has a second end in the air.
TRELLIS builds such lizards from pictures taken from high up or from the front, so `pose-lizard.png` is seen from the side,
30 degrees up.

Spiders, scorpions, ants, beetles, wasps and dragonflies share only `bake.py`. `insect.py` turns the mesh by its symmetry, with the fattest part
of the body at the back, and finds everything that sticks out by flooding outwards from the middle: the six or eight longest
parts that reach the ground are the legs. Two matching thick parts in front are the jaws or fangs, two thin ones the
feelers; a mesh without them gets clips without them. Every part of the shell turns as one piece, except that an ant's
abdomen curls. Where a low belly would touch the ground, the feet first step closer to the body, and if that isn't enough
the clip tips the body less (`tips` in the log: how much, and how much closer the feet step). A scorpion's tail is the part
that ends highest, and its arms are the ones that reach farthest forward. Each scorpion strikes along the lowest arc that
its tail can take over its own back. A wasp's wings are what stays connected to a wing tip outside a tube around the
body; a front and a hind wing that touch become one. They fold back as flat as the body and the other side allow, and one
beat takes four frames. In the air the `Body` joint is higher, while `Root` stays on the ground below it. Their pictures are seen from 55 degrees up and nearly from the front: six of six meshes
from there had all their legs, and none of three from 30 degrees up. TRELLIS often adds a few short legs under the belly,
which `insect.py` cuts off. When it adds whole pairs of long legs, the ones go that leave the others the most room to step
(`spare_legs`). `glass.py` gives the wings a material of their own (`_Wings`), see-through between the veins,
which it finds as thin dark lines in the picture. `import_generated.py` gives it a translucent material in Unreal.

Wings of feathers or skin are built, not taken from the mesh: TRELLIS makes them one lumpy sheet that tears at the shoulder and
crumples when it folds. The old wings only give their length and their colors. `plumage.py` builds 28 long feathers per wing with
three rows of shorter ones on top and one below, or an arm, four fingers and the skin between them. `wing_paint.py` paints
both and puts that beside the body's own textures, which become twice as wide. The arm does not just stick in the back: skin runs
from the body into it, in the body's own colors where it starts, and a shoulder blade under both takes the skin of the back along
with every beat. `wing.py` is the rig: feathers turn in small groups
and slide over each other, and skin sinks between the fingers when they close and fills with air when they beat. It searches for the
way to fold both wings that keeps them closest to the body without going into it. Two wings add about 5,000 triangles with
feathers and 9,000 with skin. A beat goes through the whole body: spine, neck, tail and dangling legs follow it, each a little later.

Birds, bats and wyverns: `perch.py` finds the wings, the two legs, the neck and the tail, cuts the wings off and presses their
stumps onto the back; `flyer.py` gives
it new ones, a rig and the clips. Bats and wyverns are drawn upright and nearly from the front: drawn level, every wyvern got hind legs as well as wings. A mesh that
leans back onto its tail is tipped forward until it stands on its feet, and small scraps that float beside the body are removed.

Griffins, pegasi and dragons take the four-legged way with two steps more. `pluck.py` cuts the wings off before `prep.py`
looks for the legs and presses what is left of them onto the back. `graft.py` hangs new ones from the spine joint between the
shoulders, folds them in the clips on the ground and adds the clips in the air. A mesh with a wing on its rump is refused. In their pose
pictures the tail lies on the middle line, in full view beside the hind legs: a tail hidden behind a wing gets painted a second
time, and TRELLIS mirrors a tail that curves to one side into two. `pluck.py` removes such a twin when it still
happens, mostly on griffins.

Raptors, rexes and ostriches: `stride.py` finds the two legs, the neck, the tail and small arms, and `runner.py` makes the clips.
Both share `two_legs.py` and `biped.py` with the birds.

Dinosaurs on four legs and hydras take the four-legged way with clips of their own (`OWN` in `clips.py`). Where the neck is
longer than the way between the front and hind legs, `fit.py` follows it to the head, and `neck.py` gives it six joints that
share its turns, so that it can coil up and strike. That goes for any animal, so an imported giraffe gets it too.

A crab is an insect with claws at the end of its arms and a gait to the side. A moth's front and hind wing beat as one. Its picture is seen
from the front with the wings up like a butterfly's: turned aside or with flat wings, FLUX drew a fifth wing. It needs eyes, or
FLUX takes the abdomen for the head. TRELLIS adds a fourth pair of legs behind nearly every one.

The head of a character or half-human is a few percent of its mesh, too little for a mouth and eyelids. So `make.py mesh creature
<cutout> <stem> --build naga --heads` builds it once more for a finished mesh, and `mesh character ... --build character --heads` does: FLUX sharpens a close-up of the cutout and TRELLIS builds that. About half of its shapes have eyes
that no paint gets right, so it makes four, each painted twice, and `likeness.py` keeps the one whose face is closest to the
close-up: in tint, and in lights and darks around the eyes and mouth. On half-humans, `portrait.py` lays that over the head the body already
has, gives both the tints of the picture and joins them at the bottom of the neck. The pictures therefore show a bare neck and
hair tied up. A head that doesn't fit is left out. All eight stay beside the mesh in `<stem>-heads`, as pictures and as TRELLIS's own
latents, with the body as it was without them (about 45 MB). `--head-of <stem> --head 5` puts another one on. Test them with `$MESH_MODELS/trellis2/env/bin/python
test/mesh_portrait_test.py`, `mesh_likeness_test.py` and `mesh_character_head_test.py`.

Characters wear hoods, helmets, beards and collars, so theirs has no fixed place to join. `character_head.py` lays the new head
over the old one and finds the cheapest cut through the space around it, where cutting costs more the further the two surfaces are
apart in place and color. It ended up under the collar of an armored man and around the face of a hooded one, whose hood kept its
back. Which of its eight
heads goes on is decided by how much of the face can be found again piece by piece (`missing` in `likeness.py`): black eyes in the
shade of a helmet hardly change the tints. Through long loose hair no such cut hides, and its cost says so: then only the face is new, from the hairline to
the chin, and the skin around it gets its tint. If that costs too much as well, the character keeps the head it had, unless
someone chooses another. FLUX draws the close-up four times and the one most like the original goes on, since now and then one is another person. Glowing eyes, which FLUX mostly draws as plain ones, are put back into it.
The prompt must not name what a character may not have: "keep the beard" gave a woman one, four times out of four.

In the game mesh, a face built from a close-up counts as four times as large when the triangles are shared out (`for_budgets` in `simplify.py`). It gets about three to five times as many, from the same budget.

Centaurs, nagas and arachnes: `waist.py` finds the hands and the shoulders between them, cuts the human off at the
narrowest place below, and closes the cut. The rest is rigged like a horse, a snake or a spider. `human.py` joins the two again
and adds the joints and clips of the human half. A thumb and at least three
separate fingers get three joints each, with the mannequin's names (`digits` in `mitten.py`); other hands close as one. These hands
get four times the triangles, so bent fingers stay round. A mesh whose arms or hair have grown together with the body is refused.
Good fingers start with the picture: over a guide with fists the image model drew four or six, and the mesh made eight of them. The guides now
have open hands. A vision model shown a whole picture always counts five fingers, so `handFaults` in `src/checks.js` shows it each hand enlarged,
and prefers pictures where both are right. If none is, the best one is still built.

`heads.py` runs last, on any of these with a neck: it copies the neck and head with their joints, leans the copies apart until
there is room for all, and lets every head act a little later than the first.

`apart.py` keeps those heads out of each other in every clip, and the arms of a half-human out of its body and legs. It fills any
part of a mesh with balls and turns necks or arms away where the balls meet, smoothly over time, so it needs to know nothing about
the animal. A turn has a limit, or it would become another pose: a very thin gap between two legs can still be too small for an arm.

`stretched` in `rigged.json` is the share of skin edges a clip pulls to over one and a half times their length. Above 1%
the take gets a warning, mostly for Run on bulky bodies. `fox.npz` holds the skeleton, the coarse skin and three clips of
the [Khronos Fox](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Fox): model by PixelMannen (CC0),
rig and animation by tomkranis, glTF conversion by AsoboStudio and scurest
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). What is made from it needs that credit; it is saved with each
creature on four upright legs; the others use none of it.

The form for a new creature shows a grey one of the chosen build. When a build is added, or its shape or clips change, make its
preview again from a finished creature: `node scripts/creature-preview.mjs wolf path/to/rigged.glb`.

## Timing

Measured on an RTX 4090 with the Unreal editor closed, with the weights on WSL's own disk (setup step 6):

- FLUX.2 klein images: about 2 s each, plus 3 minutes to load the model from `/mnt/d`.
- First draft of a prop, loading TRELLIS included: 86 s. Loading from `/mnt/d` adds about 2 minutes.
- Standard prop with TRELLIS still loaded: 77 s per take, so about 4 minutes when all three takes are needed.
- Generation alone, across six test assets: 15 to 20 s for a draft, 25 to 68 s at standard quality.

The 1536 resolution is not offered: it took 2 to 4 times as long and ran out of memory on a dense prop. Dense props
(a chest) can need 20 GB of GPU memory to rebuild; close the editor for those.

## Setup on Windows

Set `meshModels` to a Windows folder with 60 GB free. **Models** on the Generate page then installs everything into it, with
Python (`uv.exe`, `uv-python` and `python`) and Blender, and downloads nothing twice. No WSL, compiler or CUDA toolkit is needed:
the parts of TRELLIS.2, Pixal3D and Kimodo that would have to be compiled come ready-made, built for RTX 40 and 50 cards. They have
only run on an RTX 4090. For a newer version or another card, [build them yourself](windows/README.md). Characters and motion still need step 3 below.

## Setup in WSL (NVIDIA GPU)

1. Pick a models folder on WSL's own disk, for fast imports, and use the `hf` cache in `audioModels` for the
   weights:

   ```sh
   export MESH_MODELS=~/.local/share/asset-gen HF_HOME=/mnt/d/audio-models/hf
   ```

2. Unpack [Blender](https://www.blender.org/download/) 5.x for Linux into `$MESH_MODELS` and link its binary as
   `$MESH_MODELS/blender`.
3. Export `SKM_Manny_Simple` from Unreal (Content Browser, right-click, Export, FBX) to
   `$MESH_MODELS/mannequin/SKM_Manny_Simple.fbx`.
4. Run `mesh/setup.sh`. It builds the image and TRELLIS environments (the TRELLIS extensions compile for a few
   minutes), installs xatlas and CoACD into Blender and renders the mannequin pose.
   If you set this up before December 22, 2026, run the last two commands of `setup.sh` again: they add CoACD and `pose-open.png`.
5. Log in with `hf auth login`, accept the terms of FLUX.2 klein and DINOv3 on Hugging Face, and download the weights. The app never
   does that while generating:

   ```sh
   for model in black-forest-labs/FLUX.2-klein-4B microsoft/TRELLIS.2-4B microsoft/TRELLIS-image-large \
     facebook/dinov3-vitl16-pretrain-lvd1689m ZhengPeng7/BiRefNet; do hf download "$model"; done
   ```
6. Optional: copy the TRELLIS weights to WSL's own disk, in `$MESH_MODELS/trellis2/hf`, laid out like `HF_HOME`
   (`hub/models--microsoft--TRELLIS.2-4B`, `--TRELLIS-image-large`, `--facebook--dinov3-vitl16-pretrain-lvd1689m` and
   `--ZhengPeng7--BiRefNet`, 17 GB). `make.py` uses them from there when the folder exists.
7. Set `meshModels` to the models folder, as a WSL path, in `supplydrop config`. That applies to the Windows app
   too, which runs the pipeline through `wsl.exe`. Set `audioModels` (for the `hf` cache) or `HF_HOME`.

### Other models

Each is optional: a folder in `$MESH_MODELS` with its Python environment in `env` and its files in `model`, or links to them.
**Models** on the Generate page or `supplydrop models install <model>` installs one with `install.py`, which needs `uv` and `git` in WSL and nothing on Windows.
While it is incomplete the folder holds `.installing`. To remove one, delete its folder and restart the app.
After **Change folder** in **Models**, everything here except `env` is a link into the chosen folder, which `$MESH_MODELS/downloads` links to
(`model_files.py`, also for `trellis2/hf`). Delete the model's folder there too.

| Folder | Also needs | Contents |
| --- | --- | --- |
| `flux3` | | [FLUX 3 Klein](https://huggingface.co/black-forest-labs/flux-3-image-klein), diffusers parts only (19 GB) |
| `hidream` | `code`: its repository | HiDream-O1-Image (33 GB) |
| `kimodo` | | On Windows: Kimodo and its text encoder in `hf` (22 GB with Python). In WSL see [motion/README.md](../motion/README.md) |
| `stable-audio` | | Only on Windows: Stable Audio 3 Medium in `hf` (17 GB with Python). In WSL see [audio/README.md](../audio/README.md) |
| `pixal3d` | `code`: its repository, `hf` and `torch`: caches with MoGe-1 and DINOv3 | [Pixal3D](https://huggingface.co/TencentARC/Pixal3D) (23 GB) |

## Licenses

- FLUX 3 Klein: FLUX Kommunity License, accepted on Hugging Face. Read it before publishing what it draws.
- HiDream-O1-Image: MIT.
- Pixal3D: MIT. `pixal.py` uses MoGe-1 (MIT) for the camera instead of MoGe-2, which is non-commercial.
- FLUX.2 [klein] 4B: Apache 2.0.
- TRELLIS.2: MIT. Its DINOv3 weights allow commercial use. TRELLIS's own exporter uses nvdiffrast (NVIDIA,
  non-commercial), so `mesh_trellis.py` writes vertex colors and Blender bakes instead.
- BiRefNet: MIT. TRELLIS's default RMBG-2.0 is non-commercial and is swapped out.
