"""Lightweight prompt-adherence and sanity gate for raw Kimodo SOMA77 takes.

Reads only the raw .npz/.bvh files (no Blender or GPU needed) and flags obvious
wrong-plane, wrong-direction, frozen, or teleporting takes before retargeting.
"""
import argparse
import json
import re
import sys
from pathlib import Path

import numpy as np


def bvh_joint_names(bvh_path):
    names = []
    for line in Path(bvh_path).read_text().splitlines():
        token = line.strip()
        if token.startswith(('ROOT ', 'JOINT ')):
            names.append(token.split()[1])
        elif token == 'MOTION':
            break
    return names


def extract_metrics(pos, root, joints):
    """Compute anatomical, travel, yaw, speed, and loop-seam metrics from Y-up SOMA77 positions."""
    idx = {name: i for i, name in enumerate(joints)}
    hips = pos[:, idx['Hips']]
    head = pos[:, idx['Head']]
    sh_l = pos[:, idx['LeftArm']]
    sh_r = pos[:, idx['RightArm']]
    hl = pos[:, idx['LeftHand']]
    hr = pos[:, idx['RightHand']]
    shoulder_y = 0.5 * (sh_l[:, 1] + sh_r[:, 1])
    head_y = head[:, 1]

    travel_m = float(np.linalg.norm(root[-1, [0, 2]] - root[0, [0, 2]]))
    side_vec = sh_l - sh_r
    side_vec[:, 1] = 0.0
    norms = np.linalg.norm(side_vec, axis=1, keepdims=True)
    side_u = side_vec / np.where(norms > 1e-6, norms, 1.0)
    fwd_u = np.cross(np.array([0.0, 1.0, 0.0]), side_u)
    yaws = np.unwrap(np.arctan2(fwd_u[:, 0], fwd_u[:, 2]))
    yaw_net_deg = float(np.degrees(yaws[-1] - yaws[0]))

    steps = np.linalg.norm(np.diff(pos, axis=0), axis=2)
    mean_speed_mps = float(steps.mean() * 30.0) if steps.size else 0.0
    max_step_m = float(steps.max()) if steps.size else 0.0

    p0 = pos[0] - np.array([root[0, 0], 0.0, root[0, 2]])
    p1 = pos[-1] - np.array([root[-1, 0], 0.0, root[-1, 2]])
    seam_m = float(np.linalg.norm(p1 - p0, axis=1).max())

    return {
        'travel_m': round(travel_m, 3),
        'yaw_net_deg': round(yaw_net_deg, 1),
        'mean_speed_mps': round(mean_speed_mps, 3),
        'max_step_m': round(max_step_m, 3),
        'hip_drop_m': round(float(hips[0, 1] - hips[:, 1].min()), 3),
        'hand_min_y_m': round(float(min(hl[:, 1].min(), hr[:, 1].min())), 3),
        'hand_max_y_m': round(float(max(hl[:, 1].max(), hr[:, 1].max())), 3),
        'left_rel_shoulder_max_m': round(float((hl[:, 1] - shoulder_y).max()), 3),
        'right_rel_shoulder_max_m': round(float((hr[:, 1] - shoulder_y).max()), 3),
        'left_rel_head_max_m': round(float((hl[:, 1] - head_y).max()), 3),
        'right_rel_head_max_m': round(float((hr[:, 1] - head_y).max()), 3),
        'seam_m': round(seam_m, 3),
    }


def _required_sides(text):
    if re.search(r'\bboth\s+(?:palms?|hands?|arms?|forearms?)\b', text):
        return ('left', 'right')
    has_l = bool(re.search(r'\bleft\s+(?:palm|hand|arm|forearm)\b', text))
    has_r = bool(re.search(r'\bright\s+(?:palm|hand|arm|forearm)\b', text))
    if has_l and not has_r:
        return ('left',)
    if has_r and not has_l:
        return ('right',)
    return ('either',)


