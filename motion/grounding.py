"""Root-cause mesh-surface floor grounding, analytical limb IK clamping, and hand collision clearance for Manny."""
import math

import bpy
import numpy as np
from mathutils import Quaternion, Vector
from mathutils.bvhtree import BVHTree


def dominant_group_names(mesh):
    """Return dominant vertex group name per mesh vertex (empty string if unweighted)."""
    groups = mesh.vertex_groups
    return [groups[max(v.groups, key=lambda g: g.weight).group].name if v.groups else '' for v in mesh.data.vertices]


def region_vertex_indices(mesh, prefixes, dom_names=None):
    """Return vertex indices whose dominant weight group starts with any of prefixes."""
    if dom_names is None:
        dom_names = dominant_group_names(mesh)
    return np.array([i for i, name in enumerate(dom_names) if name.startswith(prefixes)], dtype=np.int32)


def hand_vertex_indices(mesh, side, dom_names=None):
    """Return vertex indices dominated by hand, metacarpal, thumb, or finger bones on side ('l' or 'r')."""
    if dom_names is None:
        dom_names = dominant_group_names(mesh)
    prefixes = ('hand', 'index', 'middle', 'ring', 'pinky', 'thumb')
    suffix = f'_{side}'
    return np.array(
        [i for i, name in enumerate(dom_names) if name.startswith(prefixes) and name.endswith(suffix)],
        dtype=np.int32,
    )


def region_faces(mesh, prefixes, suffix=None, dom_names=None):
    """Return polygon vertex tuples whose dominant weight group matches prefixes (and optional suffix)."""
    if dom_names is None:
        dom_names = dominant_group_names(mesh)
    selected = [
        name.startswith(prefixes) and (suffix is None or name.endswith(suffix))
        for name in dom_names
    ]
    return [p.vertices[:] for p in mesh.data.polygons if all(selected[i] for i in p.vertices)]


def compact(faces):
    """The vertices faces use, and the faces counted among those: a tree built from only these is many times faster."""
    used, inverse = np.unique(np.array([list(face) for face in faces], dtype=np.int32), return_inverse=True)
    return used, inverse.reshape(-1, 3).tolist()


def tree(verts, part):
    used, faces = part
    return BVHTree.FromPolygons(verts[used].tolist(), faces, all_triangles=True)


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
    arm_mw = pbone.id_data.matrix_world.to_quaternion()
    if pbone.parent is not None:
        parent_pose = arm_mw @ pbone.parent.matrix.to_quaternion()
        rest_rel = pbone.parent.bone.matrix_local.to_quaternion().inverted() @ pbone.bone.matrix_local.to_quaternion()
    else:
        parent_pose = arm_mw
        rest_rel = pbone.bone.matrix_local.to_quaternion()
    return (parent_pose @ rest_rel).inverted() @ desired_world_rot


def solve_two_bone_elbow(shoulder, current_elbow, target_wrist, upper_len, lower_len):
    """Analytical two-bone IK preserving the existing bend plane without flips."""
    span = target_wrist - shoulder
    eps = 1e-4
    min_d = abs(upper_len - lower_len) + eps
    max_d = upper_len + lower_len - eps
    dist = max(min_d, min(max_d, span.length))
    direction = span.normalized() if span.length > 1e-6 else Vector((0, 0, -1))
    x = (upper_len * upper_len - lower_len * lower_len + dist * dist) / (2.0 * dist)
    h_sq = max(0.0, upper_len * upper_len - x * x)
    # Use current mid-joint offset perpendicular to target span as the pole direction.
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


