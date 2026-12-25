"""Turns saved motions into FBX files that Unreal imports onto UE5 Manny, in Blender: fbx.py -- <clip.glb> <out.fbx> [...]
Also writes <out>.json, where every bone should be in Unreal at rest and on every frame, for unreal/import_generated.py to compare."""
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Quaternion

raw = [Path(arg) for arg in sys.argv[sys.argv.index('--') + 1:]]
if not raw or len(raw) % 2:
    raise SystemExit('Expected pairs of <clip.glb> <out.fbx>')
pairs = list(zip(raw[0::2], raw[1::2]))
FPS = 30
# Unreal is left-handed: the same place and turn with Y the other way around.
MIRROR = Matrix.Diagonal((1, -1, 1))
# Every bone's own axes are a quarter turn apart in the two.
BONE_AXES = Quaternion((1, 0, 0), math.radians(90))


def export_clip(clip, out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = FPS
    bpy.ops.import_scene.gltf(filepath=str(clip))
    rig, = [o for o in scene.objects if o.type == 'ARMATURE']
    rig.name = 'Armature'  # Unreal drops a wrapper with this name; any other becomes a second root bone.
    action = rig.animation_data.action
    scene.frame_start, scene.frame_end = map(round, action.frame_range)

    def in_unreal(matrix):
        world = rig.matrix_world @ matrix
        x, y, z = world.to_translation()
        turn = (MIRROR @ world.to_3x3().normalized() @ MIRROR).to_quaternion() @ BONE_AXES
        return [100 * x, -100 * y, 100 * z, turn.x, turn.y, turn.z, turn.w]

    frames = []
    for frame in range(scene.frame_start, scene.frame_end + 1):
        scene.frame_set(frame)
        frames.append({bone.name: in_unreal(bone.matrix) for bone in rig.pose.bones})
    rest = {bone.name: in_unreal(bone.matrix_local) for bone in rig.data.bones}
    out.with_suffix('.json').write_text(json.dumps({'fps': FPS, 'rest': rest, 'frames': frames}))

    # Dropping the wrapper would also drop its unit conversion, so the bones and their keys become centimeters themselves.
    scene.unit_settings.scale_length = .01
    rig.data.transform(Matrix.Scale(100, 4))
    for curve in action.layers[0].strips[0].channelbags[0].fcurves:
        if curve.data_path.endswith('.location'):
            for key in curve.keyframe_points:
                key.co_ui.y *= 100
            curve.update()
    rig.update_tag()  # Without it the export plays the bones at their old size.
    scene.frame_set(scene.frame_start)
    bpy.ops.object.select_all(action='DESELECT')
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    # Z and X are the bone axes of Unreal's Manny. With Blender's own, his feet end up 22 cm off.
    bpy.ops.export_scene.fbx(filepath=str(out), use_selection=True, primary_bone_axis='Z', secondary_bone_axis='X',
                             add_leaf_bones=False, bake_anim_use_all_actions=False, bake_anim_use_nla_strips=False,
                             bake_anim_simplify_factor=0)


for clip, out in pairs:
    export_clip(clip, out)