def evaluate_take(pos, root, joints, prompt):
    """Return {'ok': bool, 'issues': [str], 'metrics': dict} for one raw take."""
    text = prompt.lower()
    m = extract_metrics(pos, root, joints)
    issues = []

    if m['mean_speed_mps'] < 0.05:
        issues.append(f"frozen: mean joint speed {m['mean_speed_mps']:.3f} m/s < 0.05")
    if m['max_step_m'] > 0.35:
        issues.append(f"teleport: max single-frame joint step {m['max_step_m']:.3f} m > 0.35")

    sides = _required_sides(text)

    def check_zone(label, metric_prefix, threshold):
        if sides == ('either',):
            val = max(m[f'left_{metric_prefix}'], m[f'right_{metric_prefix}'])
            if val < threshold:
                issues.append(f"{label}: peak hand {val:+.2f} m < {threshold:+.2f} m")
        else:
            for side in sides:
                val = m[f'{side}_{metric_prefix}']
                if val < threshold:
                    issues.append(f"{label} ({side}): peak hand {val:+.2f} m < {threshold:+.2f} m")

    if re.search(r'\b(?:overhead|above (?:the )?head|high overhead)\b', text):
        check_zone('overhead_height', 'rel_head_max_m', 0.05)
    elif re.search(r'\b(?:face height|in front of (?:the )?face)\b', text):
        check_zone('face_height', 'rel_shoulder_max_m', 0.05)
    elif re.search(r'\bshoulder height\b', text):
        check_zone('shoulder_height', 'rel_shoulder_max_m', -0.10)
    elif re.search(r'\bchest height\b', text):
        check_zone('chest_height', 'rel_shoulder_max_m', -0.16)

    if re.search(r'\b(?:floor|ground)\b', text) and re.search(r'\b(?:reach|pick\s*up|touch|grab)\b', text):
        if m['hand_min_y_m'] > 0.35:
            issues.append(f"floor_reach: lowest hand {m['hand_min_y_m']:.2f} m > 0.35 m")

    if re.search(r'\b(?:crouch(?:es|ing)?|kneel(?:s|ing)?|squat(?:s|ting)?)\b', text):
        if m['hip_drop_m'] < 0.15:
            issues.append(f"crouch_depth: hip drop {m['hip_drop_m']:.2f} m < 0.15 m")

    if re.search(r'\b(?:turn(?:s|ing)?\s+180|opposite direction)\b', text):
        if abs(m['yaw_net_deg']) < 120.0:
            issues.append(f"turn_180: net yaw {m['yaw_net_deg']:+.1f} deg < 120 deg")

    stationary = bool(re.search(r'\b(?:in place|stationary)\b', text))
    locomotes = bool(re.search(r'\b(?:walks?|walking|runs?|running|jogs?|jogging|march(?:es|ing)?|sidesteps?|sidestepping)\b', text))
    if locomotes and not stationary and m['travel_m'] < 0.40:
        issues.append(f"locomotion_travel: root travel {m['travel_m']:.2f} m < 0.40 m")

    return {'ok': not issues, 'issues': issues, 'metrics': m}


def score_take_file(stem, prompt):
    """Score one completed take stem (.bvh + .npz)."""
    stem = Path(stem)
    joints = bvh_joint_names(stem.with_suffix('.bvh'))
    with np.load(stem.with_suffix('.npz'), allow_pickle=False) as data:
        pos = data['posed_joints']
        root = data['smooth_root_pos']
    return evaluate_take(pos, root, joints, prompt)


def score_job(job_dir):
    """Score every completed take inside a Kimodo M16 job directory."""
    folder = Path(job_dir)
    recipe = json.loads((folder / 'job.json').read_text())
    results = {rel: score_take_file(folder / rel, recipe['prompt']) for rel in recipe['sources']}
    return {
        'job': recipe['id'],
        'prompt': recipe['prompt'],
        'ok': all(r['ok'] for r in results.values()),
        'takes': results,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('jobs', nargs='+', help='One or more M16 job directories')
    parser.add_argument('--strict', action='store_true', help='Exit 1 if any take fails')
    args = parser.parse_args(argv)
    reports = [score_job(j) for j in args.jobs]
    print(json.dumps(reports if len(reports) > 1 else reports[0], indent=2))
    if args.strict and any(not r['ok'] for r in reports):
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
