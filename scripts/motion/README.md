# Motion experiments (local only)

Start with the [Motion guide](../../docs/motion.md) to use the preview or the [field notes](../../docs/generative-animation.md) to interpret the measurements. This page covers running the experiments.

## Wolf weight control

Use licensed local copies only. `prepare.mjs` expects a meshopt catalog mesh and a single clip with matching rest joints and a common position decode transform. Run outside the catalog, in a fresh output directory on the verified scratch drive:

```sh
node scripts/motion/prepare.mjs "$mesh" "$clip" "$run/input.glb"
"$G/blender" -b -t 1 --factory-startup --disable-autoexec --python-exit-code 1 --python scripts/motion/weights.py -- "$run/input.glb" "$run/control"
"$G/trellis2/env/bin/python" scripts/motion/sheet.py "$run/control"
```

Acceptance fixed before scoring: native Blender save/reopen must preserve indexed triangles, bone names and parents exactly, world-space bind, pose and rest positions within 1e-5, maximum posed error under 1e-5 of the rest bounding diagonal, and zero unweighted vertices. The all-pelvis control must exceed 1% p95 error. Compare two fresh runs at 1e-5 absolute tolerance for normalized metrics, identical counts. Reject changed correspondence rather than scoring misaligned vertices. This isolates weights, not interchange or Unreal fidelity.

Sample the 1 s walk at 30 Hz including both endpoints. Measure edge growth over the reference at the same time (>2 cm and >50% longer), and horizontal paw drift relative to the reference trajectory during low paw frames (within 2 cm of each paw's minimum height). This in-place clip does not measure absolute world skating. Automatic weights are a baseline, not a pass criterion.

## Eight-leg proxy

Use a new `$run` path. No model or external mesh is needed.

```sh
"$G/blender" -b -t 2 --factory-startup --disable-autoexec --python-exit-code 1 --python scripts/motion/spider.py -- "$run"
"$G/trellis2/env/bin/python" scripts/motion/spider_preview.py "$run"
```

One second per clip at 96 Hz. Each leg has two rigid links and a tip marker; fixed upward knee pole, knee interior 55–135°, alternating four-leg groups staggered rear to front, 66% stance. The body shifts and rotates over world-space targets. Each GLB/FBX is read back before scoring. `walk.mp4` shows the GLB joint positions at 48 Hz, not a mesh render. The second cycle repeats with measured forward travel added. `metrics.json` reports per-sample stance displacement, residual seam after removing root travel, one-sided velocity difference and conservative sampled capsule gap. Checks are at baked frames, not continuous collision detection.

## Neural skinning control

Do not feed the M03 wolf or the second catalog wolf into a model. Both carry Fab NoAI. Instead use [Khronos Fox](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Fox): PixelMannen model (CC0), tomkranis rig and animation, AsoboStudio and scurest glTF conversion ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). Put `glTF-Binary/Fox.glb` in a fresh `$run`. The script checks its Git blob ID, converts cm to m, removes materials and separates the walk from the blind skeleton input.

```sh
node scripts/motion/fox.mjs "$run"
"$G/blender" -b -t 1 --factory-startup --disable-autoexec --python-exit-code 1 -P scripts/motion/weights.py -- "$run/walk.glb" "$run/control" "$run/blind.glb"
"$G/trellis2/env/bin/python" scripts/motion/sheet.py "$run/control"
```

Only `blind.glb` goes to the model. Blender checks its 24 joints, rest matrices, indexed topology and root-only placeholder weights against the reference before scoring the controls at 24 Hz. The 18-frame walk is held out. To rescore the two retained M04 weight predictions without rerunning either network:

```sh
"$G/blender" -b -t 1 --factory-startup --disable-autoexec --python-exit-code 1 -P scripts/motion/weights.py -- "$run/walk.glb" "$run/review" "$run/blind.glb" "$run/untrimmed.npz" "$run/unirig.npz"
"$G/trellis2/env/bin/python" scripts/motion/sheet.py "$run/review"
```

Use a fresh output directory. These are instrumented NPZs, not vendor exports. See `results/M04.md` in the Motion plan for the exact revisions and local patches. We keep four normalized influences, check the supplied skeleton and map UniRig's welded vertices back to every matching split vertex within 10 micrometres. `compare.mp4` omits the duplicate loop endpoint.

