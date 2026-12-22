"""Automatic cycle-window selection and smooth wrap-closure for locomotion loops."""
import math

import numpy as np

# Frames that the end of a loop takes to become its start.
BLEND = 12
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
    if n_frames < BLEND + min_frames + 1:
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
    best = None
    for start in range(BLEND, n_frames - min_frames):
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


def close_loop(poses, contacts, start, end):
    """Keep poses[start..end] and fade the last BLEND frames into the ones that lead up to the start.

    The last pose is then the first one, reached at the speed the first one leaves with. The root keeps traveling: its
    steps are faded, not its place.
    """
    if not (BLEND <= start < end - BLEND and end < len(poses)):
        raise ValueError(f'Invalid loop window [{start}, {end}] for length {len(poses)}')
    root = poses[start][0] * 0
    closed = [(root, *poses[start][1:])]
    for i in range(start + 1, end + 1):
        before = i - (end - start)
        u = max(0, before - (start - BLEND)) / BLEND
        weight = u * u * (3 - 2 * u)
        step = poses[i][0] - poses[i - 1][0]
        _, pelvis, turns = poses[i]
        if weight:
            step = step.lerp(poses[before][0] - poses[before - 1][0], weight)
            pelvis = pelvis.lerp(poses[before][1], weight)
            turns = {bone: turn.slerp(poses[before][2][bone], weight) for bone, turn in turns.items()}
        root = root + step
        closed.append((root, pelvis, turns))
    return closed, contacts[start:end + 1].copy()


def lock_blend_stance(rig, contacts):
    """Pin single-foot stance horizontally via root.xy during the loop wrap blend.

    Preserves exact relative seam pose (only root travel shifts).
    Returns max horizontal shift applied in meters.
    """
    import bpy
    n_frames = len(contacts)
    blend_start = n_frames - 1 - BLEND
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