def _lift_chain_frame(rig, chain, side, dz):
    """Apply two-bone analytical IK to lift one chain's end joint by dz in world +Z, preserving end orientation."""
    upper_name, lower_name, end_name = (f'{part}_{side}' for part in chain)
    mw = rig.matrix_world
    ua = rig.pose.bones[upper_name]
    la = rig.pose.bones[lower_name]
    ea = rig.pose.bones[end_name]
    root = mw @ ua.head
    mid = mw @ la.head
    end = mw @ ea.head
    upper_len = (mid - root).length
    lower_len = (end - mid).length
    target_end = end + Vector((0, 0, dz))
    new_mid, new_end = solve_two_bone_elbow(root, mid, target_end, upper_len, lower_len)

    old_ua_dir = (mid - root).normalized()
    new_ua_dir = (new_mid - root).normalized()
    new_la_dir = (new_end - new_mid).normalized()

    arm_q = mw.to_quaternion()
    end_world_q = arm_q @ ea.matrix.to_quaternion()
    ua_world_q = arm_q @ ua.matrix.to_quaternion()

    prev_ua = ua.rotation_quaternion.copy()
    prev_la = la.rotation_quaternion.copy()
    prev_ea = ea.rotation_quaternion.copy()

    # Rotate upper bone minimally to point at new_mid.
    ua_rot = old_ua_dir.rotation_difference(new_ua_dir)
    ua_q = _set_local_from_world_rot(ua, ua_rot @ ua_world_q)
    if ua_q.dot(prev_ua) < 0:
        ua_q = -ua_q
    ua.rotation_quaternion = ua_q
    bpy.context.view_layer.update()

    # Re-read lower bone's carried world direction after upper change, then swing to new_end.
    cur_la_dir = ((mw @ ea.head) - (mw @ la.head)).normalized()
    cur_la_world_q = arm_q @ la.matrix.to_quaternion()
    la_rot = cur_la_dir.rotation_difference(new_la_dir)
    la_q = _set_local_from_world_rot(la, la_rot @ cur_la_world_q)
    if la_q.dot(prev_la) < 0:
        la_q = -la_q
    la.rotation_quaternion = la_q
    bpy.context.view_layer.update()

    # Preserve original world orientation so hands/feet stay aligned with the floor.
    ea_q = _set_local_from_world_rot(ea, end_world_q)
    if ea_q.dot(prev_ea) < 0:
        ea_q = -ea_q
    ea.rotation_quaternion = ea_q
    bpy.context.view_layer.update()


def ground_feet(rig, mesh, frame_start, frame_end, margin=0.0, foot_indices=None, contact_band=0.03, max_iters=4):
    """Ground feet per frame without floating an opposite planted foot.

    When both feet dip or one foot is clearly airborne (> contact_band above margin),
    pelvis lifts along world +Z (continuously blended by opposite-foot clearance).
    Any remaining single-foot dip is lifted via analytical 2-bone leg IK so the
    opposite planted foot stays on the floor.
    """
    dom = dominant_group_names(mesh)
    if foot_indices is None:
        foot_indices = {
            side: region_vertex_indices(mesh, (f'foot_{side}', f'ball_{side}'), dom_names=dom)
            for side in ('l', 'r')
        }
    elif not isinstance(foot_indices, dict):
        # Single array fallback (lifts pelvis only).
        foot_indices = {'all': foot_indices}

    pelvis = rig.pose.bones['pelvis']
    arm_rot_inv = rig.matrix_world.to_quaternion().inverted()
    pelvis_local_up = pelvis.bone.matrix_local.to_quaternion().inverted() @ arm_rot_inv @ Vector((0, 0, 1))
    scene = bpy.context.scene
    has_legs = all(f'thigh_{s}' in rig.pose.bones and f'calf_{s}' in rig.pose.bones and f'foot_{s}' in rig.pose.bones for s in ('l', 'r'))
    results = {'pelvis': [], 'l': [], 'r': []}

    for frame in range(frame_start, frame_end + 1):
        scene.frame_set(frame)
        verts = evaluated_world_verts(mesh)

        if 'all' in foot_indices or not has_legs:
            idx = foot_indices.get('all')
            if idx is None:
                parts = [v for v in foot_indices.values() if len(v)]
                idx = np.concatenate(parts) if parts else np.array([], dtype=np.int32)
            if not len(idx):
                continue
            min_z = float(verts[idx, 2].min())
            if min_z < margin:
                dz = margin - min_z
                pelvis.location = pelvis.location + pelvis_local_up * dz
                pelvis.keyframe_insert('location', frame=frame)
                results['pelvis'].append((frame, dz))
            continue

        idx_l, idx_r = foot_indices['l'], foot_indices['r']
        if not len(idx_l) and not len(idx_r):
            continue
        lz = float(verts[idx_l, 2].min()) if len(idx_l) else margin + contact_band
        rz = float(verts[idx_r, 2].min()) if len(idx_r) else margin + contact_band
        dz_l = max(0.0, margin - lz)
        dz_r = max(0.0, margin - rz)
        if dz_l == 0.0 and dz_r == 0.0:
            continue

        # Continuous blend:
        # - Both dipping -> lift pelvis by min(dz_l, dz_r), IK only the deeper foot.
        # - One dipping, other planted near floor -> pelvis ~0, IK the dipping foot.
        # - One dipping, other airborne (>= contact_band) -> full pelvis lift (keeps stance knee straight).
        if dz_l > 0.0 and dz_r > 0.0:
            pelvis_dz = min(dz_l, dz_r)
        else:
            dip_dz = max(dz_l, dz_r)
            other_z = rz if dz_l > 0.0 else lz
            alpha = max(0.0, min(1.0, (other_z - margin) / contact_band)) if contact_band > 0 else 0.0
            pelvis_dz = dip_dz * alpha

        if pelvis_dz > 1e-4:
            pelvis.location = pelvis.location + pelvis_local_up * pelvis_dz
            pelvis.keyframe_insert('location', frame=frame)
            results['pelvis'].append((frame, pelvis_dz))
            bpy.context.view_layer.update()
            verts = evaluated_world_verts(mesh)

        for side in ('l', 'r'):
            idx = foot_indices[side]
            if not len(idx):
                continue
            min_z = float(verts[idx, 2].min())
            if min_z >= margin - 1e-4:
                continue
            total_lift = 0.0
            for _ in range(max_iters):
                dz = margin - min_z
                if dz <= 1e-4:
                    break
                _lift_chain_frame(rig, ('thigh', 'calf', 'foot'), side, dz)
                total_lift += dz
                verts = evaluated_world_verts(mesh)
                min_z = float(verts[idx, 2].min())
                if min_z >= margin - 1e-4:
                    break
            if total_lift > 0.0:
                for part in ('thigh', 'calf', 'foot'):
                    rig.pose.bones[f'{part}_{side}'].keyframe_insert('rotation_quaternion', frame=frame)
                results[side].append((frame, total_lift, margin - min_z))
    return results