For M05, append the `M05` trial directory to the M04 Blender scoring command. It reads `A`, `B`, `C` in Sol medium, Sol high, Astra medium order. Each contains `rest.npz` (Blender world-space vertices, faces and bone names) and `weights.npy` (normalized vertex by bone matrix, at most four influences). Only arrays are loaded, not trial solver code. Use the same sheet command for the seven-way comparison.

## Shared canine skeleton

M08 uses the same credited Fox rig and all three clips. `dog.py` creates a separate mesh around the bind pose. Use a fresh `dog` path and the M04 `run` folder containing `Fox.glb`:

```sh
"$G/blender" -b -t 4 --factory-startup --python-exit-code 1 -P scripts/motion/dog.py -- "$dog"
node scripts/motion/fox.mjs "$run" "$dog"
# Run the M04 instrumented SkinTokens on $dog/blind.glb only, output $dog/hound.npz.
# For the saved M08 trial, start here and choose a fresh output directory.
"$G/blender" -b -t 2 --factory-startup --python-exit-code 1 -P scripts/motion/reuse.py -- "$dog" "$dog/review2"
"$G/trellis2/env/bin/python" -B scripts/motion/reuse_preview.py "$dog/review2"
```

`shared.blend` opens on Run (0 to 27). Survey and Walk are separate actions. Toggle the meshes one at a time. Edge strain measures deformation from rest, not error against artist weights. See the Motion plan's `results/M08.md` for limits.

## Manny proof

Use a private `$run` with full Manny plus matching reference `walk.glb` from `prepare.mjs`. Generate 4 s Kimodo SOMA RP v1.2 takes `idle`, `walk` and `swing` each with `--seed 17` and `--seed 41`, `--bvh --bvh_standard_tpose --output "$run/$kind-$seed"`. Keep the NPZ beside each BVH. Use 30 Hz and the six-channel SOMA77 contact format. Ensure space for ~320 MiB of sampled vertices. Use a new output folder.

```sh
"$G/blender" -b -t 4 --factory-startup --disable-autoexec --python-exit-code 1 --python scripts/motion/manny.py -- "$run" "$run/takes"
LIBGL_ALWAYS_SOFTWARE=1 MESA_SHADER_CACHE_DISABLE=true "$G/trellis2/env/bin/python" scripts/motion/manny_preview.py "$run/takes"
```

`manny.blend` stores actions with root travel. The comparison removes that travel for display and holds the last frame of shorter takes. Contact drift is horizontal ball displacement between consecutive labeled frames. Transition support is pinned for ten frames by translating the root, not full-body IK. No corrective bone drivers, weapon or UE import here.

Pass a previous takes folder as the second argument to `manny_preview.py` for paired before/after transitions instead of swings. The script won't overwrite `compare.mp4`. Arm clearance is tuned to these idle and walk clips. `hand_overlap_frames` gives zero-based frames with intersections between dominant-weight hand/finger and torso/leg regions, not an exhaustive collision check.

### Isolated Manny delivery check

```sh
"$G/blender" -b "$run/arms/manny.blend" -t 2 --disable-autoexec --python-exit-code 1 -P scripts/motion/delivery.py -- "$run/cm"
```

Use a fresh directory. This writes the two accepted transitions, not the rejected attacks. GLB positions are metres. FBX bakes centimetres into mesh, binds and translation curves because Unreal drops the Armature wrapper. The JSON files are world-space Blender joint positions at 30 Hz.

For UE 5.9 use **only** a new `cm/Proof/MotionProof.uproject` with PythonScriptPlugin and EditorScriptingUtilities enabled, empty Content, `disposable.txt` marker and `Interchange.FeatureFlags.Import.FBX=0` under `[ConsoleVariables]` in Config/DefaultEngine.ini. Copy `ue_playback.py` into Proof. Run the Python commandlet twice, once to import and again to reload and step the skeletal mesh component. See `results/M07.md` for the D:-scoped launcher. A passing `Proof/poses.json` requires one shared skeleton, 161 bones, expected duration and <1 mm position error on seven landmarks at every frame. This is headless playback on an imported skeleton, not PIE or a test on a game's existing skeleton.

