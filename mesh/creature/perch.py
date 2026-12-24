"""Stand a generated bird, bat or wyvern on its feet, facing -Y, and find its wings, legs, neck and tail.
blender -b -P perch.py -- in.glb folder. Writes shape.blend, shape.npz and spine.npz for mouth.py, and parts.npz, or reject.txt."""
import sys, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from back import rounds, shave
from body import cut, load, marked, save, without_scraps
from fit import surface_points
from gate import torn
from insect import CELL, SIZE, facing, tree_of
from straighten import Reject, flood
from two_legs import find_leg, leg_joints, matched, measure, pieces_of
from weights import step

def joined(p, start):
    """The points that hang together with the one nearest to start."""
    cells, inv = pieces_of(p)
    d = flood(cells, int(np.linalg.norm((cells + 0.5) * CELL - start, axis=1).argmin()))
    return np.isfinite(d)[inv]

def depth(cut):
    """How thick a cut along the body through a wing or the body is, in its own direction."""
    q = cut[:, 1:] - np.median(cut[:, 1:], 0)
    way = np.linalg.svd(q - q.mean(0), full_matrices=False)[2]
    return np.ptp(np.percentile(q @ way[1], [3, 97]))

def find_wing(p, sign):
    """The points of one wing, and how far from the middle it starts: where a cut across it is no longer as thick as the body."""
    out = sign * p[:, 0]
    tip = p[out.argmax()]
    deep = depth(p[(abs(p[:, 0]) < 0.03) & (p[:, 2] > 0.1)])
    start = None
    for c in np.arange(0.34, 0.03, -0.01):
        ids = np.flatnonzero(out > c)
        wing = ids[joined(p[ids], tip)]
        edge = p[wing][sign * p[wing, 0] < c + 0.03]
        if p[wing, 2].min() < 0.03 or len(edge) < 10:
            break
        if depth(edge) > 0.55 * deep:
            if start:
                break
            # a cupped wing is deep at its wrist
            continue
        start = (c, wing)
    if start is None:
        raise Reject('The wings of this mesh are not clear of its body and legs')
    on = np.zeros(len(p), bool)
    on[start[1]] = True
    return on, start[0]

def stand(v, f):
    v = (v - (v.min(0) + v.max(0)) / 2) * SIZE / np.ptp(v, 0).max()
    p = surface_points(v, f, 60000)
    a = facing(p)
    R = np.array([[np.cos(a), np.sin(a), 0], [-np.sin(a), np.cos(a), 0], [0, 0, 1]])
    v, p = (v @ R.T, p @ R.T)
    if np.ptp(p[:, 0]) < np.ptp(p[:, 1]) * 0.8:
        raise Reject('The wings of this mesh are not spread')
    shift = np.array([(p[:, 0].min() + p[:, 0].max()) / 2, 0, np.percentile(p[:, 2], 0.1)])
    v, p = (v - shift, p - shift)
    wings = {'Left': find_wing(p, 1), 'Right': find_wing(p, -1)}
    trunk = ~(wings['Left'][0] | wings['Right'][0])
    stands = []
    for side in (1, -1):
        # A mesh that leans back sits on its tail: it is tipped forward until it stands on its feet
        for tip in range(0, 19, 3):
            c, s = np.cos(np.radians(tip)), np.sin(np.radians(tip))
            R = np.array([[1, 0, 0], [0, c, -s], [0, s, c]]) @ np.diag([side, side, 1])
            ground = np.array([0, 0, np.percentile((p @ R.T)[:, 2], 0.1)])
            q = p[trunk] @ R.T - ground
            try:
                legs = {name: leg_joints(*leg) for name, leg in zip(('Left', 'Right'), matched(find_leg(q, 1), find_leg(q, -1)))}
            except Reject as reason:
                refused = reason
                continue
            # raised wings hardly tell front from back, but toes point forward
            stands.append((sum(heel[1] - toe[1] for (_, _, heel, _, toe), _ in legs.values()), side < 0, R, ground, q, legs))
            break
    if not stands:
        raise refused
    _, around, R, ground, q, legs = max(stands, key=lambda x: x[0])
    if around:
        wings = {'Left': wings['Right'], 'Right': wings['Left']}
    v, p = v @ R.T - ground, p @ R.T - ground
    # The mesh model sometimes gives a bird more wings at its tail. A tail is longest in its middle, or curves to one side.
    ends = [q[sign * q[:, 0] > 0.25, 1].max(initial=-1) for sign in (1, -1)]
    if min(ends) > q[abs(q[:, 0]) < 0.03, 1].max() + 0.15:
        raise Reject('This mesh has a second pair of wings')
    shoulder = np.mean([p[on & (abs(p[:, 0]) < c + 0.04)].min(0) for on, c in wings.values()], 0)
    parts = measure(q, trunk, legs, shoulder)
    parts['p'] = p
    for side, (on, start) in wings.items():
        parts[side + 'Wing'], parts[side + 'WingFrom'] = on, start
    return v, parts

def smooth_back(v, parts):
    """Presses the stumps of the raised old wings onto the back, which may stand up straight."""
    neck, hip = parts['neck_joints'][-1], np.mean([parts[s + 'Leg'][0] for s in ('Left', 'Right')], 0)
    a = np.arctan2(neck[2] - hip[2], hip[1] - neck[1])
    level = np.array([[1, 0, 0], [0, np.cos(a), -np.sin(a)], [0, np.sin(a), np.cos(a)]])
    p, on = parts['p'], parts['LeftWing'] | parts['RightWing']
    trunk = tree_of(p[~on])
    # only around the cut: spikes and a crooked back stay as they are
    seam = tree_of(np.array([x for x in p[on] if trunk.find(x)[2] < 0.015]))
    near = step(2 - np.array([seam.find(x)[2] for x in v]) / 0.08)[:, None]
    p = p[~on] @ level.T
    front, root = (neck @ level.T)[1] - 0.14, (hip @ level.T)[1]
    return v + near * (shave(v @ level.T, rounds(p, front, 0), root) @ level - v)

if __name__ == '__main__':
    src, out = sys.argv[sys.argv.index('--') + 1:]
    try:
        body, v, f = without_scraps(load(src)[0])
        if reason := torn(v, f):
            raise Reject(reason)
        v, parts = stand(v, f)
        body.data.vertices.foreach_set('co', v.astype(np.float32).ravel())
        # flyer.py gives it new wings of the same size and colors
        wings = marked(tree_of(parts['p']), parts['LeftWing'] | parts['RightWing'], v, f)
        v, f = cut(body, wings, np.zeros(len(f), bool))
        v = smooth_back(v, parts)
        save(body, v, out + '/shape.blend')
        np.savez(out + '/shape.npz', v=v, f=f)
        np.savez(out + '/spine.npz', head=parts['neck_joints'][0])
        np.savez(out + '/parts.npz', **parts)
    except Reject as reason:
        (Path(out) / 'reject.txt').write_text(str(reason))
