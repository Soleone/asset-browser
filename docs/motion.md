# Motion: from a character to a playable animation

Motion is an experimental part of Supplydrop. The goal is to let you start with a character, describe what it should do, judge the movement **on that character**, and take the result into a game without replacing your rig.

**Available in the opt-in local workspace:** prompt-to-motion generation, fitting to full Unreal Manny, take comparison, saved reviews and animation-only FBX export. The standard app and public demo do not start the worker. A general animation library and creature fitting are still planned.

For the reasoning behind the workflow, see [Generative animation field notes](generative-animation.md). For experiment commands, see [Motion scripts](../scripts/motion/README.md).

## Generate your own motion

**Start with unarmed locomotion, not hand acting.** The workspace accepts text like “point, then signal stop” but treats it as one movement. It does not animate individual fingers on Manny, and its walking corrections can straighten an intentionally bent wrist. In four saved takes the original motion already lacked the finger change, so turning off walking corrections alone would not fix it. See [what failed](generative-animation.md#point-then-stop).

On the configured WSL machine run `node scripts/motion/preview.mjs --workspace` from the repo root. Open [Motion on port 4375](http://127.0.0.1:4375/). This private evaluation build reads two character entries from the local catalog without writing to it. It needs the existing model cache, Blender, Kimodo environment, licensed Manny fixtures, web dependencies and D: workspace described in the [script guide](../scripts/motion/README.md). Nothing downloads automatically.

1. Choose **Generate motion** on full `SKM_Manny`. The Simple rig is shown but unsupported. Alternatively, in Browse started with `vp dev --mode motion` from `web/`, open the exact full Manny asset and choose **Generate motion**. The separate workspace server must already be running.
2. Describe one unarmed movement in a single sentence, for example *A tired traveler walks forward slowly with loose arms and a slight stoop.* Choose 2–6 whole seconds, 1–4 takes and a seed. Keep the batch size as well as the seed to replay a recipe. Confirm local evaluation rights and submit.
3. Watch the stages: local checks, generation, fitting and contact checks, then previews and FBX. A cold start can take several minutes. **Cancel generation** stops the job. If the GPU is occupied by another compute workload or game, retry later. Normal browser playback is fine.
4. Compare the takes. Switching keeps the same percentage, not necessarily the same footfall. Orbit to inspect hands, play in Travel to spot sliding and try Stationary to inspect posture. The report flags estimated floor depth, hand intersections and arm corrections. Negative floor height means part of the sampled body went below the ground. A low collision count is not visual approval.
5. **Keep take** makes that draft eligible for export. **Discard take** hides a draft from review; source files remain on disk. Kept takes cannot be discarded here. Use **All takes** to reopen recent jobs after a restart. The list is local to this workspace, not a catalog import.
6. Check the intended skeleton and confirm permission for the export. **Export Take … as FBX** writes a new file under `D:\Supplydrop\Motion\runs\M18\exports`. This always includes root travel. No Unreal project is opened or changed. See [Unreal checks](#check-the-result-in-unreal) below.

The seed 92 traveler was generated through the workspace. The seed 83 guard was generated with the same worker from the command line and added for comparison. These are review examples, not guaranteed prompt matches. A four-second, 30 Hz batch has 120 samples: the last key is at 3.97 s.

## Compare gesture experiments

Open [the private comparison on port 4376](http://127.0.0.1:4376/) on the configured host. This is a separate read-only viewer, not a new generator. Press **Play** and watch both clips at normal speed. What happened first, what changed, and which hand did it? Note the clip IDs before checking the methods.

Choose another letter on either side to keep the same frame. **Take 2** changes the performance. **Series 2** tests a different gesture. Scrub to inspect the fingers, hide the hand close-ups or drag to orbit. Report the most convincing clip and any unnatural moment by ID and frame. The viewer does not collect feedback or export files.

[Compare restrained reach on port 4377](http://127.0.0.1:4377/). B is the original, J keeps the elbow bent, and K draws the hand back during the stop. Both takes use the same body motion across versions. Hide the hand views to judge the overall acting first.

[Review posture edits on port 4378](http://127.0.0.1:4378/). Start with K, compare L for less shoulder turn, then switch to M for a closer elbow. Scrub to frame 36 to inspect the point.

[Compare the stance on port 4379](http://127.0.0.1:4379/). L keeps the previous posture. N locks the ankle positions and steadies the hips while keeping the same upper-body action. Try Take 2 to see the clearest difference in knee bend.

[Compare the beckoning gesture on port 4380](http://127.0.0.1:4380/). P and Q use the same beckoning action. Q also uses N’s quieter shoulder turn and steadier stance. The reviewer found the gesture workable and favored Q as a match for the character.

Two opt-in posture controls are now available for targeted gesture plans: `quietTurnAxis: "local"` twists around the spine’s own vertical axis instead of world up (removing the lateral lean that appeared when a forward-pitched torso turned), and `clavicleMaxElev: 14` softly caps excessive upward clavicle elevation above rest before arm targeting (preserving downward depression and protraction). A third opt-in control, `offHandClear` (degrees, 0–30; tested at `6` and `8`), swings the resting non-acting arm outward from the shoulder to clear thigh and holster overlaps. A fourth opt-in control, `rollDamp` (`0–1`; tested at `0.5`, `0.75`, and `1.0`), scales down each spine, neck, and head bone’s original world lateral roll toward upright while preserving forward/backward pitch and leaving arm targeting intact. Existing plans (`N`, `P`, `Q`) keep their original defaults (`"world"`, no clavicle cap, no off-hand clearance, no roll damping) so historical replays stay identical. These controls are intended for chest-height conversational gestures rather than overhead reaches, and do not change the private desk UI.

Locked feet are not necessarily flat. In N and Q the heels sit about 0.5–0.7 mm above the plane, but the lowest points in the front thirds of the shoes are 15.8–17.0 mm up. Most of the difference comes from retaining the opening foot orientation, about 5.5° toe-up relative to rest. The mesh shows clearance, not weight distribution.

Two other limits matter when inspecting these takes. The recorded hand intersections in N, P and Q are against the thighs during the opening movement, not during the held gestures. The right hand clears by frame 6 and the left by frame 20, counting from zero. This check does not cover finger self-contact.

The original comparison viewer also uses four skin weights per vertex. These clips contain up to eight. Replaying the viewer’s skinning math against Blender found surface differences up to 19.8 mm, mostly around the upper arm, despite close joint agreement. Retaining the additional weights in a separate CPU check reduced the worst difference below 0.0013 mm. The hand-intersection frame ranges were unchanged. This is a surface comparison, not a measurement of visible pixel error or Unreal delivery.

### Offline direction experiments

The editor below and the experimental director are separate. The director checks the full request before proposing an existing right-handed gesture. It can also omit conflicting notes, for example the Veteran’s muted handling when the request specifies a loud draw. It records what it omitted. These are limited English rules, not a model, and they don’t run a generator. The [technical notes](generative-animation.md) explain the limits.

For example, imagine the same sentry’s sheathed knife at a coastal fortress and an orbital station. The blade and sheath change from blackened steel and leather to alloy and sealed polymer. The padding at the sheath mouth stays because the sentry dislikes rattles. Drawing the blade still sounds muted, but the room reflections change. A request for a deliberately noisy draw changes this take, not the sentry. These are [handwritten test cases](../scripts/motion/director/scenarios.mjs), not generated assets.

**What actually changes the motion?** An acting note such as “lift the hand higher” is still text. It does not change a wrist key. The offline comparison now lists the fixed action, assumed hand and stance, optional posture and text-only cue separately. Selecting a different world does not silently edit animation curves.

### Projects and Personas (private local generation)

[Generate characters](http://127.0.0.1:4382/generate/character) or [props](http://127.0.0.1:4382/generate/prop). Open the sentry comparison inline to see two personas with the same request, world, pose reference and seed. Click images to inspect, zoom and pan. Escape closes the viewer. Switching projects keeps your persona. The two most recent results for that medium appear together. Change the seed for another variation, or keep it fixed to compare notes.

**Optional direction help:** Open Creative direction → Suggest with Pi or Claude. Review the displayed prompt. Only the named Send button asks that CLI's configured provider for a cue specific to the current medium. This can send text off-machine and use account quota. Choose Use once to edit the proposed wording, or discard it. Generation remains a separate local action.

**Image model** and **Mesh model** reflect supported models enabled in Settings. **GPT Image** uses Codex with ChatGPT sign-in, never an API key. Review the outgoing text and explicitly send it to OpenAI. No image, mannequin or other file is attached. Plan limits apply. Only local reconstruction uses the mesh seed for this option. The desk remembers the last choices. Compare different mesh models at the same seed on an existing reference. Historical results retain their model labels. The desk excludes gated models, and shows the single supported model for Motion or Sound. If the Windows catalog has pending changes, close it and refresh before generating.

**Generate 3D mesh** draws the image and then builds the textured draft. Choose **Reference image only** to stop after drawing. Use **Build another mesh** with a different mesh seed to reinterpret the same image without changing the original or losing earlier meshes. Drag to orbit, right-drag to pan, scroll to zoom and choose Reset view to recenter. [Try the spyglass and Recruit](http://127.0.0.1:4382/generate/examples) without starting a job. New builds and both examples use baked PBR maps and local studio lighting. Earlier vertex-color results are not overwritten. The camera pivots around the model; for walking clips it follows the hips horizontally without changing the animation. These are inspection previews, not finished game meshes.

Sound makes a four-second WAV. Motion makes a three-second body animation on full Manny, not a procedural hand gesture. Models run locally, one job at a time. Loading can take several minutes. Expand **Creative direction** to exclude either layer or edit the wording for one request. A medium-specific note replaces that brief’s general text; this is a simple rule, not AI interpretation.

**New Character meshes** also attempt an automatic full Manny fit. Use a standing humanoid facing forward, arms apart, feet visible and separated. The preview opens on Point → Stop. Choose Beckon, switch takes, pause and scrub, or switch to Original Manny at the same frame. **Static mesh** shows the unrigged surface. Each mesh version keeps its own result. If the fit fails, try a different reconstruction from the same reference. Older meshes aren’t modified. [Compare the Recruit, Courier and Dockworker](http://127.0.0.1:4382/generate/examples/courier) on the same frame. The Courier has no skin weights on the three right index finger bones. The viewer warns about this specific failure. No warning does not mean a gesture is readable.

This is a stationary gesture preview, not a general-purpose walking rig or an Unreal export. Check the hands, knees and shoulders yourself. A completed fit can still distort fused fingers, loose clothes or unusual proportions.

To try a correction, edit **Effective request** and compare it with **Before your edit**. **Generate** uses the exception for that request only. To reuse a habit, choose **Update The Veteran…** on that result and write just the habit, for example “keeping elbows low”. Confirming changes that persona’s Motion note across projects, not its Sound or Prop notes. You can update the project instead for a world-specific preference.

Browser history keeps the original wording and applied revisions even after a persona changes or is deleted. Older text-only saves remain separate. Clearing site storage removes the library and history, not the worker requests, logs or results on D: under `Supplydrop/Motion/runs/M80/assets`. No catalog, pack or Unreal destination is changed.

- **Project:** add an optional world brief to the current project. Its technical settings and the destination for Add to stay separate from creative direction.
- **Persona:** choose a reusable character from a global list, or None. A performance profile is the movement part of a persona, alongside optional appearance, voice and equipment notes.
- **Request:** describe the asset, action or temporary mood. Inspect and edit what each generator would receive. A request for the character’s weapon should yield a weapon, not a picture of its owner.

For example, a veteran who travels quietly might carry a lined sheath, draw a blade with a muted scrape and signal with a small hand motion. Switch worlds and the sheath might become a padded holster without changing the veteran’s habits. For ambient wind, select no persona. Leave both layers off to use the original request.

A profile describes how a character usually moves, independently of a particular mesh or project. For example, **Cool and collected** favors small shoulder turns, elbows near the body and economical gestures. A character can use the same profile for an idle, a warning and a conversation. A scene can make that character angry without discarding their habitual restraint.

Keep the action and its requirements separate from the profile and the temporary emotion. A note such as “keep the elbow closer” should change just the current take first. Compare with the previous version, revert, or explicitly promote the preference to a new shared profile revision. Existing takes should retain their original settings. The current comparisons are precomputed; there is no profile inventory or live editor yet.

## Try the earlier fixed comparison

This is a developer preview, not a public demo. It requires the existing web dependencies and locally licensed test files. A fresh checkout alone will **not** run it. No models, characters or animations are included in the repository.

From the repository root on the configured WSL machine:

```sh
node scripts/motion/preview.mjs
```

Open [the local preview](http://127.0.0.1:4374/). Stop the server with Ctrl+C. It builds the viewer in memory without changing the installed app, catalog or Unreal project.

1. **Play Take 17.** Watch the shift from a tired idle into the first step. The clip stops at the end. Replay starts from the beginning.
2. **Pause near the first step and switch to Take 41.** The slider keeps the same percentage of each clip, not the same frame or a guaranteed matching footfall. At 65%, for example, you see 3.12 s versus 3.23 s. Drag to orbit and check the hands from the side.
3. **Compare Travel and Stationary.** Travel follows Manny as the ground passes underneath. Stationary cancels horizontal travel in the viewer, which makes posture easier to compare. Use Travel to judge whether a planted foot slides. Neither mode changes the file.
4. **Check the target.** The default is the local full `SKM_Manny` test character on `SK_Mannequin`. Under **Check another skeleton**, select your `SK_Mannequin.uasset`. The browser compares the file's hash locally. It does not open your project or apply the animation to a different mesh.
5. **Export only the take you want.** Confirm you have permission for local evaluation. Choose **Export Take 17 as FBX** or **Export Take 41 as FBX**. Each click writes a new timestamped file under `D:\Supplydrop\Motion\runs\M14\exports`. The confirmation shows the filename.

The result is a **one-shot transition with root travel**, not a looping walk or an in-place animation. Take 17 lasts 4.80 s and ends about 7.32 m forward; Take 41 lasts 4.97 s and ends about 5.14 m forward, measured in the tested actor orientation. Choose for stride and travel as well as appearance.

### Check the result in Unreal

Use a disposable project first. The verified path is Unreal Engine 5.9's legacy FBX importer and the full stock skeleton above. Select the existing skeleton, import animation only, and leave mesh, material and texture import off. Expect **one AnimSequence per file**. If Unreal proposes creating a new skeleton or mesh, cancel and check the target and importer.

Save, reopen and inspect the transition on Manny. Check the first supporting foot, the direction of travel and the final position. The test stored root translation with extraction and force lock off. Enabling root motion for a game is a separate decision. We tested pose extraction, not how a gameplay controller moves the character.

### If something is unavailable

| Symptom | What to check |
| --- | --- |
| Server stops before opening | The launcher verifies the exact `M07/cm` preview GLBs, `M12/clips` FBXs and `M12/clips/Proof` skeleton under `/mnt/d/Supplydrop/Motion/runs`. Missing or changed files stop startup. Do not substitute the earlier M12 exports. |
| Unsupported skeleton | A different revision can have the same name. Only identical bytes pass today. **Use verified target** returns to the test fixture; it does not certify your file. |
| Export disabled | Wait for both takes to load, check the target and review the rights statement. If you lack permission, do not export. |
| Export failed | Check the local server and D: write access. The file is written on the server machine, not to browser Downloads. |

## Where the workflow is going

The first workflow now runs on one target. The reviewer judged the point followed by a stop usable after several directed revisions. A second action showed promise on the same bodies. The next question is whether those character preferences also help when directing other kinds of assets. In offline tests, better wording and timed instructions alone failed. Explicit finger poses plus arm and palm targeting met the geometric checks on both takes and a second gesture. The first targeted version looked theatrical. A quieter shoulder turn and a steadier stance made the difference in review. For a stop followed by a fist, the reviewer preferred finger poses alone and still found the fist unnatural. These controls are experimental and not in the generation workspace. The remaining workflows are design goals.

### 1. Animate a character you already have

Select a compatible character in Browse and ask for something like *“A tired guard straightens up, hesitates, then walks cautiously down a corridor.”* Choose duration, seed and number of variations. Before spending GPU time, Motion should explain whether it can use this character and whether the local model is ready.

Generation should show progress and allow cancellation. Each take should keep the original motion and recipe alongside the version fitted to your character. Compare takes at the same point, inspect flagged foot or hand problems, keep a favorite and discard the rest. Come back tomorrow, reopen that take and export it without generating it again.

The current scope is unarmed locomotion on the verified Manny target. Supporting other characters requires checking their rest pose, bind and engine playback, not just matching a skeleton name.

### 2. Bring a generated mesh to life

Start with a generated wolf, choose a canine skeleton family, inspect the joint placement and adjust the fit. Try the same known idle, walk and run before asking for new movement. If the elbow bends in the wrong place, fix the joint. If the belly follows the paw, fix the weights. If a short-legged animal sinks into the floor, adapt the stride and contacts.

Save the rigged body separately from the motion set. The value is being able to reuse a good set on the next creature without pretending all bodies have identical proportions.

### 3. Build a coherent motion set

Start with clips you have permission to use. Audition **idle → walk → run → stop** as a sequence. Find the missing action or awkward transition, then generate or repair just that piece. A guard carrying a heavy shield should not suddenly swing both arms freely because a technically compatible run was available.

A kept take should remember its source, usage restrictions, skeleton, generation settings, corrections, root policy and checks. That makes it possible to distinguish an imported reference from a generated variation, compare styles and recover the original after an unsuccessful edit.

The intended order is real generation first, then a persistent motion library, then guided creature fitting. More advanced work includes contact and loop repair, constrained actions, video capture and searching by movement rather than filenames. None of these require sending a private library to a hosted service.