For the stock Manny test (M12), use `-- --stock /path/to/fresh/output` instead of the delivery script's usual output argument. This exports animation-only FBXs with Manny's local Z/X bone axes. Do not use the default Y/X FBXs with stock Manny: the feet can be off by 22 cm. In the new disposable Proof project, copy the licensed Mannequins folder to `Content/Characters/Mannequins` and add an empty `stock.txt` next to `disposable.txt`. Run the same two commandlets. Verify only two AnimSequences were added and hash-check the original content. Stored clips retain travel; the second process also checks mesh yaw -90°, support drift and root-extracted pose in memory. See `results/M12.md` for tested target and limits.

## M16: offline job worker (experimental, WSL only)

This is separate from the M14 viewer. It requires the existing M12 full Manny fixture and local Kimodo environment and cached model revisions. Use only when licensed for local evaluation and the GPU is idle. No installer or online fallback. Verified with two fresh four-second takes. The CPU-encoder job reserves 6 GiB of free VRAM at launch and excludes competing compute and games, not normal browser playback.

```sh
~/.local/share/asset-gen/kimodo/.venv/bin/python -B scripts/motion/generate.py \
  --target SKM_Manny --local-evaluation --seed 83 --duration 4 --takes 2 \
  'A cautious guard walks slowly forward with short careful steps and looks to the left'
```

One sentence, 2–6 whole seconds, 1–4 samples per batch. Reproduce with the same seed **and batch size**. A period splits prompts in Kimodo, so only a final period is accepted. Ctrl+C or SIGTERM requests cancellation. A busy GPU fails the request without waiting or retrying.

Read `D:/Supplydrop/Motion/runs/M16/<job-id>/job.json` for status and provenance. Only `completed` jobs publish `sources`, the relative stems of paired SOMA BVH and NPZ files with contact labels. They are **not Manny exports**. Failed or cancelled directories may contain incomplete output. No character files go to Kimodo.

## M17: prepare a completed locomotion job

Use the existing full Manny `M07/walk.glb` fixture. Set `job` to a completed M16 folder and `out` to a **new** path on D:; both must be absolute. Use the same Linux Blender as M07.

```sh
"$G/blender" -b --factory-startup --disable-autoexec --python-exit-code 1 -P scripts/motion/manny.py -- --job "$job" "$out"
"$G/blender" -b --disable-autoexec "$out/manny.blend" --python-exit-code 1 -P scripts/motion/delivery.py -- --stock --job "$out/clips"
```

`metrics.json` records the source, travel, contact drift, floor minimum, endpoint gap, sampled intersections and chosen arm corrections. The bounded wrist and shoulder adjustments are for unarmed locomotion only. A high forward correction can change the gesture; inspect it. The first collision-free candidate wins, otherwise the one with fewest sampled overlap frames. No loop or visual approval is implied. `clips/MotionNN` pairs the GLB preview and animation-only FBX with a JSON pose oracle. The M12 disposable stock check also recognizes these numbered jobs; a null blend drift means no fixed crossfade was tested.

## M18: local workspace

Run `node scripts/motion/preview.mjs --workspace` on the configured host. The loopback server on 4375 uses an in-memory Browse build and two read-only catalog entries. The `motion` Vite mode adds an optional link in Browse's full Manny detail. The ordinary app is unchanged. Use the [Motion guide](../../docs/motion.md) for controls.

A new job runs the M16 and M17 commands above, never Unreal. `runs/M18/<uuid>/review.json` records its M16 source ID, recipe, target, clip hashes, metrics and decisions. `worker.log` also exists for unsuccessful attempts. Only published reviews are reopened after restart. Discard hides without deleting. Automatic previews and staged FBXs are private; only explicitly exported files appear under `runs/M18/exports`. Local developer tool, no shared network deployment.

### M19: offline gesture diagnostics (not a workspace mode)

