# Improving generated game assets

Research and local measurements, 25 December 2026, Supplydrop `6d35fa7`. The proposed alternatives below have not been benchmarked in Supplydrop. The target is the existing local Windows workflow on a 24 GB NVIDIA card, with Unreal as the final judge.

**Keep the editable master. Decide what has to work before drawing the asset.** A distant chest can be one convincing surface. A chest the player opens needs a hollow body, fitted lid, hinge, latch, collision and a place for the hand. Asking for a better picture of a closed chest leaves most of that unspecified. Spend the extra work on the parts and views that matter to the game.

The strongest immediate opportunities are checking the exported animation at its actual size, correcting materials without rebuilding the mesh, and comparing the current front/back trick with a model trained on multiple views. The larger experiment is an opening chest that a generated character can use.

## What the shipped examples reveal

The local [showcase](showcase.md) snapshot contained 108 props, 22 characters, 28 creatures, 7 human motions and 42 sounds. All 158 meshes list TRELLIS.2. These are selected examples, so they cannot establish a generation success rate or a winner between models. The showcase also [compresses textures](../scripts/export-showcase.mjs). No private assets were uploaded, new inference run or Unreal project changed for this review.

### The surface can go through the floor even when the feet look fine

I sampled all 366 creature animations in the showcase GLBs. For each baked frame at 24 fps, including the end frame, I evaluated all skinned vertices in world space with Three.js and measured the lowest Y relative to zero.

* **32 clips on 11 creatures** went more than 20 mm below ground at least once. **18 clips** did so on at least three sampled frames. **14 clips** exceeded 50 mm.
* **19 of the 32** stayed under or at the existing 1% stretch warning threshold. Stretch and clearance catch different failures. Across the full set, 52 clips exceeded the stretch threshold.
* Checking the saved `lowest_mm` alone at the same 20 mm threshold would miss **17 of the 32**. [The bake](../mesh/creature/bake.py) scales the skin, joint translations and speed to delivery size. It carries the working-size distance fields through unchanged.

| Clip | Saved low point | Measured low point | Worst frame, zero-based | Frames below −20 mm |
| --- | ---: | ---: | ---: | ---: |
| Red dragon, Rear | −135.4 mm | −496.3 mm | 26 | 17 |
| Red dragon, Swipe | −65.8 mm | −241.8 mm | 8 | 5 |
| Phoenix, Bite | −107.8 mm | −215.6 mm | 7 | 20 |
| Grey wolf, Rear | 0 mm | within 0.1 mm of zero | 4 | 0 |

The 20 mm cutoff is a way to find clips to inspect. A stray vertex, feathers brushing dirt, and a planted foot underground deserve different judgments. Quantization, skin weight limits and import can change the numbers. These are measurements of the distributed GLBs on a flat plane. Unreal collision, foot pressure and perceptual quality remain unverified.

**A specific lead.** On the 7 m dragon, the deepest vertex in Rear is 79% hip and 21% tail by exported weight. Its rest position is roughly 2.1 m behind the hip. The [action solver](../mesh/creature/clips.py) selects the tail using over 60% tail weight. A point with those exported weights escapes that test. Check the same region before export, since weights can change. Freeze the clip and compare a corrected tail mask, local weight repair, then a limited tail bend. A global lift would risk floating the supporting feet. Correcting the recorded units alone moves no vertices.

**First change to test.** Preserve the working-space diagnostics, report the final size separately and measure every frame after the last wing, head or body edit. Split `slip_mm` into actual stance drift and target miss where applicable. [Plant](../mesh/creature/plant.py) measures per-frame travel error while [biped](../mesh/creature/biped.py) can report distance from a requested foot position. Record the worst frame, affected area, duration, body region and depth relative to body size. Recheck the saved GLB and a small set of reloaded Unreal clips. Keep the wolf as a control and resize a single source to half and double size to catch unit regressions.

To reproduce, use the root and web dependencies and a trusted local copy of the showcase library. The [audit](../scripts/creature-floor.mjs) reads GLBs without loading textures and prints one JSON record per clip. It assumes the creature exporter's frame rate and at most four influences, as observed here. The catalog SHA-256 was `d19d0b973035caf5607f78f53748ec7d6dfe221ead01e9f722f078a4533fe661`.

