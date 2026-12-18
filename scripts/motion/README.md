# Motion experiments (local only)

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

## Manny proof

Use a private `$run` with full Manny plus matching reference `walk.glb` from `prepare.mjs`. Generate 4 s Kimodo SOMA RP v1.2 takes `idle`, `walk` and `swing` each with `--seed 17` and `--seed 41`, `--bvh --bvh_standard_tpose --output "$run/$kind-$seed"`. Keep the NPZ beside each BVH. Use 30 Hz and the six-channel SOMA77 contact format. Ensure space for ~320 MiB of sampled vertices. Use a new output folder.

```sh
"$G/blender" -b -t 4 --factory-startup --disable-autoexec --python-exit-code 1 --python scripts/motion/manny.py -- "$run" "$run/takes"
LIBGL_ALWAYS_SOFTWARE=1 MESA_SHADER_CACHE_DISABLE=true "$G/trellis2/env/bin/python" scripts/motion/manny_preview.py "$run/takes"
```

`manny.blend` stores actions with root travel. The comparison removes that travel for display and holds the last frame of shorter takes. Contact drift is horizontal ball displacement between consecutive labeled frames. Transition support is pinned for ten frames by translating the root, not full-body IK. No corrective bone drivers, weapon or UE import here.

Pass a previous takes folder as the second argument to `manny_preview.py` for paired before/after transitions instead of swings. The script won't overwrite `compare.mp4`. Arm clearance is tuned to these idle and walk clips. `hand_overlap_frames` gives zero-based frames with intersections between dominant-weight hand/finger and torso/leg regions, not an exhaustive collision check.
