"""What a body on two legs is made of: its legs, neck and tail, measured on points of its skin. It faces -Y."""
import numpy as np
from fit import clusters
from insect import CELL
from reptile import unit
from straighten import Reject, flood
from weights import step

def pieces_of(p):
    cells, inv = np.unique(np.floor(p / CELL).astype(int), axis=0, return_inverse=True)
    return cells, inv.ravel()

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
    hip = top + np.array([-0.3 * top[0], 0.05 * long, min(0.35 * long, 1.2 * wide[0])])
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

def rings_width(q, away):
    at, _, wide = rings(q[np.isfinite(away)], away[np.isfinite(away)])
    return at, wide

def spread_out(ids, values):
    out = np.full(len(ids), 9.0)
    out[ids] = np.where(np.isfinite(values), values, 9.0)
    return out

def measure(q, on, legs, shoulder, pointed=False):
    """Neck, tail and legs from the points q of a body, which are the marked ones of all points. shoulder: where its neck starts, if known.
    pointed: its tail ends in one tip, not in a fan."""
    hip = np.mean([j[0] for j, _ in legs.values()], 0)
    knee = max(j[1][2] for j, _ in legs.values())
    cells, inv = pieces_of(q)

    def away_from(start):
        d = flood(cells, inv[start]) * CELL
        return d[inv]
    high = np.flatnonzero((q[:, 2] > knee) & (abs(q[:, 0]) < 0.12))
    snout = high[q[high, 1].argmin()]
    ahead = away_from(snout)
    at, line, wide = rings(q[np.isfinite(ahead)], ahead[np.isfinite(ahead)])
    if shoulder is None:
        # a neck ends where the body starts to be half as thick as it gets
        full = 0.6 * wide[line[:, 1] < hip[1]].max()
        slim = len(line) // 8 + wide[len(line) // 8:np.argmax(line[:, 1] > hip[1] - 0.05)].argmin()
        shoulder = line[slim + np.argmax(wide[slim:] > full)]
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
    curved = pointed or ahead[far] > ahead[end] + 0.15 and np.linalg.norm(q - q[far] * [-1, 1, 1], axis=1).min() > 0.1
    if curved:
        end = far
    rear = away_from(end)
    at, line, tail_wide = rings(q[np.isfinite(rear)], rear[np.isfinite(rear)])
    base = max(np.argmax(line[:, 1] < hip[1] + 0.07), 1)
    n = int(np.clip(round(at[base] / 0.1), 1, 8)) if at[base] > 0.05 else 0
    tail = np.linspace(at[base], 0, n + 1)
    if not curved:
        line[:, 0] = 0
    parts = dict(p=q, neck=neck, neck_joints=head, neck_wide=np.interp(neck, *(at_ for at_ in rings_width(q, ahead))), snout=q[snout],
        tail=tail, tail_joints=place(tail, at, line), tail_wide=np.interp(tail, at, tail_wide), ahead=spread_out(on, ahead), rear=spread_out(on, rear))
    for side, (j, wide) in legs.items():
        away = away_from(np.linalg.norm(q - j[3], axis=1).argmin())
        parts[side + 'Leg'], parts[side + 'LegWide'], parts[side + 'LegAway'] = (j, wide, spread_out(on, away))
        parts[side + 'LegTop'] = away[np.linalg.norm(q - (j[0] - [-0.3 * j[0][0], 0, 0]), axis=1).argmin()]
    return parts