```sh
node scripts/creature-floor.mjs /path/to/library > floor.jsonl
jq -s 'map(select(.lowestMm < -20)) | sort_by(.lowestMm)' floor.jsonl
```

### A convincing thumbnail can hide the wrong material or structure

* **Glass potion.** In the blended primitive, the area-weighted median metallic value was about **0.996** among triangle centers whose base alpha was below 230/255. I sampled the nearest packed blue-channel texel at each UV centroid, applied the glTF metallic factor and weighted by triangle area. This flags glass behaving like a conductor. Trace the same points through the raw grid, the full-size bake and Unreal before blaming the model. Alpha is a useful clue, never proof of material identity. [Epic's material guidance](https://dev.epicgames.com/documentation/en-us/unreal-engine/physically-based-materials-in-unreal-engine) distinguishes pure nonmetals from mixed or weathered surfaces.
* **Iron chain.** Connecting triangles at identical decoded positions left one component with 4,902 positions and another with four. That can serve the requested static coil. A chain that must swing link by link needs separate rigid parts or a spline-driven approximation. The same test on the bird cage found one connected component. An opening cage needs the door and hinge to be identified explicitly.

## Where to spend the quality budget

### 1. Shape and topology

[Today](../mesh/make.py), Standard and High share the standard reconstruction setting. High spends more triangles, and props at 20,000 triangles move from a 192 to a 384 rebuild grid. A dense source, [direct or grid simplification](../mesh/simplify.py), bounded surface refitting, high-resolution material data and [repeatable bakes](../mesh/master.py) already exist. The [local timing notes](../mesh/README.md#timing) report 2–4× the time and an out-of-memory failure at 1536. More triangles cannot reopen fingers fused in the source.

**Compare views first.** [Supplydrop's TRELLIS adapter](../mesh/mesh_trellis.py) alternates the front and back across sampling steps. [Pixal3D here](../mesh/pixal.py) estimates a camera for a single picture, and [installation](../mesh/install.py) explicitly excludes the multi-view weights. [Upstream Pixal3D](https://github.com/TencentARC/Pixal3D#inference) released a separate multi-view pipeline with camera matrices and horizontal field of view. That is the most relevant local challenger.

1. Start with owned meshes rendered from four known cameras and withhold oblique views. Reconstruct from front only, front plus back, and four calibrated views. Include TRELLIS front only, TRELLIS alternating, Pixal single and Pixal multi. Match final triangle and texture budgets. Compare held-out silhouettes, surface distance, thin openings and duplicate features.
2. Repeat on generated pictures. Try [MV-Adapter](https://github.com/huanngzh/MV-Adapter) for consistent additional views or use a first mesh to guide depth and normal renders for repainting. Keep camera framing consistent through cutout. Reject contradictory backs by landmark and silhouette checks. A view rendered from an existing mesh adds no independent geometry evidence. Measure extra view generation cost and failures separately.
3. If calibrated input wins but invented views lose, reserve this route for real turnarounds. Test the released weights and native dependencies on 24 GB before adding a download option. Keep TRELLIS for assets that need [new skins](../src/mesh-master.js), which currently require a TRELLIS master. [Stream3D](https://github.com/kaichen-z/STREAM3D) is a second approach for selecting and weighting informative views when many posed captures exist.

**Then isolate simplification.** Replay the same master through direct and grid paths. Compare the current result with [attribute-aware simplification](https://github.com/zeux/meshoptimizer/blob/master/README.md#simplification) that protects hard edges, openings, material borders and deforming regions. Supply region attributes before simplification. Check the UV and normal bake afterwards. For a visible elbow, compare a fitted template with loops around the bend against both automatic meshes under the same pose. Measure silhouette at game distance, surface strain, pinching and worst close-up. Keep editable quads only where they help authoring or deformation. [QuadLoom](https://aidenzhao.github.io/quadloom-page/) is a recent experiment in planning edge loops. [Meshy T3 Preview](https://www.meshy.ai/blog/meshy-t3-preview) is a hosted native-quad comparison for approved public inputs. Neither has demonstrated a win on this set.

### 2. Textures that hold up under moving light

[The current bake](../mesh/full_color.py) samples the model's spatial grid. [Tone matching](../mesh/tones.py), [front detail recovery](../mesh/reference_detail.py), underside painting and skins already address some color problems. The [four-view review](../src/checks.js) explicitly accepts softness and lack of shine, and separates color notes from acceptance.

* **Fix materials locally.** Let the user select glass, leather, painted iron, bare iron or cloth on the mesh. Propagate the mask across the surface using part boundaries, normals and color, then show it for correction. Preserve authored marks. For the potion, test zero metallic only on confirmed glass while keeping the cork and liquid separate. Compare the current masked, dithered Unreal material with a separate translucent pane for close-ups. Inspect sorting, shadows, overdraw and cost.
* **Recover detail where it is supported.** Reproject de-lit reference detail only where camera alignment, depth and view angle agree. Blend across UV seams in surface space. Fill unseen areas separately. Use decals for exact heraldry and tileable detail normals at a defined real-world scale for grain or weave. Keep direct light and occlusion out of the base color. Preserve the original material maps and masks for rebakes.
* **Review with moving light.** Compare unlit color, neutral clay, normal-only, roughness and metallic views, then rotate a grazing light under two environments at gameplay and close-up distances. Check seams at smaller mip levels. Validate tangent orientation and linear data after [Unreal import](../unreal/import_generated.py), which already flips the normal green channel. Compare the same geometry throughout.

[SUPRA-Tex](https://github.com/Supra-3D/SUPRA-Tex) offers reference-guided texturing of existing meshes and reports a full run on a 24 GB 3090 with offload. Its [model terms](https://github.com/Supra-3D/SUPRA-Tex/blob/main/MODEL_LICENSE) distinguish generated outputs from providing inference in commercial software. [MatLat](https://github.com/KAIST-Visual-AI-Group/MatLat) jointly models color and material properties, with CC BY-NC weights. Treat these as research comparisons subject to their terms. Prefer the mask and relighting experiment first.

### 3. Rigs, gestures and motion

**Humans.** The [production worker](../motion/generate.py) gives Kimodo one sentence and an empty constraint list. [Kimodo](https://github.com/nv-tlabs/kimodo) supports pose keys, hand and foot targets, and paths. Start with timed reach, contact, hold and release cues. Use the prop's handle transform to derive a palm frame, then add authored grip shapes for fingers, solve the elbow and shoulder, and ease corrections outside contact. Preserve variation in posture, gaze and timing. Verify the actual target has separate digits before promising a point or grip. The [local gesture experiments](generative-animation.md#point-then-stop) found that timed prompts alone missed the gesture, while excessive targeting looked theatrical.

Compare two existing character strategies. Keep [freeform skin transfer](../mesh/rig.py) for unusual silhouettes. For a close-up human, try the existing [MetaHuman garment assembly](../mesh/human_assemble.py) on a permitted base with known hands and face. Stress-test clenched hands, elbow bends, overhead reach, crouching and coat clearance. Measure the posed mesh, including joints near UV seams. Verify a reload on the game's existing skeleton. The [previous import experiment](generative-animation.md#5-test-delivery-on-the-skeleton-the-game-already-uses) found a 215.63 mm foot error hidden by importing a fresh skeleton.

**Creatures.** Preserve the [family-specific builds](../mesh/README.md#creatures), especially constructed wings, jaws and planted gaits. Separate joint placement, weighting and motion in experiments. The [terrier comparison](generative-animation.md#without-an-artist-reference-measure-strain-and-contacts-separately) reduced severe stretch without recovering ground clearance. For more individual acting, compare the authored gait with a rights-cleared reference video using [MoCapAnything V2](https://github.com/phongdaot/MocapAnything), which predicts rotations for a supplied skeleton. Start with a horse walk or a bird landing. Keep contact solving and retiming on the actual animal. Judge cadence, weight transfer and recognizability without labels. Check preprocessing and motion data terms separately.

**Transitions.** Extend the existing [motion set review](motion.md#motion-sets) with support-foot phase, root speed and equipment state. Test idle → walk → turn → stop at three speeds on flat ground and a slope. Reserve [Unreal pose warping](https://dev.epicgames.com/documentation/en-us/unreal-engine/pose-warping-in-unreal-engine) for modest terrain, direction and stride adjustments on compatible rigs. Author a new clip when the required contact or body action is missing.

### 4. Articulation and physics

The current [collection planner](../src/asset-plan.js) can describe related parts, and [collection generation](../src/collection.js) can share a picture of the whole. The shared picture cannot guarantee that two rims match. [Static collision](../mesh/collision.py) estimates fill on a 40-cell grid and uses one hull above 70% fill or up to 16 convex parts. A 2 m asset has 5 cm cells. A small handle gap is easy to lose. The [skeletal importer](../unreal/import_generated.py) explicitly disables automatic Physics Asset creation.

**Test one working chest.** Store shared dimensions, wall thickness, clearance, hinge line, opening limit and grip point alongside the approved design. Construct the matching rim, hinge and swept space parametrically. Generate the carving, straps, wear and decorative hardware around them. Keep part transforms, collision proxies and material masks with the master so a skin change cannot silently move the hinge. Try three routes on the same brief.

| Approach | What it buys | What to check |
| --- | --- | --- |
| Constrained template plus generated detail | Exact fit for known families such as doors, drawers and chests | Does the design still look distinctive across styles? |
| [SimArt](https://github.com/ByteDance-Seed/SimArt) on a finished mesh | Part and joint proposals for assets already in the library | Are hidden interiors present, and do the cut surfaces actually close? |
| [PAct](https://github.com/Mobiuslqm/PAct) from a picture | Joint and part generation together | Do axes, gaps and appearance survive conversion to Unreal? |

The research tools can describe links and joints in URDF. Supplydrop would still have to convert coordinates, units, limits and collision into Unreal assets. A gameplay-controlled opening can use a deterministic transform with a hinge limit. Add a simulated constraint when the object must respond to forces.

**Test behavior in a disposable Unreal level.** Sweep a player capsule through an arch, a hand-sized probe through a handle, and the lid through its whole arc. Verify that a closed lid blocks and an open one clears. Drop a crate on each face and check settling, jitter and penetration. Start with editable mass, center of mass, friction and restitution presets. A picture cannot establish whether a crate is full. Use primitives for simple shapes and local decomposition around important openings.

**For living assets**, generate a small [Physics Asset](https://dev.epicgames.com/documentation/en-us/unreal-engine/physics-asset-editor-in-unreal-engine) from fitted bones, starting with torso, head and major limbs. Review collision pairs, joint limits and mass ratios. Test a localized [hit reaction](https://dev.epicgames.com/documentation/en-us/unreal-engine/physics-driven-animation-in-unreal-engine), recovery and a ragdoll drop before adding tail or gear motion. Use a separate low-resolution [Chaos Cloth simulation mesh](https://dev.epicgames.com/documentation/en-us/unreal-engine/panel-cloth-editor-overview) for a cape only after it is distinct from the legs. Keep an animation-only fallback. Profile a crowd alongside a single hero.

Sound can share the same contact events. Trigger a latch click on release, hinge creak during rotation and thud at the stop. The [sound finisher](../audio/finish.py) already trims and levels takes. Check onset timing and repeated playback in context before changing the sound model.

## How to decide what ships

1. **Replay first.** Freeze the dragon, phoenix, wolf, potion, lantern and chest. Correct units independently of any pose change. Compare local contact fixes on the same rigs and glass correction on identical UVs. Reject improvements that float the feet, erase acting or damage nearby materials.
2. **Run a reconstruction comparison.** Use 12 designs, three seeds per route and equal delivery budgets. Include thin geometry, asymmetric locks, glass, hands, loose garments, separate legs and folded wings. Record all failed attempts. Hold out at least one design per family for a repeat after tuning. Pair by design and input, since seeds from different models are not equivalent. Compare views and simplification separately.
3. **Build one interaction end to end.** A character approaches, grasps, opens and releases the chest. Require clearance across the sweep, a plausible handle contact, planted feet and unchanged behavior after reimport. Verify that a new skin preserves the interaction. Repeat on an unseen chest and character before generalizing.
4. **Promote by use case.** Randomize A/B order and hide model names. Show the same turntable, relighting, action and gameplay camera. Record preference or tie, first-pass usable count, repair time, total time including retries, peak VRAM, disk cost, runtime frame cost and licensing or platform blockers. Keep a more expensive route optional until it consistently wins on held-out examples within the target machine's budget.

The most useful product distinction is what the asset has to do. A background prop needs a good silhouette and predictable cost. A hero prop needs close-up materials and controlled topology. An interactive prop needs working parts. A creature needs to move convincingly at the size the game will use.