def clamp_hands_to_floor(rig, mesh, frame_start, frame_end, margin=0.0, hand_indices=None, max_iters=4):
    """Raise only the dipping hand via two-bone arm IK when hand/finger vertices dip below margin."""
    if hand_indices is None:
        dom = dominant_group_names(mesh)
        hand_indices = {side: hand_vertex_indices(mesh, side, dom_names=dom) for side in ('l', 'r')}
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
                _lift_chain_frame(rig, ('upperarm', 'lowerarm', 'hand'), side, dz)
                total_lift += dz
                verts = evaluated_world_verts(mesh)
                min_z = float(verts[idx, 2].min())
                if min_z >= margin - 1e-4:
                    break
            for bone in (ua, la, ha):
                bone.keyframe_insert('rotation_quaternion', frame=frame)
            results[side].append((frame, total_lift, margin - min_z))
    return results


def _apply_upperarm_swing(rig, side, axis_world, angle_rad):
    """Swing upperarm_{side} around axis_world by angle_rad, returning its new local quaternion."""
    ua = rig.pose.bones[f'upperarm_{side}']
    arm_q = rig.matrix_world.to_quaternion()
    ua_world_q = arm_q @ ua.matrix.to_quaternion()
    prev_q = ua.rotation_quaternion.copy()
    new_q = _set_local_from_world_rot(ua, Quaternion(axis_world, angle_rad) @ ua_world_q)
    if new_q.dot(prev_q) < 0:
        new_q = -new_q
    ua.rotation_quaternion = new_q
    bpy.context.view_layer.update()
    return new_q


