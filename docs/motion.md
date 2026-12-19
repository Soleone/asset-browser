# Motion: from a character to a playable animation

Motion is an experimental part of Supplydrop. The goal is to let you start with a character, describe what it should do, judge the movement **on that character**, and take the result into a game without replacing your rig.

**Available now:** a local comparison of two prepared idle-to-walk transitions on full Unreal Manny, with animation-only FBX export. **Not yet available in Browse:** generating new takes, saving a motion library or rigging your own creature. The generation and rigging experiments run separately.

For the reasoning behind the workflow, see [Generative animation field notes](generative-animation.md). For experiment commands, see [Motion scripts](../scripts/motion/README.md).

## Try the comparison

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

The following are design goals, **not controls in the current preview**.

### 1. Animate a character you already have

Select a compatible character in Browse and ask for something like *“A tired guard straightens up, hesitates, then walks cautiously down a corridor.”* Choose duration, seed and number of variations. Before spending GPU time, Motion should explain whether it can use this character and whether the local model is ready.

Generation should show progress and allow cancellation. Each take should keep the original motion and recipe alongside the version fitted to your character. Compare takes at the same point, inspect flagged foot or hand problems, keep a favorite and discard the rest. Come back tomorrow, reopen that take and export it without generating it again.

**This is the next milestone.** It starts with local humanoid locomotion on the verified Manny target. The test is whether a new prompt makes it through that whole journey. Replaying the two prepared clips does not count.

### 2. Bring a generated mesh to life

Start with a generated wolf, choose a canine skeleton family, inspect the joint placement and adjust the fit. Try the same known idle, walk and run before asking for new movement. If the elbow bends in the wrong place, fix the joint. If the belly follows the paw, fix the weights. If a short-legged animal sinks into the floor, adapt the stride and contacts.

Save the rigged body separately from the motion set. The value is being able to reuse a good set on the next creature without pretending all bodies have identical proportions.

### 3. Build a coherent motion set

Start with clips you have permission to use. Audition **idle → walk → run → stop** as a sequence. Find the missing action or awkward transition, then generate or repair just that piece. A guard carrying a heavy shield should not suddenly swing both arms freely because a technically compatible run was available.

A kept take should remember its source, usage restrictions, skeleton, generation settings, corrections, root policy and checks. That makes it possible to distinguish an imported reference from a generated variation, compare styles and recover the original after an unsuccessful edit.

The intended order is real generation first, then a persistent motion library, then guided creature fitting. More advanced work includes contact and loop repair, constrained actions, video capture and searching by movement rather than filenames. None of these require sending a private library to a hosted service.
