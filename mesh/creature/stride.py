"""Stand a generated raptor, tyrannosaur or ostrich on its two feet, facing -Y, and find its legs, neck, tail and arms.
blender -b -P stride.py -- in.glb folder. Writes shape.blend, shape.npz and spine.npz for mouth.py, and parts.npz, or reject.txt."""
import sys, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from body import load, save, without_scraps
from fit import surface_points
from gate import torn
from insect import SIZE, branches, facing, follow
from reptile import unit
from straighten import Reject
from two_legs import find_leg, leg_joints, matched, measure

def stand(v, f):
    v = (v - (v.min(0) + v.max(0)) / 2) * SIZE / np.ptp(v, 0).max()
    p = surface_points(v, f, 60000)
    a = facing(p)
    refused, stands = None, []
    for around in (0, np.pi):
        c, s = np.cos(a + around), np.sin(a + around)
        R = np.array([[c, s, 0], [-s, c, 0], [0, 0, 1]])
        q = p @ R.T
        hips = q[q[:, 2] < np.percentile(q[:, 2], 40)]
        ground = np.array([np.percentile(hips[:, 0], [2, 98]).mean(), 0, np.percentile(q[:, 2], 0.1)])
        q = q - ground
        try:
            legs = {name: leg_joints(*leg) for name, leg in zip(('Left', 'Right'), matched(find_leg(q, 1), find_leg(q, -1)))}
        except Reject as reason:
            refused = reason
            continue
        # toes point forward
        stands.append((sum(heel[1] - toe[1] for (_, _, heel, _, toe), _ in legs.values()), R, ground, q, legs))
    if not stands:
        raise refused
    _, R, ground, q, legs = max(stands, key=lambda x: x[0])
    return v @ R.T - ground, q, legs

def find_arms(q, legs):
    """Shoulder, elbow, wrist and fingertip of each arm that hangs free, how thick it is there, how far up from its tip it joins the body."""
    hip = np.mean([j[0] for j, _ in legs.values()], 0)
    arms = {}
    for tip, away, _ in branches(q):
        side = 'Left' if tip[0] > 0 else 'Right'
        line, thick, at = follow(q, tip, away)
        root = line[0]
        if side in arms or at[0] < 0.07 or not (abs(tip[0]) > 0.02 and 0.1 * hip[2] < tip[2] < hip[2] + 0.05 and root[1] < hip[1] - 0.08 and tip[2] < root[2]):
            continue
        n = len(line)
        way = unit(line[-1] - root)
        off = line - root
        elbow = n // 4 + np.linalg.norm(off - np.outer(off @ way, way), axis=1)[n // 4:max(n * 2 // 3, n // 4 + 1)].argmax()
        wrist = (elbow + 2 * n) // 3
        joints = line[[0, elbow, min(wrist, n - 2), n - 1]]
        # the upper arm starts inside the body
        joints[0] += 0.35 * (joints[0] - joints[1])
        arms[side] = (joints, np.maximum(thick[[0, elbow, min(wrist, n - 2), n - 2]], 0.006), at[0], away)
    return arms

if __name__ == '__main__':
    src, out = sys.argv[sys.argv.index('--') + 1:]
    try:
        body, v, f = without_scraps(load(src)[0])
        if reason := torn(v, f):
            raise Reject(reason)
        v, q, legs = stand(v, f)
        arms = find_arms(q, legs)
        shoulder = np.mean([j[0] for j, *_ in arms.values()], 0) if arms else None
        parts = measure(q, np.ones(len(q), bool), legs, shoulder, pointed=True)
        # its chest bends half way between the hips and the neck
        hip, neck = (np.mean([j[0] for j, _ in legs.values()], 0), parts['neck_joints'][-1])
        y = 0.45 * hip[1] + 0.55 * neck[1]
        cut = q[(abs(q[:, 1] - y) < 0.02) & (abs(q[:, 0]) < 0.03) & (q[:, 2] > 0.5 * hip[2])]
        chest = np.array([0, y, np.percentile(cut[:, 2], [5, 95]) @ [0.4, 0.6]])
        away = parts['ahead'][np.linalg.norm(q - [0, y, cut[:, 2].max()], axis=1).argmin()]
        parts['neck'] = np.r_[parts['neck'], max(away, parts['neck'][-1] + 0.03)]
        parts['neck_joints'] = np.r_[parts['neck_joints'], [chest]]
        parts['neck_wide'] = np.r_[parts['neck_wide'], 1.3 * np.ptp(cut[:, 2]) / 4]
        for side, (joints, wide, top, off) in arms.items():
            parts[side + 'Arm'], parts[side + 'ArmWide'], parts[side + 'ArmTop'], parts[side + 'ArmAway'] = joints, wide, top, off
        print('hip', hip.round(3), 'chest', chest.round(3), 'arms', {s: (a[0].round(3).tolist(), round(a[2], 3)) for s, a in arms.items()}, 'neck', len(parts['neck']), 'tail', parts['tail'].round(2))
        save(body, v, out + '/shape.blend')
        np.savez(out + '/shape.npz', v=v, f=f)
        np.savez(out + '/spine.npz', head=parts['neck_joints'][0])
        np.savez(out + '/parts.npz', **parts)
    except Reject as reason:
        (Path(out) / 'reject.txt').write_text(str(reason))
