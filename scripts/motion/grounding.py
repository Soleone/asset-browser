"""Root-cause mesh-surface floor grounding and analytical hand floor clamping for Manny."""
import math

import bpy
import numpy as np
from mathutils import Vector


def region_vertex_indices(mesh, prefixes):
    """Return vertex indices whose dominant weight group starts with any of prefixes."""
    out = []
    groups = mesh.vertex_groups
    for v in mesh.data.vertices:
        if not v.groups:
            continue
        dom = max(v.groups, key=lambda g: g.weight).group
        if groups[dom].name.startswith(prefixes):
            out.append(v.index)
    return np.array(out, dtype=np.int32)


def hand_vertex_indices(mesh, side):
    """Return vertex indices dominated by hand or digit bones on the given side ('l' or 'r')."""
    prefixes = tuple(f'{part}_{side}' for part in ('hand',)) + tuple(
        f'{finger}_0{i}_{side}' for finger in ('index', 'middle', 'ring', 'pinky') for i in (1, 2, 3)
    ) + tuple(f'thumb_0{i}_{side}' for i in (1, 2, 3))
    return region_vertex_indices(mesh, prefixes)


def evaluated_world_verts(mesh):
    """Evaluate deformed mesh vertices in world space as an (N, 3) float32 numpy array."""
    deps = bpy.context.evaluated_depsgraph_get()
    obj = mesh.evaluated_get(deps)
    verts = np.empty(len(obj.data.vertices) * 3, dtype=np.float32)
    obj.data.vertices.foreach_get('co', verts)
    verts = verts.reshape(-1, 3)
    mw = np.array(obj.matrix_world, dtype=np.float32)
    return verts @ mw[:3, :3].T + mw[:3, 3]


def _set_local_from_world_rot(pbone, desired_world_rot):
    """Set a pose bone's local quaternion so its pose matrix rotation matches desired_world_rot."""
    # pose_matrix = rig_mw @ (parent_pose @ rest_rel @ local_basis)
    arm_mw = pbone.id_data.matrix_world.to_quaternion()
    if pbone.parent is not None:
        parent_pose = arm_mw @ pbone.parent.matrix.to_quaternion()
        rest_rel = pbone.parent.bone.matrix_local.to_quaternion().inverted() @ pbone.bone.matrix_local.to_quaternion()
    else:
        parent_pose = arm_mw
        rest_rel = pbone.bone.matrix_local.to_quaternion()
    return (parent_pose @ rest_rel).inverted() @ desired_world_rot


def solve_two_bone_elbow(shoulder, current_elbow, target_wrist, upper_len, lower_len):
    """Analytical two-bone IK preserving the existing elbow bend plane without flips."""
    span = target_wrist - shoulder
    eps = 1e-4
    min_d = abs(upper_len - lower_len) + eps
    max_d = upper_len + lower_len - eps
    dist = max(min_d, min(max_d, span.length))
    direction = span.normalized() if span.length > 1e-6 else Vector((0, 0, -1))
    x = (upper_len * upper_len - lower_len * lower_len + dist * dist) / (2.0 * dist)
    h_sq = max(0.0, upper_len * upper_len - x * x)
    # Use current elbow offset perpendicular to target span as the pole direction.
    cur_off = current_elbow - shoulder
    perp = cur_off - direction * cur_off.dot(direction)
    if perp.length < 1e-6:
        fallback = Vector((0, -1, 0))
        perp = fallback - direction * fallback.dot(direction)
        if perp.length < 1e-6:
            fallback = Vector((1, 0, 0))
            perp = fallback - direction * fallback.dot(direction)
    perp.normalize()
    new_elbow = shoulder + direction * x + perp * math.sqrt(h_sq)
    new_wrist = shoulder + direction * dist
    return new_elbow, new_wrist


def ground_feet(rig, mesh, frame_start, frame_end, margin=0.0, foot_indices=None):
    """Lift pelvis along world +Z per frame whenever foot/ball/toe vertices dip below margin."""
    if foot_indices is None:
        foot_indices = region_vertex_indices(mesh, ('foot_', 'ball_'))
    if not len(foot_indices):
        return []
    pelvis = rig.pose.bones['pelvis']
    arm_rot_inv = rig.matrix_world.to_quaternion().inverted()
    pelvis_local_up = pelvis.bone.matrix_local.to_quaternion().inverted() @ arm_rot_inv @ Vector((0, 0, 1))
    scene = bpy.context.scene
    lifted = []
    for frame in range(frame_start, frame_end + 1):
        scene.frame_set(frame)
        verts = evaluated_world_verts(mesh)
        min_z = float(verts[foot_indices, 2].min())
        if min_z < margin:
            dz = margin - min_z
            pelvis.location = pelvis.location + pelvis_local_up * dz
            pelvis.keyframe_insert('location', frame=frame)
            lifted.append((frame, dz))
    return lifted