Trace `review.json` → `runs/M16/<source>/job.json` → `source/source_NN.npz` and BVH. Source 00 is Motion01. Compare local finger rotations, wrist-to-knuckle bend and palm orientation before and after fitting. M16 accepts one sentence, even though upstream Kimodo can schedule multiple prompts. M17 maps through the hands, not the finger chains, and applies walking corrections even to gestures. Preserve originals and use separate output directories for control experiments. See [field notes](../../docs/generative-animation.md#point-then-stop).

Use a completed, trusted M18 review and its matching M16 source. Set `job`, `review` and a **new** `out` directory under the verified D: runs folder. No generation or GPU render is needed.

```sh
G=$HOME/.local/share/asset-gen
P=$G/kimodo/.venv/bin/python
TMPDIR=$(dirname "$out") "$G/blender" -b --factory-startup --disable-autoexec -t 6 --python-exit-code 1 \
  -P scripts/motion/manny.py -- --gesture "$job" "$out" "$review"
"$P" -B test/motion_gesture_test.py
"$P" -B scripts/motion/gesture_score.py "$out"
"$P" -B scripts/motion/gesture_sheet.py "$out"
```

`evidence.json` records file hashes, varying native joints, per-variant fit checks and Blender reimport errors. `scores.json` compares native, neutral, wrist-only, arms-only and published tracks on both sides. `MotionNN.png` projects the right hand at frames 20, 40 and 60 (59 instead of 60 on two-second clips). These are diagnostic skeletons, not a substitute for visual approval. Test axes against mirrored reference poses before changing the scorer. A nine-frame hold is 0.3 s at 30 Hz. See `gesture_score.py` for geometric proxies, which exclude thumbs and distal tips.

### M20–21: matched single vs timed instructions

Use the same M16 arguments including the same **one** sentence with exactly one `, then ` separator. Run `generate.py` for a single instruction or the private `gesture_timing.py` for equal-duration beats through Kimodo's native multi-prompt path. The latter changes only the comma to a period and passes half of the requested total seconds for each segment. The workspace still rejects multiple sentences. Both paths use the same local checks, generation lock, model and total frame validation. The normal video renderer in PotPlayer, like browser playback, is not a compute job.

For each completed job set `job` to its M16 directory and `out` to a fresh fit directory. Use the same `G` and `P` as M19. No arm or wrist cleanup is applied here.

```sh
TMPDIR=$(dirname "$out") "$G/blender" -b --factory-startup --disable-autoexec -t 6 --python-exit-code 1 \
  -P scripts/motion/manny.py -- --neutral "$job" "$out"
"$P" -B scripts/motion/gesture_score.py "$out"
"$G/blender" -b --disable-autoexec "$out/manny.blend" --python-exit-code 1 \
  -P scripts/motion/delivery.py -- --stock --job "$out/clips"
```

`--neutral` retains bind alignment and source motion. Verify the two jobs' revision hashes, source pairs and frame counts before comparing their scores. Check the action boundary for jumps, not just the duration.

### M22: controlled gesture benchmark

Use the same neutral job and commands as M20 but replace `--neutral "$job" "$out"` with `--poses "$job" "$out" "$plan" primary` (finger shapes only) or `--targeted "$job" "$out" "$plan" primary` (also solve arm and palm). Use separate fresh destinations. For the held-out job pass `transfer` instead of `primary`. Run `gesture_score.py` on each. Minimal plan for the 90-frame trial:

```json
{
  "keys": [0, 20, 36, 53, 79, 89],
  "target": [0, -1, 0],
  "primary": {"side":"r", "poses":["source","point","point","stop","stop","stop"]},
  "transfer": {"side":"l", "poses":["source","stop","stop","fist","fist","fist"]}
}
```

The horizontal direction is in Blender space. The solver fixes the wrist at 94.5% arm reach relative to the animated shoulder and blends between authored poses. It does **not** infer the plan, solve thumb contact, remove body intersections or check arbitrary rigs. The fist test is a four-finger curl proxy. Inspect actual deformed hands, especially transitions. This is offline evidence, not an option in the generation workspace.

### M24: method-blind review

Run `node scripts/motion/preview.mjs --compare` on the configured host, then `node --test scripts/motion/compare.test.mjs` against port 4376. The private `runs/M24/key.json` maps IDs A1–I2 to `{path, hash}` entries (relative GLB paths under runs and SHA-256). Keep that assignment fixed across restarts and outside the web bundle. The two series contain six and three methods respectively, with two takes each. All have 90 samples at 30 Hz. Do not use this player with different lengths.

**Rule `motion.compare`:** serve only the pinned comparison takes under neutral labels and the in-memory viewer. No answer key, export, workspace or generation endpoints. A letter or take switch preserves the frame; changing series resets it. Compare the same pose in the body view and the tracking hand inset. Capture the user's assessment separately before disclosing methods.

### M25: restrained reach

Use M22 `--targeted` with `primary` and `runs/M25/{compact,moving}.json`. Optional `wrist` pairs give forward reach and downward offset in arm lengths at each pose key. The first key keeps the source pose. The solver interpolates joint rotations between goals, not a straight wrist path. Omit `wrist` for the M22 target. `node scripts/motion/preview.mjs --direction` uses the private M25 key on 4377 (B original, J compact, K pullback). It does not process prose.

### M26: posture passes

Use M25 commands with `runs/M26/quiet.json` or `tucked.json`. `quietTurn` (0–1) reduces shoulder-line yaw change relative to the opening frame across the three mapped spine bones. It preserves head orientation, not position. `elbowOut` scales the outward component of the elbow pole. Use `node scripts/motion/preview.mjs --posture` for K/L/M on 4378. Check the opposite arm for collisions.

### M27: stationary stance

Use the M26 primary commands with `runs/M27/planted.json`, output `grounded`, then `node scripts/motion/preview.mjs --stance` on 4379. `stanceWidth` is the ankle separation in metres. Only for these stationary full Manny takes: the opening shoe angles, ankle height and pelvis offset were checked together. This replaces the leg animation and root travel. Do not apply to steps or locomotion.

### M58–62: checking the rendered skin

The original comparisons use Three’s four-weight skinning. `surface.mjs` is a separate, pinned-Manny shader experiment, not a global material patch. M59 compared every frame with Blender. M61 tested WebGL2 vertex positions and normals; M62 rendered the same frame with the standard material before and after `shader.vertexShader = fullSkinVertex(shader.vertexShader)`. Only use it on skinned geometry with the verified `joints_1` and `weights_1` attributes and a separate material program cache key. It assumes Three r187 normalized the first set. It does not change CPU picking, shadows or export. See `runs/M61` and `runs/M62` for the private fixtures, reports and a matched frame.

### M28: beckoning

Use M27 commands with `runs/M28/base.json` and `profile.json` and separate destinations. `offer` opens the palm upward, `draw` curls the fingers and tips the palm inward. Check two curls, not the point/stop score. `node scripts/motion/preview.mjs --beckon` serves the matched pairs on 4380.

### Acting controls (default profile & legacy opt-out)

Targeted plans use `profile: "default"` automatically via `resolve_controls(plan, path)` in `gesture_control.py`, applying the reviewed posture fixes without extra configuration. Pass `profile: "legacy"` to replay historical M26–M28 plans bit-identically (`"world"`, no roll damping, no clavicle cap, no off-hand clearance). Individual keys still override the resolved profile:

- `profile`: `"default"` (omitted) or `"legacy"`.
- `quietTurnAxis`: `"local"` by default (twists around the spine’s own vertical axis so forward/backward torso pitch does not swing into lateral roll); `"world"` in `legacy`.
- `clavicleMaxElev`: defaults to `14` degrees when all authored wrist targets stay at or below shoulder height (`drop >= 0`), and `None` (disabled) when any target goes overhead (`drop < 0`, e.g., `M16/b0209c6b` waves reach `+30°..+39°`). Pass `null` to disable or a positive number to override; soft-caps upward clavicle elevation relative to rest via `limit * tanh(elev / limit)` before solving the reaching arm.
- `offHandClear`: `0–30` degrees (`8` by default, `0` in `legacy`); swings the resting non-acting `upperarm` outward around `spine_03` forward/back axis to clear thigh/holster overlaps.
- `rollDamp`: `0–1` (`0.75` by default, `0` in `legacy`); scales each bone’s original world lateral roll on `spine_01..03`, `neck_01`, and `head` toward upright around world `Y` before solving the reaching arm, preserving forward/back pitch and preventing parent damping from amplifying S-curves.
- **New `--job` floor grounding, collision clearance & anatomical wrist limit:** `scripts/motion/grounding.py` adds per-foot `ground_feet()` (blends `pelvis` `+Z` lift only when both feet dip or the opposite foot is airborne; otherwise solves analytical 2-bone leg IK on the dipping leg so the planted foot stays down), `resolve_hand_collisions()` (starts from minimal `clearance=5, forward=0`, swings colliding `upperarm` outward away from the torso/head centerline across body+`neck`/`head` faces with a smooth `1.5°/frame` envelope up to `48°`, with a conditional `16°` second outward pass only when frames remain uncleared), and `clamp_hands_to_floor()` (analytical 2-bone arm IK keeping feet planted and palm orientation intact), run in `ground_feet -> [lock_blend_stance] -> resolve_hand_collisions -> clamp_hands_to_floor` order. `manny.py --job` defaults to these passes plus an anatomical `60°` wrist limit with automatic `18°` fallback only if overlaps remain (`--legacy` reproduces historical `M19/guard` outputs bit-identically; `--wrist-limit <deg|none>` overrides). Verified across `spectrum-01..05` and `polish-01/02`: `overhead_wave M1 f34` planted left foot dropped `+15.4 mm -> +2.1 mm` (right-leg IK `13.7 mm`, pelvis max `0.7 mm`), `sidestep_dodge` cleared head overlaps `57 -> 0` and body overlaps `88 -> 9 -> 0` (`sh=10.51°`), `tired_walk M1/M2` hit `0` overlaps (`-0.09 mm / 0.00 mm`), `crouch_pickup` hit `0.00 mm` (`handIK=0,2`), `push_heavy` kept natural `44.0°` wrists, and `guard` kept `0` body/head overlaps at `forward=0°` and natural `60°` wrists (`30.1° / 26.2°`, `M1 hand_peak_m 1.24 m` vs raw `1.18 m` and legacy `1.37 m`).
- **Take quality gate & walk loop seam repair:** `scripts/motion/take_gate.py` checks raw SOMA77 `.npz`/`.bvh` takes against prompt-implied physical invariants (`overhead`/`face`/`shoulder`/`chest` height relative to shoulder/head, `both`/`left`/`right` hand cues, floor reach, crouch depth, 180° turns, locomotion travel, frozen/teleport sanity) and runs automatically in `generate.py` as `quality_gate` metadata (`--strict` exits 1 on CLI; `--retries` defaults to `1` to automatically re-seed on a failed gate and keep the better take, `0` disables). `scripts/motion/looping.py` + `manny.py --job --loop` selects the best pose+velocity cycle window (`>= 45` frames), blends the residual seam to exact closure, and pins single-foot stance horizontally via `lock_blend_stance()` during the wrap blend while keeping root travel continuous. Verified on 8 real M16 jobs (7 passed; `push_heavy` flagged `chest_height -0.24 m < -0.16 m`), `loop-01` / `polish-01` (`tired_walk` `12.1/25.8 cm -> 0.00/0.00 cm`, `cp95 3.02/3.29 mm`; `guard` `10.5/38.3 cm -> 0.29/0.00 cm`, `cp95 3.67/4.21 mm`, all `loop_verified=True`), and headless UE 5.9 reload onto stock `SK_Mannequin` (`ue-verify-01`: `<= 0.00158 mm` compressed/component error, `0.0001 mm` extracted root-motion error across all 4 looped takes).

Verified with `M16/9111b0db` (bare plan matches `rolldamp-01/n_r075` at `0.0`; `profile: "legacy"` matches `M27/grounded` at `0.0`), `M16/952244c6`, `M19/guard` locomotion parity, fresh held-out `M16/adcb0a3c` (seed 211, `stop -> point`), `M16/af808333` (`point -> stop`, 90/90 -> 5/90 overlaps), and `blender -b --factory-startup --python-exit-code 1 -P test/motion_gesture_control_test.py`.

### Offline direction checks

`node scripts/motion/director/evaluate.mjs` emits the M35 baseline for 26 authored examples. `cases.mjs` specifies required wording, exclusions, exact overrides and control eligibility. `evaluate.mjs` binds a test profile by ID and revision; no free-text note grants controls. This is a specification suite, not a recognition score. The M34 editor remains separate.

`MOTION_REFERENCE_RUNS=/mnt/d/Supplydrop/Motion/runs node --test scripts/motion/director/gestures.test.mjs` verifies parsed equality against hash-pinned N, P and Q acting plans. Those three tests skip without the private fixtures. `gestures.mjs` recognizes only a narrow stationary right-hand grammar. Its return value is an offline proposal, not a validated rig or an execution request.

To compare the M37 rule candidate against the frozen baseline without any service or inference, run from the repository root:

```sh
node --input-type=module -e 'import {direct} from "./scripts/motion/director/direct.mjs"; import {evaluate} from "./scripts/motion/director/evaluate.mjs"; console.log(JSON.stringify(evaluate(direct),null,2))'
node --test scripts/motion/director/*.test.mjs
```

`node scripts/motion/director/challenge.mjs` reports the separate M38 probes. These deliberately include known failures and are not a green test suite. Preserve M37 as a baseline rather than tuning to these examples.

`direct()` returns a fresh snapshot, omission reasons and an optional proposal. A final wording override suppresses inherited controls. Its vocabulary is deliberately narrow. Do not treat the included English keyword checks as natural-language understanding or import authorization.

M39 `director/review.mjs` is independent of the keyword candidate. `briefFor()` selects only raw wording, medium, active notes, action vocabulary and an opaque request fingerprint. `preview()` accepts `{request, use, cue, action}` and produces text for inspection, never controls. An alternative `{request, hold}` returns only a conflict explanation with no usable snapshot. For example, walking while beckoning is valid text without a plan, while a required right hand in a sling needs clarification. `inspectRecipe()` compares an explicit, separate review of the revision, action, posture, right hand, stationary position, forward target and beckon count against fixed recipes and the full Manny target. Fingerprints catch stale comparisons, not impersonation. Handwritten examples do not establish semantic accuracy, rights, identity or permission to generate. No service consumes the brief.

`node scripts/motion/director/scenarios.mjs` compares baseline and handwritten direction for the same knife and draw across two actors and settings, plus gestures, a conflict, opt-outs and a temporary exception. No model, generator or user review was involved.

[Description-only trial](director/description-protocol.md): `node scripts/motion/director/descriptions.mjs` prints 24 synthetic briefs. Two bypass controls stay local. `node scripts/motion/director/assess.mjs < responses.json` checks a saved JSON array, prints every row and exits 1 on findings. It distinguishes invalid records, wrong suggestions, conflicts and abstentions. A clean structural report does **not** mean useful direction. No model is connected.

`node --test scripts/motion/lineage.test.mjs` exercises the M50 mesh history proposal with disposable prop and character drafts and mock steps. `imageHistory()` follows a finish ID back through mesh and cutout to its originating image, independently of the current form and picks. Unknown history returns `null`. The fixture simulates per-image records using a second write. It does not change how real drafts are stored or establish crash safety.

### M80: private local generation with Projects and Personas

`node scripts/motion/preview.mjs --briefs` serves `http://127.0.0.1:4382/`. **Generate now runs installed models**, only for permitted local evaluation. Use the setup and GPU gates above. No provider fallback or catalog writes. The optional `/sentries.png` example is a hash-pinned comparison, not part of your history.

`desk.suggest`: Optional external text request. Under Creative direction, review the prompt before choosing **Send to Pi** or **Send to Claude**. Uses that installed CLI's configured provider and account, not a local model. Only the displayed prompt goes on stdin, with no tools, persistent conversation or agent fallback. Pi's `--offline` limits startup checks, not inference. CLI configuration, provider retention and billing still apply. No send on typing, opening, loading, or generating. No suggestion for empty context or an existing override. Conflicts and invalid replies cannot be applied. **Use once** creates an editable override; a changed request discards the proposal. Generation is separate. Test with stand-ins, not private data.

`desk.generate`: Project and Persona are independent. Expand Creative direction to exclude either or edit the wording once. Generate freezes the current notes, revisions and seed. The browser shows recent results together per medium. Keep the seed fixed to compare edits, or change it to vary the same words. Reloading reconnects to the current job. Earlier text-only entries are retained separately. Explicit preference updates from a result affect future requests only. `node --test scripts/motion/{studio,direction,adapters}.test.mjs` checks the request boundary and resolver.

`desk.models`: Read the existing Models switches without changing the catalog. Offer installed, enabled, supported local image and mesh models on focus and revalidate on submission and before the chained mesh. A nonempty Windows WAL blocks visual generation rather than reading stale settings. GPT Image is the explicit remote exception: show the exact text, require Send, verify it on the server, use the existing ChatGPT-only Codex painter with no files. No API key, gated models or automatic fallback. For GPT Image the job seed is a reconstruction default, not an image seed; the image receipt records null. Remember choices per browser; keep actual model IDs on each new visual result. Legacy entries predate selection and used FLUX.2 and TRELLIS.2. HiDream requires 20 GiB free VRAM. Sound and Motion have one supported model each.

`desk.rig`: The private gesture viewer switches between pinned examples and the original full Manny on the same frame. Check the actual four-influence GLB attributes for any nonzero right index phalanx weight using stride-aware accessors. If none exists, warn that the mesh cannot point independently. Metacarpal assignment alone cannot drive that motion. A positive weight is not proof of correct registration or articulation.

`desk.rig`: Every new private Character reconstruction attempts a CPU Blender fit after the baked GLB is saved. Keep `asset.glb` usable even on interruption. Only offer `/results/<id>/rig` after writing `rig.glb` and its private `rig.json` receipt (surface, donor, clip and output hashes). A failed fit logs privately and leaves a static version. No rig for props, old assets, or reference-only jobs. Compare both N/Q takes with Original Manny or return to Static mesh. These are experimental stationary previews only. To run the real fit regression use `MOTION_TEST_BIND=1 TMPDIR=<fresh D: directory> node --test scripts/motion/rig.test.mjs`.

`desk.mesh`: Prop and Character first generate **reference PNGs** with FLUX.2 Klein 4B or HiDream-O1 and a neutral game-art wrapper. **Generate 3D mesh** runs both stages serially as separate linked jobs; **Reference image only** stops after drawing. Building another mesh uses the selected result’s ID, not the form or current image seed. An optional independent mesh seed varies reconstruction; keep earlier meshes selectable even after interruption. It verifies the PNG hash and original worker prompt against its drawing receipt, copies the exact image, removes the background with BiRefNet, then reconstructs with TRELLIS.2 or Pixal3D (draft, original seed by default). New builds use the regular Blender cleanup and bake: base color, normal, occlusion, roughness and metallic, at 2K/5k target for props or 4K/30k for characters. Both `/drafts` examples were baked separately from retained geometry and material channels. Older results stay unchanged. The local studio lights provide reflections without an external HDR. Static objects orbit about their geometry center. Animated previews follow horizontal pelvis travel without modifying the file. Requires idle compute and at least 18 GiB of free VRAM at each stage. The new sibling job’s `origin.json` records parent ID, SHA-256 and seed. Failure leaves the image available for retry. Show reference / Show 3D switches views without rebuilding. No automatic rigging, game scale or publication. Mesh cleanup writes intermediate files under the job only.

Sound uses Stable Audio 3 Medium (4 seconds). Motion uses Kimodo (3 seconds, 30 Hz, one take) and full Manny for body motion, not the authored N/Q hand plans. No automatic interpretation. All are cold starts, potentially several minutes. One job at a time, with the M16 lock and GPU checks. Weights come from the already installed offline caches. `creativeDesk` holds browser-local history and notes. `D:/Supplydrop/Motion/runs/M80/assets/<id>/` holds the worker request, logs and outputs separately. Hiding a result or clearing browser storage does not remove those files. Do not share this scratch directory.

**Checking Motion wording without running a model.** The desk preserves the reviewed text. The Motion parser strips surrounding whitespace and one final period. The desk also enforces the original 500 UTF-16 unit cap and ordinary spaces. Node and Python may recognize different Unicode characters, so use the target Python, not just the system interpreter, to check a proposed sentence. From the repository root this calls only argument parsing with synthetic options:

```sh
printf '%s' '  Turn left.  ' | "$HOME/.local/share/asset-gen/kimodo/.venv/bin/python" -B -c '
import sys
from scripts.motion.generate import request
print(repr(request(["--target", "SKM_Manny", "--local-evaluation", "--seed", "0", "--", sys.stdin.read()])["prompt"]))'
```

This prints `'Turn left'`. Do not run `generate.py` as the entry point to check wording. A successful parse grants no rights or permission to generate. It also says nothing about whether the model understands the instruction.

### M31: Projects and Personas preview

`node scripts/motion/preview.mjs --context` serves a disposable local text preview at `http://127.0.0.1:4381/`. No Manny, catalog or real generation endpoint is needed. Pin the sample prop, switch projects and verify the persona and pin remain unchanged. Turn off both layers to see only the original request. A reload resets the demo.

## M14: local comparison only

Run `node scripts/motion/preview.mjs` with the existing `web` dependencies. Open http://127.0.0.1:4374/ on this machine. Ctrl+C stops it. The build substitutes `Preview.tsx` for Browse's entry in memory, not in `web/dist`. Requires the exact private M07/cm GLBs, M12/clips animation-only FBXs and M12 proof skeleton under `D:/Supplydrop/Motion/runs`. No assets ship in Git.

Switch takes at a shared fraction of playback. Travel follows the character over a moving grid; Stationary removes horizontal travel for viewing only. Both export the original travelling FBX. The default target is the verified full Manny fixture. The optional skeleton check hashes a local `.uasset` in the browser, not an Unreal project inspection. Only identical bytes pass. After confirming local evaluation rights, each export creates a new file under `M14/exports`. This is not a licensing determination, a loop or an automatic Unreal import.
