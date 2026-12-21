"""Export prepared actions and per-frame pose oracles for playback tests."""
import json
import sys
from pathlib import Path

import bpy
from mathutils import Matrix

stock = '--stock' in sys.argv[sys.argv.index('--') + 1:]
out = Path(sys.argv[-1])
out.mkdir()
scene = bpy.context.scene
rig = scene.objects['SKM_Manny']
mesh, = [o for o in scene.objects if o.type == 'MESH' and o.find_armature() == rig]
rig.name = 'Armature'  # UE's FBX importer strips this wrapper instead of adding a second root.
bpy.ops.object.select_all(action='DESELECT')
for obj in (rig, mesh):
    obj.select_set(True)
bpy.context.view_layer.objects.active = rig
assert scene.render.fps == 30 and len(rig.data.bones) == 161
names = 'root pelvis head hand_l hand_r ball_l ball_r'.split()
if '--job' in sys.argv[sys.argv.index('--') + 1:]:
    assert stock, 'Job export requires --stock'
    metrics = json.loads(Path(bpy.data.filepath).with_name('metrics.json').read_text())
    assert 1 <= len(metrics) <= 4 and list(metrics) == [f'Motion{i+1:02}' for i in range(len(metrics))]
    actions = {name: bpy.data.actions[name] for name in metrics}
else:
    actions = {f'Take{seed}': bpy.data.actions[f'transition-{seed}'] for seed in (17, 41)}
for take, action in actions.items():
    rig.animation_data.action = action
    rig.animation_data.action_slot = action.slots[0]
    scene.frame_start, scene.frame_end = map(int, action.frame_range)
    samples = []
    for frame in range(scene.frame_start, scene.frame_end + 1):
        scene.frame_set(frame)
        samples.append({name: tuple(rig.matrix_world @ rig.pose.bones[name].head) for name in names})
    scene.frame_set(scene.frame_start)
    base = out / take
    base.with_suffix('.json').write_text(json.dumps(samples))
    bpy.ops.export_scene.gltf(filepath=str(base.with_suffix('.glb')), use_selection=True,
                              export_materials='NONE', export_animation_mode='ACTIVE_ACTIONS',
                              export_frame_range=True, export_anim_slide_to_zero=True,
                              export_all_influences=True)

# Unreal strips the Armature wrapper, so its unit conversion would be lost. Bake cm
# into mesh, bind and keyed translations together, leaving object scales at one.
if stock:
    mesh.select_set(False)  # Animation-only FBX; GLB preview above still needs the mesh.
scene.unit_settings.scale_length = .01
for obj in (mesh, rig):
    obj.data.transform(Matrix.Scale(100, 4))
for take, action in actions.items():
    for curve in action.layers[0].strips[0].channelbags[0].fcurves:
        if curve.data_path.endswith('.location'):
            for key in curve.keyframe_points:
                key.co_ui.y *= 100
            curve.update()
    rig.animation_data.action = action
    rig.animation_data.action_slot = action.slots[0]
    scene.frame_start, scene.frame_end = map(int, action.frame_range)
    scene.frame_set(scene.frame_start)
    bpy.ops.export_scene.fbx(filepath=str(out / f'{take}.fbx'), use_selection=True,
                             # Restore Manny's local axes before UE applies stock bone translations.
                             primary_bone_axis='Z' if stock else 'Y', secondary_bone_axis='X',
                             add_leaf_bones=False, bake_anim_use_all_actions=False,
                             bake_anim_use_nla_strips=False, bake_anim_simplify_factor=0,
                             mesh_smooth_type='FACE', use_mesh_modifiers=False)
