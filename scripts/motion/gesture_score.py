"""Score 30 Hz gesture landmarks in Blender space. Frames and spans are zero-based, inclusive."""
import json
import sys
from pathlib import Path

import numpy as np

FORWARD = np.array([0, -1, 0])
UP = np.array([0, 0, 1])
FINGERS = ('index', 'middle', 'ring', 'pinky')


def angle(a, b):
    denom = np.linalg.norm(a, axis=-1) * np.linalg.norm(b, axis=-1)
    if np.any(denom < 1e-10):
        raise ValueError('Degenerate gesture axis')
    return np.degrees(np.arccos(np.clip(np.sum(a * b, axis=-1) / denom, -1, 1)))


def spans(mask):
    edges = np.flatnonzero(np.diff(np.r_[False, mask, False])).reshape(-1, 2)
    return [[int(start), int(end - 1)] for start, end in edges if end - start >= 9]


def measure(tracks, side):
    def joint(name):
        return tracks[f'{name}_{side}']

    hand = joint('hand')
    axis = joint('middle_01') - hand
    across = joint('index_01') - joint('pinky_01')
    normal = np.cross(across, axis) * (1 if side == 'r' else -1)
    directions, curl = [], []
    for finger in FINGERS:
        a, b, c = [joint(f'{finger}_0{i}') for i in (1, 2, 3)]
        directions.append(c - a)
        curl.append(angle(b - a, c - b))
    return dict(bend=angle(hand - joint('lowerarm'), axis), palm=angle(normal, FORWARD),
                aim=angle(directions[0], FORWARD), up=angle(np.stack(directions), UP).max(axis=0),
                curl=np.stack(curl), reach=angle(hand - joint('upperarm'), FORWARD),
                wrist_step_mm=np.linalg.norm(np.diff(hand, axis=0), axis=1) * 1000,
                palm_step_deg=angle(normal[1:], normal[:-1]))


def score(m):
    curled = m['curl'][1:]
    point = spans((m['aim'] <= 30) & (m['curl'][0] <= 30) & (np.abs(curled - 90) <= 30).all(axis=0))
    stop = spans((m['palm'] <= 30) & (m['up'] <= 30) & (m['curl'] <= 30).all(axis=0))
    fist = spans((np.abs(m['curl'] - 90) <= 30).all(axis=0))
    return dict(point=point, stop=stop, fist=fist, ordered_pose_proxy=any(p[1] < s[0] for p in point for s in stop),
                stop_then_fist=any(s[1] < f[0] for s in stop for f in fist),
                peak_wrist_step_mm=float(m['wrist_step_mm'].max()), peak_palm_step_deg=float(m['palm_step_deg'].max()),
                palm_only=spans(m['palm'] <= 30), aim_only=spans(m['aim'] <= 30),
                reach_only=spans(m['reach'] <= 30), max_bend=float(m['bend'].max()),
                min_palm=float(m['palm'].min()), min_up=float(m['up'].min()),
                max_curl_change=float(np.ptp(m['curl'], axis=1).max()))


if __name__ == '__main__':
    for folder in map(Path, sys.argv[1:]):
        evidence = json.loads((folder / 'evidence.json').read_text())
        reports = evidence['reports']
        stages = evidence.get('stages', ('native', 'neutral', 'wrist', 'arms', 'published'))
        results = {}
        for file in (folder / f'{name}-{stage}.npz' for name in reports
                     for stage in stages):
            with np.load(file) as tracks:
                results[file.stem] = {side: score(measure(tracks, side)) for side in ('l', 'r')}
        if not results:
            raise ValueError(f'No gesture tracks in {folder}')
        (folder / 'scores.json').write_text(json.dumps(results, indent=2, allow_nan=False) + '\n')
