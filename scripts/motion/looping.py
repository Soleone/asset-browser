"""Automatic cycle-window selection and smooth wrap-closure for locomotion loops."""
import math

import numpy as np
from mathutils import Quaternion

LOOP_JOINTS = (
    'Hips', 'Spine1', 'Chest', 'Head',
    'LeftArm', 'RightArm', 'LeftHand', 'RightHand',
    'LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot',
    'LeftToeBase', 'RightToeBase',
)


def bvh_joint_names(bvh_path):
    names = []
    for line in bvh_path.read_text().splitlines():
        token = line.strip()
        if token.startswith(('ROOT ', 'JOINT ')):
            names.append(token.split()[1])
        elif token == 'MOTION':
            break
    return names


def find_loop_window(pos, root, joints, *, fps=30.0, min_frames=45, vel_weight=0.06):
    """Find (start, end) maximizing root-relative pose and velocity match across at least min_frames.

    Returns dict {'start': int, 'end': int, 'raw_seam_m': float, 'window_seam_m': float, 'vel_err_mps': float}.
    """
    n_frames = len(pos)
    if n_frames < min_frames + 1:
        raise ValueError(f'Clip too short ({n_frames} frames) for min_frames={min_frames}')
    idx = {name: i for i, name in enumerate(joints)}
    key = [idx[name] for name in LOOP_JOINTS if name in idx]
    if not key:
        raise ValueError('No loop comparison joints found in skeleton')

    rel = pos[:, key, :] - root[:, None, :] * np.array([1.0, 0.0, 1.0], dtype=pos.dtype)
    vel = np.gradient(rel, axis=0) * float(fps)
    raw_seam_m = float(np.linalg.norm(rel[-1] - rel[0], axis=1).max())

    # Vectorized pairwise distances for speed on long clips.
    best_score = math.inf
    best = (0, n_frames - 1, raw_seam_m, 0.0)
    for start in range(0, n_frames - min_frames):
        ends = slice(start + min_frames, n_frames)
        p_err = np.linalg.norm(rel[ends] - rel[start], axis=2)
        v_err = np.linalg.norm(vel[ends] - vel[start], axis=2)
        scores = p_err.mean(axis=1) + vel_weight * v_err.mean(axis=1)
        rel_idx = int(np.argmin(scores))
        score = float(scores[rel_idx])
        if score < best_score:
            best_score = score
            end = start + min_frames + rel_idx
            best = (start, end, float(p_err[rel_idx].max()), float(v_err[rel_idx].mean()))

    start, end, win_seam, v_mean = best
    return {
        'start': start,
        'end': end,
        'raw_seam_m': round(raw_seam_m, 4),
        'window_seam_m': round(win_seam, 4),
        'vel_err_mps': round(v_mean, 4),
    }


def _smoothstep(u):
    u = max(0.0, min(1.0, u))
    return u * u * (3.0 - 2.0 * u)


def close_loop(poses, contacts, start, end, blend_frames=None):
    """Trim poses to [start..end], zero root at start, and blend residual seam to exact closure.

    Wait: pose[end] matches pose[start] in pelvis translation and every bone quaternion.
    Root horizontal travel stays continuous so root-motion playback advances smoothly.
    """
    if not (0 <= start < end < len(poses)):
        raise ValueError(f'Invalid loop window [{start}, {end}] for length {len(poses)}')
    trimmed = poses[start:end + 1]
    t_contacts = contacts[start:end + 1].copy()
    length = len(trimmed)
    if blend_frames is None:
        blend_frames = min(12, max(6, length // 6))
    blend_frames = min(blend_frames, length - 1)

    origin = trimmed[0][0].copy()
    target_pelvis = trimmed[0][1].copy()
    target_rots = {k: q.copy() for k, q in trimmed[0][2].items()}

    last_pelvis = trimmed[-1][1]
    last_rots = trimmed[-1][2]
    pelvis_err = target_pelvis - last_pelvis
    rot_errs = {}
    for key, tq in target_rots.items():
        lq = last_rots[key]
        if tq.dot(lq) < 0.0:
            lq = -lq
        rot_errs[key] = tq @ lq.inverted()

    identity = Quaternion()
    closed = []
    for i, (root, pelvis, rots) in enumerate(trimmed):
        new_root = root - origin
        blend_start = length - 1 - blend_frames
        if i <= blend_start:
            new_pelvis = pelvis.copy()
            new_rots = {k: q.copy() for k, q in rots.items()}
        else:
            u = (i - blend_start) / float(blend_frames)
            w = _smoothstep(u)
            new_pelvis = pelvis + pelvis_err * w
            new_rots = {}
            for key, q in rots.items():
                delta = identity.slerp(rot_errs[key], w)
                nq = delta @ q
                if i > 0 and closed[-1][2][key].dot(nq) < 0.0:
                    nq = -nq
                new_rots[key] = nq
        closed.append((new_root, new_pelvis, new_rots))

    # Guarantee exact boundary match without leaving float drift on the final frame.
    final_root = closed[-1][0]
    closed[-1] = (final_root, target_pelvis.copy(), {k: q.copy() for k, q in target_rots.items()})
    return closed, t_contacts, blend_frames


def lock_blend_stance(rig, contacts, blend_frames):
    """Pin single-foot stance horizontally via root.xy during the loop wrap blend.

    Preserves exact relative seam pose (only root travel shifts).
    Returns max horizontal shift applied in meters.
    """
    import bpy
    n_frames = len(contacts)
    if n_frames < 2 or blend_frames <= 0:
        return 0.0
    blend_start = max(0, n_frames - 1 - blend_frames)
    root = rig.pose.bones['root']
    root_inv = root.bone.matrix_local.to_quaternion().inverted()
    scene = bpy.context.scene

    offset = root.head * 0.0
    active_side = None
    anchor = None
    updates = []
    max_shift = 0.0
    for i in range(blend_start, n_frames):
        frame = i + 1
        scene.frame_set(frame)
        c_l, c_r = bool(contacts[i, 0]), bool(contacts[i, 1])
        if c_l != c_r:
            side = 'l' if c_l else 'r'
            toe = rig.pose.bones[f'ball_{side}'].head.copy() + offset
            if side != active_side:
                active_side = side
                anchor = toe
            else:
                delta = anchor - toe
                delta.z = 0.0
                offset = offset + delta
                max_shift = max(max_shift, offset.length)
        else:
            active_side = None
            anchor = None
        if offset.length > 1e-6:
            updates.append((frame, root.location + root_inv @ offset))

    for frame, location in updates:
        root.location = location
        root.keyframe_insert('location', frame=frame)
    return float(max_shift)