def resolve_hand_collisions(
    rig,
    mesh,
    frame_start,
    frame_end,
    body_faces,
    hand_faces_by_side,
    *,
    max_deg=48.0,
    step_deg=2.0,
    decay_deg=1.5,
    partial=True,
):
    """Swing colliding upperarm(s) outward away from torso/head/neck overlap smoothly per frame.

    With partial off, a hand that max_deg doesn't clear stays where it was acted.
    Returns dict {'l': [(frame, deg, cleared)], 'r': [...]}.
    """
    scene = bpy.context.scene
    n_frames = frame_end - frame_start + 1
    needed = {'l': [0.0] * n_frames, 'r': [0.0] * n_frames}
    axes = {'l': [None] * n_frames, 'r': [None] * n_frames}
    cleared_map = {'l': {}, 'r': {}}

    body = compact(body_faces)
    hands = {side: compact(faces) for side, faces in hand_faces_by_side.items()}

    # Pass 1: measure minimal outward swing angle + axis per colliding frame.
    for i, frame in enumerate(range(frame_start, frame_end + 1)):
        scene.frame_set(frame)
        verts = evaluated_world_verts(mesh)
        t_body = tree(verts, body)
        for side in ('l', 'r'):
            ov = tree(verts, hands[side]).overlap(t_body)
            if not ov:
                continue
            mw = rig.matrix_world
            ua = rig.pose.bones[f'upperarm_{side}']
            ha = rig.pose.bones[f'hand_{side}']
            shoulder = mw @ ua.head
            wrist = mw @ ha.head
            arm_dir = wrist - shoulder
            if arm_dir.length < 1e-5:
                continue
            arm_dir.normalize()
            # Push outward away from the torso/head centerline, never across it.
            spine_bone = rig.pose.bones.get('spine_03') or rig.pose.bones.get('spine_02') or rig.pose.bones.get('pelvis')
            spine_center = (mw @ spine_bone.head) if spine_bone is not None else Vector((0, 0, shoulder.z))
            lateral = shoulder - spine_center
            lateral.z = 0.0
            hit_tris = {b for _, b in ov}
            hit_pts = np.mean([verts[list(body_faces[b])].mean(axis=0) for b in hit_tris], axis=0)
            away = wrist - Vector((float(hit_pts[0]), float(hit_pts[1]), float(hit_pts[2])))
            if lateral.length > 1e-5:
                lateral.normalize()
                if away.length < 1e-5 or away.dot(lateral) <= 0.1 * away.length:
                    away = lateral
            elif away.length < 1e-5:
                continue
            # Component perpendicular to arm_dir gives the shortest swing that clears the surface.
            perp_away = away - arm_dir * away.dot(arm_dir)
            if perp_away.length < 1e-5:
                perp_away = lateral - arm_dir * lateral.dot(arm_dir)
            if perp_away.length < 1e-5:
                continue
            perp_away.normalize()
            axis = arm_dir.cross(perp_away)
            if axis.length < 1e-5:
                continue
            axis.normalize()

            # Save original upperarm local rotation and search smallest clear swing angle.
            # t_body is unchanged because only upperarm_{side} rotates.
            orig_q = ua.rotation_quaternion.copy()
            best_deg = max_deg if partial else 0.0
            cleared = False
            deg = step_deg
            while deg <= max_deg + 1e-6:
                ua.rotation_quaternion = orig_q
                bpy.context.view_layer.update()
                _apply_upperarm_swing(rig, side, axis, math.radians(deg))
                if not tree(evaluated_world_verts(mesh), hands[side]).overlap(t_body):
                    best_deg = deg
                    cleared = True
                    break
                deg += step_deg
            ua.rotation_quaternion = orig_q
            bpy.context.view_layer.update()
            needed[side][i] = best_deg
            axes[side][i] = axis
            cleared_map[side][frame] = cleared

    # Pass 2: smooth angle envelope with decay_deg/frame so entry/exit doesn't pop.
    results = {'l': [], 'r': []}
    for side in ('l', 'r'):
        if not any(v > 0.0 for v in needed[side]):
            continue
        env = list(needed[side])
        for i in range(1, n_frames):
            env[i] = max(env[i], env[i - 1] - decay_deg)
        for i in range(n_frames - 2, -1, -1):
            env[i] = max(env[i], env[i + 1] - decay_deg)
        # Forward-fill nearest valid axis for smoothed ramp frames.
        last_axis = next((a for a in axes[side] if a is not None), None)
        if last_axis is None:
            continue
        for i in range(n_frames):
            if axes[side][i] is not None:
                last_axis = axes[side][i]
            else:
                axes[side][i] = last_axis
        ua = rig.pose.bones[f'upperarm_{side}']
        for i, frame in enumerate(range(frame_start, frame_end + 1)):
            deg = env[i]
            if deg <= 1e-3:
                continue
            scene.frame_set(frame)
            _apply_upperarm_swing(rig, side, axes[side][i], math.radians(deg))
            ua.keyframe_insert('rotation_quaternion', frame=frame)
            if needed[side][i] > 0.0:
                results[side].append((frame, round(deg, 2), bool(cleared_map[side].get(frame, False))))
    return results
