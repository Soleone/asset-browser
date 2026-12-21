# Generative animation field notes

A practical question for anyone turning generated motion into game assets: **where did the movement first go wrong?** A bad wrist can come from a rest-pose mismatch. A bad swing can be missing from the source altogether. A foot that looks fine in Blender can move 22 cm on import. Each calls for a different fix.

These notes draw on small local experiments with editable skeletal motion, Blender 5.3.1 and Unreal Engine 5.9. They are not a ranking of the field. The experiment IDs identify our trials; links point to the methods and upstream sources. Private characters, model weights and generated clips are not distributed here. For the working prototype, see the [Motion guide](motion.md).

## Start with the cheapest test that could rule out a result

| What you see | Isolate first | What to try before regenerating |
| --- | --- | --- |
| A hammer swing looks like an elbow jab | Wrist and weapon paths on the **source** rig | Check lift, grip spacing, impact position and velocity. If the action is absent, change the source. |
| The action reads correctly but wrists twist | Source and target rest orientations | Compare palm frames, not just forearm directions. |
| An elbow bends in the wrong place | Joint positions on the unposed mesh | Fit the skeleton before predicting weights. |
| A moving leg pulls the belly along | Vertex influences under a known pose | Transfer or repair weights with the skeleton and clip held fixed. |
| Several weighting methods sink equally far into the floor | World-space paw trajectory and leg reach | Adapt the clip to the new proportions. |
| Only the engine version drifts | Units, local bone axes, bind pose and importer | Compare after reload on the actual target, not on a newly imported skeleton. |
| Two good clips look wrong together | Support foot, speed, posture and equipment | Choose a compatible phase or different neighbor before increasing blend time. |

Keep an editable artifact at each boundary: native motion and contact labels, target rig and bind pose, fitted animation, export, then reloaded engine poses. A rendered video is useful for review but cannot tell you which transform changed.

## 1. Separate action quality from retargeting quality

