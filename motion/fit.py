"""Puts a raw Kimodo take on UE5 Manny in Blender: fit.py -- <take> <body.glb> [--loop]
<take> is one that generate.py wrote, without its extension, and <body.glb> is Manny. Writes <take>.glb with the motion on
Manny's skeleton, and adds a warning to <take>.json when a hand still sinks into the body.
With --loop it keeps the part that repeats best and ends it in the pose it starts with, so it plays on without a jump."""
import json
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector

sys.path.insert(0, str(Path(__file__).parent))
from grounding import (clamp_hands_to_floor, compact, dominant_group_names, evaluated_world_verts, ground_feet,
                       hand_vertex_indices, region_faces, region_vertex_indices, resolve_hand_collisions, tree)
from looping import bvh_joint_names, close_loop, find_loop_window, lock_blend_stance

args = sys.argv[sys.argv.index('--') + 1:]
take, body = map(Path, args[:2])
loop = args[2:] == ['--loop']
ARM_CLEARANCE = 5
WRIST_LIMIT = 60
# A larger swing gets every hand out of the body, but turns hands held at the chest into elbows stuck out.
HAND_SWING = 16
LOOP_GAP = .15
HAND = ('hand', 'index', 'middle', 'ring', 'thumb', 'pinky')

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 30
bpy.ops.import_scene.gltf(filepath=str(body))
rig, = [o for o in scene.objects if o.type == 'ARMATURE']
mesh, = [o for o in scene.objects if o.type == 'MESH' and o.find_armature() == rig]

mapping = {'pelvis': 'Hips', 'spine_01': 'Spine1', 'spine_02': 'Spine2', 'spine_03': 'Chest',
           'neck_01': 'Neck1', 'neck_02': 'Neck2', 'head': 'Head'}
children = {}
for side, prefix in [('l', 'Left'), ('r', 'Right')]:
    for chain in [(('clavicle', 'Shoulder'), ('upperarm', 'Arm'), ('lowerarm', 'ForeArm'), ('hand', 'Hand')),
                  (('thigh', 'Leg'), ('calf', 'Shin'), ('foot', 'Foot'), ('ball', 'ToeBase'))]:
        names = [f'{name}_{side}' for name, _ in chain]
        children.update(zip(names, names[1:]))
        for name, (_, joint) in zip(names, chain):
            mapping[name] = prefix + joint


def rest(armature, name):
    return armature.data.bones[name].head_local


def leg_length(armature, names):
    return sum((rest(armature, a) - rest(armature, b)).length for a, b in zip(names, names[1:]))


def palm_frame(armature, wrist, middle, index, pinky):
    forward = (rest(armature, middle) - rest(armature, wrist)).normalized()
    normal = forward.cross(rest(armature, index) - rest(armature, pinky)).normalized()
    return Matrix((forward, normal.cross(forward), normal)).transposed().to_quaternion()


def retarget(file):
    """Manny's root, pelvis and bone rotations for every frame of a take."""
    bpy.ops.import_anim.bvh(filepath=str(file), axis_forward='-Z', axis_up='Y', global_scale=.01)
    src = bpy.context.object
    with np.load(file.with_suffix('.npz')) as data:
        path = data['smooth_root_pos'][:, [0, 2]]
    scale = leg_length(rig, ['thigh_l', 'calf_l', 'foot_l']) / leg_length(src, ['LeftLeg', 'LeftShin', 'LeftFoot'])
    # Align each limb's rest direction before applying source world rotations.
    correction = {}
    for name, child in children.items():
        a = rest(rig, child) - rest(rig, name)
        b = rest(src, mapping[child]) - rest(src, mapping[name])
        correction[name] = a.rotation_difference(b)
    # The hand has no mapped child. Use knuckles to recover palm direction and roll.
    for side, prefix in [('l', 'LeftHand'), ('r', 'RightHand')]:
        target = palm_frame(rig, f'hand_{side}', f'middle_01_{side}', f'index_01_{side}', f'pinky_01_{side}')
        source = palm_frame(src, prefix, prefix + 'Middle2', prefix + 'Index2', prefix + 'Pinky2')
        correction[f'hand_{side}'] = source @ target.inverted()
    travel = path * [scale, -scale]
    travel -= travel[0].copy()
    poses = []
    for i, xy in enumerate(travel):
        scene.frame_set(i + 1)
        delta = {'root': Quaternion()}
        local = {}
        for bone in rig.data.bones:
            if bone.name == 'root':
                continue
            parent = delta[bone.parent.name]
            if bone.name not in mapping:
                delta[bone.name] = parent
                continue
            joint = src.pose.bones[mapping[bone.name]]
            rotation = joint.matrix.to_quaternion() @ joint.bone.matrix_local.to_quaternion().inverted()
            delta[bone.name] = rotation @ correction.get(bone.name, Quaternion())
            if bone.name.startswith(('upperarm_', 'lowerarm_', 'hand_')):
                axis = delta['spine_03'] @ Vector((0, 1, 0))
                angle = np.radians(-ARM_CLEARANCE if bone.name.endswith('_l') else ARM_CLEARANCE)
                delta[bone.name] = Quaternion(axis, angle) @ delta[bone.name]
            # Limit wrist flexion without discarding palm roll.
            if bone.name.startswith('hand_'):
                wrist = rest(rig, bone.name)
                forearm = parent @ (wrist - rest(rig, bone.parent.name))
                palm = delta[bone.name] @ (rest(rig, 'middle_01_' + bone.name[-1]) - wrist)
                align = palm.rotation_difference(forearm)
                if align.angle > np.radians(WRIST_LIMIT):
                    delta[bone.name] = Quaternion(align.axis, align.angle - np.radians(WRIST_LIMIT)) @ delta[bone.name]
            bind = bone.matrix_local.to_quaternion()
            local[bone.name] = bind.inverted() @ parent.inverted() @ delta[bone.name] @ bind
        root = Vector((*xy, 0))
        pelvis = src.pose.bones['Hips'].head * scale - root - rest(rig, 'pelvis')
        # Transfer vertical displacement, not the source hip socket height.
        pelvis.z = (src.pose.bones['Hips'].head.z - rest(src, 'Hips').z) * scale
        poses.append((root, pelvis, local))
    source_action = src.animation_data.action
    bpy.data.objects.remove(src, do_unlink=True)
    bpy.data.actions.remove(source_action)
    return poses


