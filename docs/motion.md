# Motion: from a character to a playable animation

Motion is an experimental part of Supplydrop. The goal is to let you start with a character, describe what it should do, judge the movement **on that character**, and take the result into a game without replacing your rig.

**In the app:** the Motion tab on the Generate page makes takes from a description, plays them on Manny and saves them to a pack. From there they play on your generated characters in Browse. **Add to project** imports them into your open Unreal project, on its UE5 Manny skeleton. Setup is in [motion/README.md](../motion/README.md).

For the reasoning behind the workflow, see [Generative animation field notes](generative-animation.md). For experiment commands, see [Motion scripts](../scripts/motion/README.md).

## Generate your own motion

**Start with walking and whole-body movement, not hand acting.** Text like “point, then signal stop” is treated as one movement, and fingers don't move. See [what failed](generative-animation.md#point-then-stop).

1. Open **Generate**, then **Motion**. Describe one movement in a single sentence, for example *A tired traveler walks forward slowly with loose arms and a slight stoop.*
2. Choose 2 to 6 seconds and 1 to 4 takes. The model takes one to two minutes to load for the first motion and stays loaded for the next, then it needs about 10 seconds a take, and up to a minute to put them on Manny. The page shows which part it is at, and after your first motion how long each usually takes. Each take appears as soon as it is ready. **Stop** ends the job and keeps those. Turn on **Loop** for a walk or an idle: it keeps the part that repeats best, at least 1.5 seconds, and plays on without a jump.
3. Compare the takes, which play side by side. Drag to look at hands and feet. A note under a take says when it clearly misses the description or a hand sinks into the body. No note doesn't mean it looks good.
4. **Save** the ones you like to a pack, and **Open in Browse** to see one there. It plays on a character, beside everything else that one can do.
5. **Assign** puts an animation into the character's set, the strip at the bottom of its page in Browse. **Fill from…** copies the empty slots from another set or a pack. **Try it** plays the set's clips one after another so you can judge how they fit: it says how far the feet slide at each switch and names clips that will show in a game. **Suggest clips** there plays the likely clips on this character first and leaves out those that go another way than their name says. See [Motion sets](#motion-sets).

## Motion sets

One set is one way of moving, such as “Town guard” or “Wounded”. Several characters can share a set, and a character can switch between sets. No group has to be complete. Games and agents can rely on these role names:

| Group      | Roles                                                               |
| ---------- | ------------------------------------------------------------------- |
| Basics     | Idle, Walk, Run, Stop                                               |
| Directions | Walk back, Walk left, Walk right, Run back, Run left, Run right     |
| Diagonals  | Walk, Run or Crouch with forward left, forward right, back left or back right: Walk forward left |
| Crouch     | Crouch idle, Crouch walk, Crouch back, Crouch left, Crouch right    |
| Air        | Jump, Fall, Land                                                    |
| Reactions  | Hit, Death                                                          |
| Actions    | Any other name, a verb first: Open door, Pick up, Talk              |

- Idles, movement and Fall loop. Stop, Jump, Land, Hit and Death play once.
- Left and right go at the same speed.
- An action starts and ends near the set's Idle, with head, hands and feet within 40 cm. Stop, Land and Hit end there, and Jump, Hit and Death start there.

**Take a set into a game.** Choose **Add this set to** a project in the set's menu, or run `supplydrop fetch --set "Town guard" --project Game --apply`. Clips the project already has stay as they are, so add a set again after changing it. Then `supplydrop sets "Town guard" --project Game` lists the project's animation for each role, which is what an agent needs to wire them up.

Clips from different packs come with their own copy of the mannequin's skeleton. With the project open in Unreal and `characterSkeleton` set in its [`supplydrop.json`](supplydrop-guide.md), adding clips links their skeletons to that one, so your characters can play them. Otherwise open your character's skeleton in Unreal and add the others under **Compatible Skeletons** in the Retarget Manager. Clips on a skeleton with other bones or another rest pose, such as the UE4 mannequin's, aren't linked: retarget those. The m/s beside each clip in the preview is the speed to give the character while it plays.

## Compare gesture experiments

Open [the private comparison on port 4376](http://127.0.0.1:4376/) on the configured host. This is a separate read-only viewer, not a new generator. Press **Play** and watch both clips at normal speed. What happened first, what changed, and which hand did it? Note the clip IDs before checking the methods.

Choose another letter on either side to keep the same frame. **Take 2** changes the performance. **Series 2** tests a different gesture. Scrub to inspect the fingers, hide the hand close-ups or drag to orbit. Report the most convincing clip and any unnatural moment by ID and frame. The viewer does not collect feedback or export files.

[Compare restrained reach on port 4377](http://127.0.0.1:4377/). B is the original, J keeps the elbow bent, and K draws the hand back during the stop. Both takes use the same body motion across versions. Hide the hand views to judge the overall acting first.

[Review posture edits on port 4378](http://127.0.0.1:4378/). Start with K, compare L for less shoulder turn, then switch to M for a closer elbow. Scrub to frame 36 to inspect the point.

[Compare the stance on port 4379](http://127.0.0.1:4379/). L keeps the previous posture. N locks the ankle positions and steadies the hips while keeping the same upper-body action. Try Take 2 to see the clearest difference in knee bend.

[Compare the beckoning gesture on port 4380](http://127.0.0.1:4380/). P and Q use the same beckoning action. Q also uses N’s quieter shoulder turn and steadier stance. The reviewer found the gesture workable and favored Q as a match for the character.

Targeted gesture plans now default to clean posture controls (`quietTurnAxis: "local"`, `rollDamp: 0.75`, `offHandClear: 8`, and `clavicleMaxElev: 14` automatically gated to chest-height wrist targets where every `drop >= 0`), so new generations do not need four separate opt-in flags. Historical `M27`/`M28` plans (`N`, `P`, `Q`) can pass a single `profile: "legacy"` opt-out to replay bit-identically (`"world"`, no clavicle cap, no off-hand clearance, no roll damping). Individual keys still override defaults when needed (`clavicleMaxElev: null`, `rollDamp: 0`, or `offHandClear: 0` to disable), and these controls do not change the private desk UI.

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

- **Project:** the project chosen in Browse. Choose **Notes for…** in its menu in Generate to add an optional world brief, kept in the catalog. Notes never change the Unreal project.
- **Persona:** choose a reusable character from a global list, or None. A performance profile is the movement part of a persona, alongside optional appearance, voice and equipment notes.
- **Request:** describe the asset, action or temporary mood. Inspect and edit what each generator would receive. A request for the character’s weapon should yield a weapon, not a picture of its owner.

For example, a veteran who travels quietly might carry a lined sheath, draw a blade with a muted scrape and signal with a small hand motion. Switch worlds and the sheath might become a padded holster without changing the veteran’s habits. For ambient wind, select no persona. Leave both layers off to use the original request.

A profile describes how a character usually moves, independently of a particular mesh or project. For example, **Cool and collected** favors small shoulder turns, elbows near the body and economical gestures. A character can use the same profile for an idle, a warning and a conversation. A scene can make that character angry without discarding their habitual restraint.

Keep the action and its requirements separate from the profile and the temporary emotion. A note such as “keep the elbow closer” should change just the current take first. Compare with the previous version, revert, or explicitly promote the preference to a new shared profile revision. Existing takes should retain their original settings. The current comparisons are precomputed; there is no profile inventory or live editor yet.

## Check an exported motion in Unreal

Use a disposable project first. The verified path is Unreal Engine 5.9's legacy FBX importer and the full stock skeleton above. Select the existing skeleton, import animation only, and leave mesh, material and texture import off. Expect **one AnimSequence per file**. If Unreal proposes creating a new skeleton or mesh, cancel and check the target and importer.

Save, reopen and inspect the transition on Manny. Check the first supporting foot, the direction of travel and the final position. The test stored root translation with extraction and force lock off. Enabling root motion for a game is a separate decision. We tested pose extraction, not how a gameplay controller moves the character.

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