**M07.** We generated six four-second clips locally with [Kimodo-SOMA-RP-v1.2](https://huggingface.co/nvidia/Kimodo-SOMA-RP-v1.2): two seeds each for idle, walking and a two-handed hammer swing. We preserved the native arrays and exported standard T-pose BVH for editing. Two visually similar failures had different causes.

- **Broken wrists were repairable.** A forearm direction does not define palm roll. We used the wrist-to-middle-knuckle direction and the span across the knuckles to align the terminal hand. Median bend fell from 48–57° to 3.9–13.9° across the measured locomotion clips. Additional arm clearance helped avoid body intersections. The offsets were tuned to Manny, not universal constants.
- **The overhead strikes were missing.** Neither wrist moved vertically more than about 15 cm in either source take. Fixing palm orientation could not create a wind-up. One corrected attack still showed hand/body intersections in 107 of 120 frames. We rejected both.

**M16–M17.** A fresh prompt for a cautious guard exposed the limit of that fix. Both takes folded the forearms across the torso. Increasing sideways clearance from 5° to 14° still left hand/body intersections in every frame. Rotating the arms forward by 36° and 24° respectively, with wrist bend limited to 18°, eliminated those sampled overlaps. A change that large can alter the acting. Keep the original and review the gesture, not just the collision count.

**M15.** For the next trial we defined the weapon path first, fixed two grip points 18 cm apart and required an overhead lift and a descending hit at a known target. The first path passed those tests but still put the handle into the body. Moving the rear grip forward 5 cm and shortening the handle while preserving impact resolved the sampled collisions. The grip points peaked at 1.82 and 1.99 m.

That demonstrates reach, not convincing combat. The torso was fixed, knuckles stood in for closed hands, and the test did not establish balance, weapon/arm clearance or impact response. A next test should include weight shift, finger closure and recovery before spending time on presentation.

Methods: [retarget and measure](../scripts/motion/manny.py) · [constrained strike](../scripts/motion/hammer.py) · [Kimodo source revision](https://github.com/nv-tlabs/kimodo/tree/e1c219c99b4b94ba48be1fb6a1cbc64ecee4c954)

### Point, then stop

A user asked for a single finger pointing forward, followed by an open palm facing the opponent on the same hand. The result was unreadable to them. Two three-second prompt variants produced four takes. Inspecting the data revealed three distinct problems:

- **Representation.** Kimodo SOMA RP v1.2 predicts on 30 joints and expands to 77 for export. In both takes of the explicit one-finger prompt the native index joints had no changing local rotations. An exported finger bone is not evidence of independent control. Our Manny mapping also stops at the hand.
- **Timing.** Kimodo supports multiple timed prompts, but our worker sends one sentence. “Then” is a hint, not a scheduled transition. This failure does not establish that timed generation fails.
- **Retargeting.** In the first take the native right hand bent about 63° relative to the forearm at frame 20 (zero-based). Our walking correction targets at most 18° of bend. It can erase the very cue we need. Bend alone cannot tell us whether the palm faces the opponent.

**M19: isolate one correction at a time.** Across all four raw takes the right arm reached forward, but finger curl changed by less than 0.002° and neither palm ever faced within 30° of the target. No take held a distinct point or stop for nine frames. In the explicit prompt's first take, the closest right palm came to facing the opponent was 39.5° off in the source, 37.4° on neutral Manny, 59.7° with wrist limiting alone, 34.9° with arm clearance alone and 57.1° with both. These are best frames, not sustained holds. On the second take the arm adjustment reduced sampled overlap from 90 to 15 frames but redirected the reach during the main hold. Removing all repairs would bring the intersections back without restoring the gesture.

[Reimporting the staged files](../scripts/motion/README.md#m19-offline-gesture-diagnostics-not-a-workspace-mode) in Blender reproduced 40 landmarks including finger joints within 0.031 mm. The loss was upstream of export. Test wording separately from timing; supply missing finger controls explicitly. A pointing index direction by itself also occurs when all fingers extend together. Score the other fingers, then judge the action without captions. These thresholds are diagnostic proxies, not artist approval.

**M20–22: change one thing at a time.** A physical rewrite held the arm forward longer on both takes. Splitting those same words into two 1.5 s instructions improved the closest palm direction in the second half, but still missed by 62° and 70°. Neither approach produced the finger change. On the same two rewritten body takes, authored digit poses achieved a pointing shape but not a stop. Adding a two-bone arm solve and palm orientation produced both ordered holds on both takes. The same controls met geometric thresholds for a left-hand stop then fist on two new takes without per-take tuning.

That last step **authored** the upper limb performance; the model supplied the surrounding body movement. It did not infer the action plan. Fixed holds can look rigid, thumb contact is unverified, and hand/body intersections remain. [Reproduce the comparison](../scripts/motion/README.md#m22-controlled-gesture-benchmark) before treating it as evidence of natural acting.

**Human review (M24).** The reviewer recognized the requested point and stop only with arm and palm targeting, but found the performance theatrical. For the alternate gesture, the reviewer recognized a stop followed by an unnatural fist and preferred finger poses alone, even though that version missed the stop threshold. Keep arm targeting optional and judge the acting separately from the joint angles.

**Expanding the brief (M25).** Translate “less theatrical” into something testable: keep the elbow bent, draw the hand back while opening it, then let it settle. On the same bodies this lowered peak wrist bend from 73° to 57° without losing either gesture hold. These were manually specified wrist targets, not a result of feeding the generator more adjectives. Whether the acting improves is a separate question.

**Posture (M26).** Shortening a reach relative to the shoulder does not stop the shoulder moving forward. At frame 36 the shoulder itself had advanced 28–34 cm. Reducing the change in shoulder-line yaw brought this to 12–13 cm. A second pass brought the elbow closer. Both kept the gesture holds, but hand overlap flags increased by three frames on each take. Judge the whole body before carrying this style to other actions.

**Stance (M27).** Both quieter shoulder passes looked better to the reviewer, with little perceived difference between elbow settings. The next note was apparent toe loading. Joint positions cannot tell you foot pressure. The right ankle barely rose, but the right knee bent up to 26°. The reviewer judged the revised point and stop usable after we leveled the pelvis and planted the feet while preserving the upper-body performance. This validates the result for one familiar action, not a general character style. Test the posture on a different action before promoting it to a default.

**Testing reuse (M28).** On the same two source performances, P and Q both used two palm-up beckoning curls. Q alone carried over N’s shoulder and stance settings. The reviewer found the gesture workable and thought Q felt like the established character. That supports testing a [shared persona](motion.md#projects-and-personas-planned), not imposing a fixed stance on every action. Keep character habits separate from action-specific hand poses, timings and rig measurements. This was not a new actor, a blind recognition test or automatic prompt interpretation.

**General descriptions are not worker prompts (M43–45).** Removing the prewritten medium notes changed the result. Literal copying and the keyword filter gave the same outcome in 26 local cases. Both rejected all nine context-bearing motions because appending multi-sentence biographies violated the one-sentence limit. Both put the soldier into the description of an empty corridor. Handwriting concrete cues cleared the format checks, but those checks could not tell whether a suggested performance was actually supported. Preserve the story, derive a separate short cue, and review what the controls can deliver.

**A simpler comparison (M47).** Seventeen reusable notes across the same five world and character records made all nine motion requests fit the sentence limit. They still gave a panicking soldier compact gestures and added handling to an empty room. For five exceptions, leaving out the irrelevant notes was enough. A sixth needed a decision: a character whose right arm is immobilized cannot safely perform the requested right-hand gesture. Do not resolve a physical conflict by silently dropping the note.

**Keep direction with the take (M48).** In an isolated mesh draft, picking the older image restored its prompt but the editable draft still had the newer style and source. Two different worlds could even produce the same exact wording. A future integration must capture the image’s own style and approved direction at creation and use its ID when tracing a pick. Keep the next request editable. Don’t infer missing history from text or current selection.

**When to capture (M50–51).** In a disposable draft-store experiment, changing the form while the painter was waiting left all 12 synthetic pictures with the right history when each image recorded its own starting settings. Looking at the latest form would have assigned the wrong world. Interrupting the write before the metadata rename exposed no partial takes, but left 12 unreferenced files. Atomic metadata replacement is not a transaction over those files. This is not implemented in production.

**Edits after completion (M52–53).** The mesh queue blocked edits during generation. The mismatch was reproducible later: draw in Ink, edit the next request to Gouache, repick the old finish and save. The pack recorded Gouache for both a prop and a character. In a temporary copy, a separate drawing record preserved Ink without changing either filename. An older image could supply its prompt but not its original style. Keep missing facts unknown, and decide what can leave private history before putting any removed wording in a shared pack.

**Saved does not mean private (M54).** In a scratch pack, the experimental sound cue and project ID were absent from the job list but searchable in the catalog. Adding the original mesh wording to a receipt made that wording searchable too. Removing those fields and rescanning unchanged media left the old values in the index until explicit reindexing. Treat pack JSON as visible asset data, not a private correction history. This test used synthetic markers and fake workers, not the live catalog.

An offline copy test (M60) also found that removing only the direction field left the original prompt and style searchable. Discarding the whole receipt made a generated character look like a static mesh to the scanner. A neutral title is not an original prompt. A future sharing workflow needs to preserve asset type independently and inspect the actual files: a synthetic GLB note or WAV comment survived even when catalog search found nothing.

**Rebuilding from an older image (M81).** In the private local desk the reconstruction request contains only the job type and parent image ID. The worker takes kind and seed from the original job, checks the saved PNG against its paint receipt, and writes a private copy and parent hash before cutting it out. A colored surface preview can show whether the silhouette and costume survive rotation. It cannot establish rig compatibility, material fidelity, game scale or animation quality.

**What survives a derivative?** In isolated Prop and Character saves, a skin of a skin kept the original family ID, prompt and style, but not the immediate parent’s ID. The fake painter received the new material instruction, not that inherited style. Supplied PNGs retained their embedded comments in the copied reference. Changing the delivery or removing the private master did not erase receipt metadata or the copied reference. Family membership, the exact input and the words safe to share are three separate questions.

**Can a reader match the knife to its sound?** The [local text comparison](../scripts/motion/director/blind-review.md) hides the expected pairs across five groups, including the two gestures. In a negative control, 18 sets of swapped or repeated cues passed every structural check. The review fingerprint changed for all 42 altered row instances, but that only detects a change. It cannot tell whether the new sound fits the knife. These are handwritten examples, not model results or human judgments.

**Replay the approved wording (M42).** Test the worker boundary, not just the editor’s preview. A fake worker that rejected only the exact word `fail` revealed that validation silently trimmed `  fail  `. The internal sound adapter now preserves directed text separately from the display name. A saved retry keeps its own medium, original request, exact worker wording and source revisions. This proves what was sent to a test worker, not what a model understood.

**Transfer check (M38).** Passing the 26 examples used for development hid substantial weaknesses. The frozen rules recognized just 2 of 8 fresh paraphrases. They withheld controls for all 8 incompatible direct requests, but incorrectly suggested a stationary beckon for 5 of 8 conflicting background notes, including a seated character and an injured arm. Only 5 of 14 cross-media examples kept the intended combination of notes. These are deliberately difficult probes, not population accuracy. No plan was executed. Keep motion eligibility separate from language interpretation.

**Recipe replay (M36).** For a small vocabulary, matching the *whole request* matters. “Beckon someone closer” can propose the existing two-curl action, but “walk forward while beckoning” must not inherit its foot locks. The offline matcher reproduced the N, P and Q plan fields exactly, not new motion. It assumes three seconds at 30 Hz, full Manny, right hand and a stationary actor. A profile must match the selected persona ID and revision. Those are proposed defaults to inspect, not facts inferred from the character’s description.

**Reusable direction (M32–34).** Keep a correction on one request until the user explicitly extracts a reusable habit. A quiet shoulder turn may transfer; planted feet can contradict walking. In an audio check, a world note about a magnetic latch inserted a new event into plain airlock ambience. Describing the station’s acoustics instead kept the event up to the request. The [local editor](motion.md#projects-and-personas-planned) tests this distinction using text, not live models. Offline tests cover a fake sound worker, mesh draft fixtures and motion sentence limits, not the quality of generated assets.

**Model selection (M23).** Check the released interface, not just the paper. [HandPrior's preview](https://github.com/AIGAnimation/HandPrior/releases/tag/preview) lists single-hand editing and semantic panel controls as unfinished. [ContextHands](https://arxiv.org/abs/2611.34027) describes timed per-hand conditioning, but we did not establish a licensed runnable checkpoint. Neither was installed or benchmarked. For now, [compare the actual takes](motion.md#compare-gesture-experiments) without method labels. Record whether the viewer already knows the prompt.

## 2. Ask three different questions about a creature rig

1. **Placement:** are the pivots in plausible anatomical locations for this body?
2. **Skinning:** when a pivot rotates, which vertices follow it, and by how much?
3. **Motion adaptation:** can these limb lengths and proportions perform the source action while satisfying contacts?

A skinning benchmark with perfect joints answers only the second question. A body modeled around known joints does not test independent fitting. We ran both easier controls before trying a body designed without the rig.

### With an artist reference: measure deformation error

**M04–M05.** On the [Khronos Fox](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Fox), we hid artist weights and animation from the solvers. We retained the indexed mesh, hierarchy and bind pose, normalized to at most four influences per vertex and evaluated the same held-out walk. The clean control reproduced the reference; a deliberately damaged control gave 12.834% error.

For each vertex at each sampled pose, measure the distance to the artist-deformed vertex and divide by the rest mesh's bounding-box diagonal. The table reports the 95th percentile. Smaller is closer to the reference, not necessarily more attractive.

| Method on the same 24-joint Fox | Walk error, p95 | Severely stretched edges | Peak paw deviation |
| --- | ---: | ---: | ---: |
| Blender automatic weights | 6.868% | 111 | 0.30 mm |
| UniRig | 1.932% | 118 | 3.11 mm |
| SkinTokens | 1.124% | 24 | 0.68 mm |
| Sol 6.2 medium, custom solver | 1.208% | 52 | 0.22 mm |
| Sol 6.2 high, custom solver | 0.866% | 16 | 0.78 mm |
| Astra 6.3 medium, custom solver | 1.415% | 62 | 0.86 mm |

A severe edge grew by **both** more than 50% and more than 2 cm in at least one frame. Count each edge once. The absolute threshold is scale-dependent: reconsider it for a mouse or a giant. Compare counts only on the same topology.

The agents wrote anatomy-specific weighting code, not weights from a trained skinning model. Each got one independent attempt and one correction under the same budget. The best custom solver also did well on Run, but did not win every contact measure. One low-poly animal, one trial per setting and repeated scoring of stored predictions cannot establish a universal winner. A useful next test would freeze those solvers and evaluate unseen bodies without further tuning.

**Implementation trap:** a tool's “use skeleton” option may still trim unweighted bones or change the bind pose. One importer dropped 23 of 24 joints from a root-only placeholder. Another pipeline operated on 290 welded positions instead of the original 1,728 indexed vertices. We extracted weights, validated the original joints and parent order, and mapped results back to the unchanged mesh. Check the data actually passed to the model, not just what the exported rig looks like.

Methods: [blind-input preparation](../scripts/motion/fox.mjs) · [scoring](../scripts/motion/weights.py) · [SkinTokens](https://github.com/VAST-AI-Research/SkinTokens) · [UniRig](https://github.com/VAST-AI-Research/UniRig#skinning-weight-prediction)

### Without an artist reference: measure strain and contacts separately

**M08 and M13.** A guided hound built around the Fox skeleton shared its Survey, Walk and Run clips. Neural weights did not consistently beat transfer. Then we froze a short-legged terrier before fitting. A uniform scale and translation left six of 22 anatomical joint heads outside the mesh. Manual placement brought all inside. Containment is a sanity check, not proof of anatomical correctness or automatic rigging.

We adapted the skeleton, scaled hip displacement and warped the transfer source to the new proportions. Then we compared nearest-triangle transfer and fresh neural weights on the same terrier. Unlike the Fox test, **there was no artist answer**. Here p95 measures absolute edge-length change relative to rest, including intentional flexion.

| Terrier clip | p95 edge change, transfer → neural | Severe edges | Lowest contact height |
| --- | ---: | ---: | ---: |
| Survey | 14.80% → 12.56% | 20 → 4 | +0.42 → +0.42 mm |
| Walk | 31.72% → 30.00% | 119 → 32 | −35.59 → −36.35 mm |
| Run | 49.32% → 42.86% | 236 → 142 | −45.62 → −45.84 mm |

**The diagnostic result is the last column.** The neural pass removed 94 severe edges in Run but did not recover even a millimetre of ground clearance. Another weight pass would be a poor next experiment. Check the source contacts, adapt stride and body height, then solve the planted legs within reach. Compare paw slip in world space as well as penetration. A rigid paw can still skate.

Methods: [independent geometry](../scripts/motion/dog.py) · [manual fit](../scripts/motion/terrier.mjs) · [transfer and evaluation](../scripts/motion/reuse.py)

## 3. Choose a motion method by the constraint

**M06/M06b.** An eight-legged walk has a useful specification even without a training set: which feet support the body, when they release, where each lands and how the body moves over them. We authored a procedural gait on an original proxy, solved the legs and baked the motion. A stagger of roughly 100 ms from rear to front, a 66% stance fraction and varied swing arcs made the revision more convincing than synchronized footfalls.

Check planted feet in world coordinates, but check left/right limb clearance relative to the moving body. Test the reimported file, not just the mathematical curves. Both FBX and GLB passed our sampled support, clearance and seam tests for idle and two strides. That does not establish skin deformation on a real spider or terrain adaptation.

Use generation for variation in posture and timing, a known clip when reuse fits, and explicit constraints when an action must hit a measurable target. These can coexist in a single take.

Methods: [gait, inverse kinematics and round-trip checks](../scripts/motion/spider.py)

## 4. Review a sequence, not just its clips

**M07.** Blending into an arbitrary walk frame produced about 55 mm of floor penetration. Choosing a support interval, easing root travel, pinning the supporting toe horizontally and lifting the pelvis during the blend reduced the sampled minima to about −9 mm and 0 mm for the two transitions. A pinned toe is stationary by construction. Check the heel, the other foot and the rendered surface independently.

For an idle → walk → run → stop set, compare posture, cadence, lead foot, root velocity, hand occupancy and intent at each boundary. A shared skeleton only tells you the clips may be playable. Matching elapsed percentages helps inspect alternatives but does not align gait phase.

A transition can be usable without being a loop. Our two generated walks had root-relative endpoint gaps of roughly 30 and 83 cm at the measured landmarks. Before calling a clip cyclic, compare endpoint pose **and velocity**, contact phase and expected root displacement. Preview repeated cycles both with travel and in place.

## 5. Test delivery on the skeleton the game already uses

**M07 versus M12.** We first got excellent agreement after importing a new mesh and skeleton together. Applying the same export conventions to an existing stock Manny skeleton then produced a foot error of **215.63 mm**. The new skeleton had hidden the incompatibility.

For this particular Blender-to-Manny path, baking centimetres consistently into geometry, binds and translation curves fixed a 100× scale error. Changing FBX primary/secondary bone axes from Y/X to Z/X restored the expected local basis on the stock target. These are observed settings for this pipeline, not a universal FBX preset.

A release check worth copying:

1. Hash the existing target files in a disposable project. Record the importer, skeleton revision, expected forward direction, units and root policy.
2. Import animation only. Count the new assets and check the original files again.
3. Save, reopen in a fresh process and evaluate compressed motion on a skeletal mesh component. Compare known landmarks against source poses at the same times.
4. Inspect root travel and extracted poses separately. Then test gameplay displacement, collision and visual quality as distinct questions.

On UE 5.9's legacy FBX path, two transitions produced exactly two AnimSequences and left all 124 existing files unchanged. Seven landmark positions across 295 frames differed from Blender by less than 0.005 mm at worst. This is a **transport fidelity** result. It says nothing about whether the performer looks natural, every joint rotation is correct or gameplay movement works.

Methods: [export](../scripts/motion/delivery.py) · [Unreal verification](../scripts/motion/ue_playback.py)

### Automatic stationary gesture previews

M88 runs `scripts/motion/bind.py` and `rig.mjs` after a private Character bake. The fitter uses only the pinned weight transfer portion of `mesh/rig.py`, never the Simple skeleton finish. The output carries the baked material and full Manny's original hierarchy, inverse binds and four sets of animation channels. The static mesh remains a separate file. Proportion, limb coverage, boot and normalized weight checks reject some unsuitable inputs, but cannot detect every bad fit. The generated Recruit and a 9% wider copy passed; the spyglass negative control failed. That tests sensitivity to proportions, not generalization to independent characters. The stationary stance correction must not be assumed valid for locomotion.

### Testing the same gestures on new characters

M89 generated a [Courier](http://127.0.0.1:4382/generate/examples/courier) and a [Dockworker](http://127.0.0.1:4382/generate/examples/dockworker) using FLUX.2 klein and TRELLIS.2, seed 83 for both stages, without manual fitting. Both first attempts preserved all four takes. Over 360 sampled frames per rig the lowest points of the two shoe regions stayed 0.55–1.00 mm above the plane for the Courier and 0.39–1.00 mm for the Dockworker. This measures minimum height, not flat contact.

The Courier has no nonzero weight on any right index phalanx. The corresponding channel keys cannot drive that finger. The Dockworker has weights on all three but the fingers still bunch up. An edge of the vest changed length by 176 mm across the four takes, peaking at Beckon take 2 frame 56. One endpoint receives 32% from a right forearm twist bone while the other follows only the trunk. Treat edge-length range as a diagnostic, not a quality score. Keep these initial fits as controls for spatial weight isolation and hand registration work. Do not compensate by changing the accepted animation.

**What fixed clothing, tested on eight characters.** Nearest-surface weights fail where clothing is wider than the mannequin. Four general rules fixed most of it, without per-character patches:

- **Coats stay on the body.** The mannequin's slim arm is nearer to a puffy coat than its side is, so the coat was pinned to the arm. Compare distances over the surface instead: cloth moves to the body only if it lies nearer to the body than to the outside of the arm. Edges growing by over 2 cm fell from 2,887 to 916 on a parka and from 972 to 619 on the Dockworker's vest.
- **Weld before smoothing.** Vertices split along hard edges otherwise get different weights, and the surface tears open.
- **Lay the whole hand over the character's hand** before copying finger weights. Aiming at its centre can give every finger to the pinky.
- **Leave the thighs alone.** A wide coat counts as thigh, so aiming at it folded the mannequin's leg by up to 71°.

Test on a robe, armor and a coat together. Measuring only from the hand fixed the parka but tore the robe's sleeves. Ignoring the upper arm left the knight's shoulder plates behind when the arm lifted, and the stretch count barely moved, so look at posed pictures too. Weights cannot separate a sleeve the mesh model fused to the coat, or add missing fingers. More triangles (30k to 120k) didn't restore face or ear detail that the reconstruction had already lost.

### Recruit: transferring a gesture is not just transferring its keys

The private [full Manny trial](http://127.0.0.1:4382/recruit) plays both takes of point → stop and beckon. M83 preserves all 161 joints, inverse binds and animation channels. A fitted donor pose supplies weights; invert each vertex's blended transformation to put the Recruit in Manny rest space rather than rebinding the skeleton. Weld before smoothing weights or UV seams can pull apart. The recovered fitted pose is within 0.001 mm, yet the pointing digit stretches and the boots do not plant cleanly. Inspect the **moving surface**, including the sides of the fingers. This is one private trial, not a game-ready character or a general auto-rig.

M85 planted the boots but left a bent silhouette above them. M86 instead fits the generated stance through both knees, fading into the hips and excluding the hands. All four takes retain M85 sole measurements. Switch between Recruit and Original Manny at the same frame in [Gesture comparison](http://127.0.0.1:4382/generate/examples/recruit). Point → Stop take 2 at frame 37 shows a pronounced lean on both bodies. This comparison isolates the character transfer, not changes between the raw generator output and the accepted Manny take.

**Isolating the lean and raised shoulder.** Tracing `M16/9111b0db` from native Kimodo through `manny.py`, `gesture_control.py` and `Recruit` separated two independent causes:

- **Lateral lean (`N2`, `Q2`).** `quiet_turn()` left-multiplied `Quaternion(UP, correction * fraction)` around world Z. In take 2, Kimodo pitches the chest forward `+20.7°` (`+21.4°` peak at frame 48) while turned `-60.7°` in yaw; world-Z rotation swung that forward pitch sideways into `+17.1°` (`+18.0°` peak) lateral roll toward the right acting hand, and `planted_stance()` zeroed the pelvis below it. Rotating around the spine’s own up axis (`quietTurnAxis: "local"`) kept `N2` chest roll near zero (`-0.1°` at frame 37, `-0.5°` at frame 48) while preserving natural forward pitch.
- **Raised right shoulder (`N1`, `Q1`).** Kimodo’s native `source_00` shrugs `RightShoulder` to `+21.7°` above T-pose at frame 52, while `manny.py` maps Manny’s `-8.78°` A-pose clavicle rest to SOMA’s `0°` T-pose rest (`+8.78°` constant lift). That offset sits in the normal range for walking guard (`M19/guard`), so the extreme `+30.45°` (`+9.29 cm`) shrug is dominated by the native spike with no clavicle control in `gesture_control.py`. Recruit’s jacket bulk adds `+1.55 cm` surface height on top of the skeletal shrug. A soft `tanh` cap relative to rest (`clavicleMaxElev: 14`) before arm solving lowered `N1` peak elevation to `+13.6°` (`+4.23 cm`) without altering hand targets or negative depression.

On a fresh held-out `stop -> point` generation (`M16/adcb0a3c`, seed 211, frozen plans, no per-take edits), both opt-in controls preserved ordered holds, ground contacts and export parity (`<= 0.00682 mm` reload error). `quietTurnAxis: "local"` removed `-2.5°` of artificial lateral roll on take 2 and cut hand/body overlap frames from 52 to 27; `clavicleMaxElev: 14` tapered modest peaks (`+12.75° -> +10.10°`, `+9.72° -> +8.41°`) non-destructively. Limits that remain separate: Kimodo’s raw torso pitch varies across seeds (`+21°` forward vs `-5°` backward), raw resting off-hand behind-back overlap persists (70/90 frames on seed 211 take 1), and `N1_local` shows a mild `spine_02` S-curve (`+14.3°`). Keep `quietTurnAxis` and `clavicleMaxElev` opt-in so hash-pinned `M27`/`M28` plans replay bit-identically.

A follow-up pass traced every persistent hand/body overlap across `N`, `Q`, `ho137` (seed 137) and `s211` (seed 211) to the resting off-hand grazing `thigh_twist_01/02`. An opt-in `offHandClear: 8` (`upperarm` abduction around the chest’s forward/back axis) dropped overlaps to opening acting-arm frames only: `N1` `9->5`, `N2` `25->6`, `Q1` `9->6`, `Q2` `25->6`, `ho137` `11->0` / `83->3`, `s211` `70->3` / `27->3`, clearing Recruit’s thigh pouches across 30 fps QA renders with zero contact drift and GLB/FBX reloads `<= 0.00682 mm`. An overhead wave stress-test (`M16/b0209c6b`, seed 307) showed Kimodo naturally lifts the clavicle to `+39.4°` (`T1`) / `+30.2°` (`T2`), confirming `clavicleMaxElev: 14` belongs on chest-height conversational gestures rather than overhead reaches (that check applied `limit_clavicle` directly to neutral without upper-arm IK compensation).

A subsequent review flagged residual side-lean in `N1` caused by Kimodo’s baked-in lumbar S-curve (`spine_02 -13.3°`) and opposite head cock (`neck_01 +13.5°`, `head +12.0°`) — even stronger on left-hand `ho137 T2` (`neck_01 +16.6°`, `head +12.7°`, `dx +4.7 cm`). An opt-in `rollDamp` (`0–1`) scales each spine, neck, and head bone’s original world lateral roll toward upright before arm targeting (preserving pitch and preventing parent damping from amplifying oppositely rolled children). At `rollDamp: 0.75`, `N1` f52 dropped to `spine_02 -3.3°` / `head +3.0°` (`sh_dz +2.3 -> +0.5 cm`), `ho137 T2` head offset dropped `+4.7 -> +0.7 cm` (`sh_dz +1.5 -> +0.2 cm`), and `N2` kept its `+21°` forward lean within `0.1°`. On the previously untested challenging clip `M16/af808333` (`point -> stop`), `local + clav14 + c8 + rollDamp 0.75` cut hand/body overlaps from `38 -> 5` (`T1`) and `90 -> 5` (`T2`), flattened `T1`’s `+14.4°` head cock to `+3.6°`, preserved `point`/`stop` holds (`13–42` / `49–89`, `14–42` / `49–89`), replayed legacy `M27/grounded` at `0.0 m`, and reloaded 16/16 GLB/FBX exports within `0.00429 mm` (`GLB <= 0.00145 mm`). (Caveat: on `af808333 T2` Recruit renders, the resting hand clears thigh clipping but still sits close to the bulky outer cargo pocket; `N1` retains ~2.8 cm residual head X offset.)

To avoid making callers configure four separate opt-in flags, `resolve_controls()` in `gesture_control.py` now inverts the contract: `profile: "default"` enables `quietTurnAxis: "local"`, `rollDamp: 0.75`, `offHandClear: 8`, and shoulder-height-gated `clavicleMaxElev: 14` (skipped automatically if any authored wrist target has `drop < 0`). Historical `M27`/`M28` replays opt out via a single `profile: "legacy"`, keeping `gestures.mjs`’s hash-pinned `N`/`P`/`Q` JSON snapshots untouched. Verified bit-identically on `M16/9111b0db` (`bare_plan` vs `rolldamp-01/n_r075`: `0.0`; `profile: "legacy"` vs `M27/grounded`: `0.0`).

A broader 6-archetype spectrum check (`spectrum-01`: `crouch_pickup`, `turn_pivot`, `push_heavy`, `sidestep_dodge`, `tired_walk`, `overhead_wave`, plus `M19/guard`) exposed two root-cause retarget gaps affecting non-gesture clips: `ball_r`/`ball_l` or finger vertices dipping `-0.75 cm` to `-4.05 cm` below `Z=0`, and a hard `18°` wrist clamp crushing raw `42°–59°` bends. `scripts/motion/grounding.py` and `manny.py --job` now enable `ground_feet()`, analytical 2-bone `clamp_hands_to_floor()`, and an anatomical `60°` wrist limit with automatic `18°` fallback only if overlaps remain (`--legacy` replays `M19/guard` identically; `--wrist-limit` overrides). Across `spectrum-02/03`, every clip cleared `Z >= 0.0000 m` with unchanged `contact_p95_mm`, `push_heavy` recovered natural `44.0°` wrists, `crouch_pickup` cleared `-4.05 cm -> +0.16 cm` at `60°` (and `0.00 cm` via 13-frame hand IK at `18°`, feet planted), and `guard` kept `0` overlaps (`Motion01` auto-fell back to `18°`, `Motion02` kept `26.2°`). A follow-up pass (`spectrum-04/05`) replaced whole-pelvis lifting during single-toe dips with per-foot analytical 2-bone leg IK in `ground_feet()` (blending `pelvis.z` smoothly by opposite-foot clearance across a `3 cm` band) and replaced blind clip-wide `forward=24/36°` shoves with `resolve_hand_collisions()` (per-frame outward `upperarm` swing against torso plus `neck`/`head` faces, anchored outward from the spine centerline so penetrating hands never cross the skull, smoothed at `1.5°/frame` up to `48°`, ordered `ground_feet -> resolve_hand_collisions -> clamp_hands_to_floor`). Visual inspection of `spectrum-05/leg_collision_compare_front.png` confirmed: `overhead_wave M1 f34` planted left foot dropped `+15.4 mm -> +2.1 mm` (right-leg IK `13.7 mm`, pelvis max `0.7 mm`); `sidestep_dodge` eliminated the back-of-head penetration (`57 -> 0` head overlaps, `88 -> 9` body overlaps); `tired_walk M1/M2` cleared to `0` overlaps after reordering `ground_feet` ahead of collision swing; and `guard` cleared `0` body/head overlaps on both takes at `forward=0°` and natural `60°` wrists (`30.1° / 26.2°`, `M1 hand_peak_m 1.24 m`, closer to raw `1.18 m` than legacy `1.37 m`). `M19/guard --legacy` remains an exact `metrics.json` match (`True`), and `M58/input.sha256` stays `12/12 OK`.

Three final closing checks landed alongside it: (1) `scripts/motion/take_gate.py` scores raw SOMA77 takes against prompt-implied height, side, crouch, turn, travel, and sanity cues (wired in `generate.py` as `quality_gate` metadata with `--retries` defaulting to `1` to automatically re-seed on a failed take and keep the better seed), passing 7/8 real M16 jobs and flagging `push_heavy` (`chest_height -0.24 m < -0.16 m`); (2) `scripts/motion/looping.py` (`manny.py --job --loop`) trims to the best pose+velocity cycle window, blends the seam closed, and pins single-foot stance horizontally during the wrap blend via `lock_blend_stance()` (`polish-01`: `tired_walk` `12.1/25.8 cm -> 0.00/0.00 cm`, `cp95 3.02/3.29 mm`; `guard` `10.5/38.3 cm -> 0.29/0.00 cm`, `cp95 3.67/4.21 mm`, all `loop_verified=True`); (3) headless UE 5.9 import + reload onto stock `SK_Mannequin` (`ue-verify-01`, disposable D:-scoped `MotionProof` projects) matched Blender within `<= 0.00158 mm` compressed/component and `0.0001 mm` extracted root-motion error across all four looped takes; and (4) a conditional `16°` second outward swing pass in `manny.py` cleared the final `9/90` `sidestep_dodge` collar grazes (`polish-02`: `hand_overlap_frames=[]`, `head_overlap_frames=[]`, `sh=10.51°`, verified visually in `polish-02/sidestep_f16_compare.png`).

## What to keep with each experiment

Record the source and permissions, model and dependency revisions, prompt and seed, frame rate, units, skeleton and bind identity, contact labels, correction settings, export options and import target. Keep an unmodified source, a known-good control, a deliberately broken control when practical, and an example that failed. Distinguish a repeat evaluation from a fresh generation.

Check permission for **each use**: viewing, model input, modification, redistribution and commercial use are different decisions. We excluded two locally owned wolf packs marked NoAI from model trials. For the Fox control, credit PixelMannen (CC0 model), tomkranis (rig and animation) and AsoboStudio/scurest (conversion), with the latter contributions under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [asset record](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Fox) documents the source. Review model, encoder and asset terms separately before shipping.

**Open questions:** Can a guided fitter place joints reliably on unseen anatomy? Can contact repair preserve the character of a stride across different proportions? Can constrained hands, torso, feet and a prop produce a convincing strike together? These are the tests that would change the recommendations above.