def bake(name, poses):
    action = bpy.data.actions.new(name)
    rig.animation_data.action = action
    previous = {}
    for frame, (root, pelvis, rotations) in enumerate(poses, 1):
        for key, shift in [('root', root), ('pelvis', pelvis)]:
            bone = rig.pose.bones[key]
            bone.location = bone.bone.matrix_local.to_quaternion().inverted() @ shift
            bone.keyframe_insert('location', frame=frame)
        for key, q in rotations.items():
            bone = rig.pose.bones[key]
            if key in previous and previous[key].dot(q) < 0:
                q = -q
            previous[key] = q
            bone.rotation_quaternion = q
            bone.keyframe_insert('rotation_quaternion', frame=frame)


dominant = dominant_group_names(mesh)
feet = {side: region_vertex_indices(mesh, (f'foot_{side}', f'ball_{side}'), dom_names=dominant) for side in 'lr'}
hands = {side: hand_vertex_indices(mesh, side, dom_names=dominant) for side in 'lr'}
hand_faces = {side: region_faces(mesh, HAND, suffix=f'_{side}', dom_names=dominant) for side in 'lr'}
body_faces = region_faces(mesh, ('pelvis', 'spine', 'thigh', 'calf'), dom_names=dominant)
body_faces += region_faces(mesh, ('neck', 'head'), dom_names=dominant)


def touching_frames(count):
    """How many frames have a hand inside the body."""
    touching = 0
    parts = [compact(faces) for faces in hand_faces.values()]
    whole = compact(body_faces)
    for frame in range(1, count + 1):
        scene.frame_set(frame)
        verts = evaluated_world_verts(mesh)
        body = tree(verts, whole)
        touching += any(tree(verts, part).overlap(body) for part in parts)
    return touching


def fit(file):
    """Bakes a take as the current action. Gives its frames, how many still have a hand in the body, and how far apart
    the start and end of a loop were before they were blended."""
    poses = retarget(file)
    if loop:
        with np.load(file.with_suffix('.npz')) as data:
            window = find_loop_window(data['posed_joints'], data['smooth_root_pos'], bvh_joint_names(file))
            contacts = data['foot_contacts'][:, [1, 4]]
        poses, contacts = close_loop(poses, contacts, window['start'], window['end'])
    count = len(poses)
    bake(file.stem, poses)
    # Feet first, so moving a leg never pushes a thigh into a hand. Then hands off the body, then off the floor.
    ground_feet(rig, mesh, 1, count, foot_indices=feet)
    if loop:
        lock_blend_stance(rig, contacts)
    resolve_hand_collisions(rig, mesh, 1, count, body_faces, hand_faces, max_deg=HAND_SWING, partial=False)
    clamp_hands_to_floor(rig, mesh, 1, count, hand_indices=hands)
    return count, touching_frames(count), window['window_seam_m'] if loop else 0


rig.animation_data_clear()
rig.animation_data_create()
for bone in rig.pose.bones:
    bone.rotation_mode = 'QUATERNION'
    bone.location = (0, 0, 0)
    bone.rotation_quaternion = Quaternion()
    bone.scale = (1, 1, 1)
count, touching, gap = fit(take.with_suffix('.bvh'))
result = json.loads(take.with_suffix('.json').read_text())
if touching:
    result['warnings'].append(f'A hand sinks into the body for {touching / 30:.1f} s.')
if gap > LOOP_GAP:
    result['warnings'].append("Doesn't repeat cleanly.")
take.with_suffix('.json').write_text(json.dumps(result))
scene.frame_start, scene.frame_end = 1, count
scene.frame_set(1)
bpy.ops.object.select_all(action='DESELECT')
for obj in (rig, mesh):
    obj.select_set(True)
bpy.context.view_layer.objects.active = rig
bpy.ops.export_scene.gltf(filepath=str(take.with_suffix('.glb')), use_selection=True, export_materials='NONE',
                          export_animation_mode='ACTIVE_ACTIONS', export_frame_range=True,
                          export_anim_slide_to_zero=True, export_all_influences=True)
