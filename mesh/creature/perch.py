"""Stand a generated bird, bat or wyvern on its feet, facing -Y, and find its wings, legs, neck and tail.
blender -b -P perch.py -- in.glb folder. Writes shape.blend, shape.npz and spine.npz for mouth.py, and parts.npz, or reject.txt."""
import sys, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from back import rounds, shave
from body import cut, load, marked, save, without_scraps
from fit import clusters, surface_points
from gate import torn
from insect import CELL, SIZE, facing, tree_of
from reptile import unit
from straighten import Reject, flood
from weights import step

def pieces_of(p):
    cells, inv = np.unique(np.floor(p / CELL).astype(int), axis=0, return_inverse=True)
    return cells, inv.ravel()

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

def find_leg(p, sign):
    """The middle of a leg from its foot up to the body, and how thick it is there."""
    low = p[(p[:, 2] < 0.035) & (sign * p[:, 0] > 0.01)]
    if len(low) < 10:
        raise Reject('This mesh does not stand on two separate legs')
    l, n = clusters(low[:, :2], 1.5 * CELL)
    foot = low[l == max(range(n), key=lambda i: (l == i).sum())]
    line, wide = [], []
    # up from the ankle: toes spread over the ground
    last = None
    for z in np.arange(0.03, 0.8, 0.012):
        q = p[abs(p[:, 2] - z) < 0.009]
        if len(q) < 5:
            break
        l, n = clusters(q[:, :2], 1.2 * CELL)
        groups = [q[l == i] for i in range(n) if (l == i).sum() > 3]
        near = min(groups, key=lambda g: np.linalg.norm(g[:, :2] - (foot[:, :2].mean(0) if last is None else last), axis=1).min())
        r = np.ptp(near[:, :2], 0).max() / 2
        if (sign * near[:, 0]).min() < 0 or len(wide) > 6 and r > 2.4 * np.median(wide[3:]):
            break
        last = near[:, :2].mean(0)
        line.append(near.mean(0))
        wide.append(r)
    if len(line) < 6:
        raise Reject('This mesh does not stand on two separate legs')
    line, wide = np.array(line), np.array(wide)
    # the ankle is where the leg stops being a foot
    thin = np.median(wide[3:])
    k = min(np.argmax(wide < 1.5 * thin), 4)
    toe = foot[foot[:, 1] <= np.percentile(foot[:, 1], 1)].mean(0)
    return line[k:][::-1], wide[k:][::-1], toe

def matched(left, right):
    """Both legs reach as high as the longer one, also when one is lost behind a tail."""
    legs = [left, right]
    long, short = (0, 1) if left[0][0][2] > right[0][0][2] else (1, 0)
    (line, wide, _), (low, low_wide, toe) = legs[long], legs[short]
    mirror = line * [-1, 1, 1]
    above = mirror[:, 2] > low[0][2] + 0.03
    if above.any():
        part = mirror[above]
        # the added part starts where the short one ends
        off = low[0] - mirror[np.abs(mirror[:, 2] - low[0][2]).argmin()]
        part = part + np.outer(1 - step((part[:, 2] - low[0][2]) / (part[0][2] - low[0][2])), off * [1, 1, 0])
        legs[short] = (np.r_[part, low], np.r_[wide[above], low_wide], toe)
    return legs