def _lift_hand_frame(rig, side, dz):
    """Apply two-bone analytical IK to lift one wrist by dz in world +Z, preserving hand world orientation."""
    mw = rig.matrix_world
    ua = rig.pose.bones[f'upperarm_{side}']
    la = rig.pose.bones[f'lowerarm_{side}']
    ha = rig.pose.bones[f'hand_{side}']
    shoulder = mw @ ua.head
    elbow = mw @ la.head
    wrist = mw @ ha.head
    upper_len = (elbow - shoulder).length
    lower_len = (wrist - elbow).length
    target_wrist = wrist + Vector((0, 0, dz))
    new_elbow, new_wrist = solve_two_bone_elbow(shoulder, elbow, target_wrist, upper_len, lower_len)

    old_ua_dir = (elbow - shoulder).normalized()
    new_ua_dir = (new_elbow - shoulder).normalized()
    old_la_dir = (wrist - elbow).normalized()
    new_la_dir = (new_wrist - new_elbow).normalized()

    arm_q = mw.to_quaternion()
    hand_world_q = arm_q @ ha.matrix.to_quaternion()
    ua_world_q = arm_q @ ua.matrix.to_quaternion()
    la_world_q = arm_q @ la.matrix.to_quaternion()

    prev_ua = ua.rotation_quaternion.copy()
    prev_la = la.rotation_quaternion.copy()
    prev_ha = ha.rotation_quaternion.copy()

    # Rotate upperarm minimally to point at new_elbow.
    ua_rot = old_ua_dir.rotation_difference(new_ua_dir)
    ua_q = _set_local_from_world_rot(ua, ua_rot @ ua_world_q)
    if ua_q.dot(prev_ua) < 0:
        ua_q = -ua_q
    ua.rotation_quaternion = ua_q
    bpy.context.view_layer.update()

    # Re-read lowerarm's carried world direction after upperarm change, then swing to new_wrist.
    cur_la_dir = ((mw @ ha.head) - (mw @ la.head)).normalized()
    cur_la_world_q = arm_q @ la.matrix.to_quaternion()
    la_rot = cur_la_dir.rotation_difference(new_la_dir)
    la_q = _set_local_from_world_rot(la, la_rot @ cur_la_world_q)
    if la_q.dot(prev_la) < 0:
        la_q = -la_q
    la.rotation_quaternion = la_q
    bpy.context.view_layer.update()

    # Preserve original world palm orientation so fingers stay flat/aligned with the floor.
    ha_q = _set_local_from_world_rot(ha, hand_world_q)
    if ha_q.dot(prev_ha) < 0:
        ha_q = -ha_q
    ha.rotation_quaternion = ha_q
    bpy.context.view_layer.update()


def clamp_hands_to_floor(rig, mesh, frame_start, frame_end, margin=0.0, hand_indices=None, max_iters=4):
    """Raise only the dipping hand via two-bone arm IK when hand/finger vertices dip below margin."""
    if hand_indices is None:
        hand_indices = {side: hand_vertex_indices(mesh, side) for side in ('l', 'r')}
    scene = bpy.context.scene
    results = {'l': [], 'r': []}
    for side in ('l', 'r'):
        idx = hand_indices[side]
        if not len(idx):
            continue
        ua = rig.pose.bones[f'upperarm_{side}']
        la = rig.pose.bones[f'lowerarm_{side}']
        ha = rig.pose.bones[f'hand_{side}']
        for frame in range(frame_start, frame_end + 1):
            scene.frame_set(frame)
            verts = evaluated_world_verts(mesh)
            min_z = float(verts[idx, 2].min())
            if min_z >= margin:
                continue
            total_lift = 0.0
            for _ in range(max_iters):
                dz = margin - min_z
                if dz <= 1e-4:
                    break
                _lift_hand_frame(rig, side, dz)
                total_lift += dz
                verts = evaluated_world_verts(mesh)
                min_z = float(verts[idx, 2].min())
                if min_z >= margin - 1e-4:
                    break
            for bone in (ua, la, ha):
                bone.keyframe_insert('rotation_quaternion', frame=frame)
            results[side].append((frame, total_lift, margin - min_z))
    return results