def leg_joints(line, wide, toe):
    """Hip, knee, heel, ball and toe. A knee points forward and a heel back, also when the leg is painted straight."""
    top, ball = line[0], line[-1]
    n = len(line)
    way = unit(ball - top)
    bow = (line - top - np.outer((line - top) @ way, way))[:, 1]
    heel = n * 3 // 10 + bow[n * 3 // 10:max(n * 8 // 10, n * 3 // 10 + 1)].argmax()
    long = np.linalg.norm(ball - top)
    # the thigh starts inside the body
    hip = top + np.array([-0.3 * top[0], 0.05 * long, 0.35 * long])
    knee = (hip + line[heel]) / 2
    knee[1] = min(knee[1], line[max(heel // 3, 0)][1] + 0.02 * long, (hip[1] + line[heel][1]) / 2 - 0.12 * long)
    back = line[heel] + [0, max(0.04 * long - bow[heel], 0), 0]
    return np.array([hip, knee, back, ball, toe]), np.array([wide[0], wide[heel // 2], wide[heel], wide[-1], wide[-1]])

def rings(p, away):
    """The middle and the width of the body at each distance from one of its ends."""
    at = np.arange(CELL, away[np.isfinite(away)].max(), CELL)
    line = [(a, q.mean(0), np.linalg.norm(q - q.mean(0), axis=1).mean()) for a in at if len(q := p[(away >= a) & (away < a + 1.5 * CELL)]) > 5]
    return (np.array(x) for x in zip(*line))

def find_neck(at, line, wide, shoulder):
    """How far from the snout each joint is: behind the skull first, the base of the neck last."""
    base = np.argmax((line[:, 1] > shoulder[1] - 0.02) | (at > 0.75))
    base = max(base, 8)
    w = np.convolve(np.pad(wide, 2, 'edge'), np.ones(5) / 5, 'valid')[:base]
    first = next((i for i in range(base // 5, base) if w[i] >= w[i:i + max(base // 6, 2)].max()), base // 3)
    skull = first + w[first:max(base * 8 // 10, first + 1)].argmin()
    if w[skull] > 0.93 * w[first]:
        skull = min(first + base // 6, base * 7 // 10)
    n = int(np.clip(round((at[base] - at[skull]) / 0.09), 1, 4))
    return np.linspace(at[skull], at[base], n + 1)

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
    hip = np.mean([j[0] for j, _ in legs.values()], 0)
    knee = max(j[1][2] for j, _ in legs.values())
    shoulder = np.mean([p[on & (abs(p[:, 0]) < c + 0.04)].min(0) for on, c in wings.values()], 0)
    cells, inv = pieces_of(q)

    def away_from(start):
        d = flood(cells, inv[start]) * CELL
        return d[inv]
    high = np.flatnonzero((q[:, 2] > knee) & (abs(q[:, 0]) < 0.12))
    snout = high[q[high, 1].argmin()]
    ahead = away_from(snout)
    at, line, wide = rings(q[np.isfinite(ahead)], ahead[np.isfinite(ahead)])
    neck = find_neck(at, line, wide, shoulder)
    place = lambda d, at, line: np.array([np.interp(d, at, x) for x in line.T]).T
    head = place(neck, at, line)
    # legs that reach back are no tail
    legs_away = np.min([np.linalg.norm(q[:, None, :2] - j[None, 2:, :2], axis=2).min(1) for j, _ in legs.values()], 0)
    behind = np.flatnonzero((abs(q[:, 0]) < 0.04) & (q[:, 2] < max(shoulder[2], hip[2] + 0.08)) & ((q[:, 2] > 0.6 * knee) | (legs_away > 0.12)))
    end = behind[q[behind, 1].argmax()]
    # a tail may also curve to one side
    aside = np.flatnonzero((q[:, 1] > hip[1]) & (legs_away > 0.12) & np.isfinite(ahead))
    far = aside[ahead[aside].argmax()] if len(aside) else end
    # and not just be a fan, which has the same corner on both sides
    curved = ahead[far] > ahead[end] + 0.15 and np.linalg.norm(q - q[far] * [-1, 1, 1], axis=1).min() > 0.1
    if curved:
        end = far
    rear = away_from(end)
    at, line, tail_wide = rings(q[np.isfinite(rear)], rear[np.isfinite(rear)])
    base = max(np.argmax(line[:, 1] < hip[1] + 0.07), 1)
    n = int(np.clip(round(at[base] / 0.1), 1, 8)) if at[base] > 0.05 else 0
    tail = np.linspace(at[base], 0, n + 1)
    if not curved:
        line[:, 0] = 0
    parts = dict(p=p, neck=neck, neck_joints=head, neck_wide=np.interp(neck, *(at_ for at_ in rings_width(q, ahead))), snout=q[snout],
        tail=tail, tail_joints=place(tail, at, line), tail_wide=np.interp(tail, at, tail_wide), ahead=spread_out(trunk, ahead), rear=spread_out(trunk, rear))
    for side, (j, wide) in legs.items():
        foot = np.linalg.norm(q - j[3], axis=1).argmin()
        away = away_from(foot)
        parts[side + 'Leg'], parts[side + 'LegWide'], parts[side + 'LegAway'] = (j, wide, spread_out(trunk, away))
        parts[side + 'LegTop'] = away[np.linalg.norm(q - (j[0] - [-0.3 * j[0][0], 0, 0]), axis=1).argmin()]
        parts[side + 'Wing'], parts[side + 'WingFrom'] = wings[side]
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

def rings_width(q, away):
    at, _, wide = rings(q[np.isfinite(away)], away[np.isfinite(away)])
    return at, wide

def spread_out(ids, values):
    out = np.full(len(ids), 9.0)
    out[ids] = np.where(np.isfinite(values), values, 9.0)
    return out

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
