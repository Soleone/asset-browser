"""Rig and animate a generated spider, scorpion, crab, ant, beetle, wasp, dragonfly or moth, or the lower half of a spider queen: blender -b -P insect.py -- in.glb folder spider|arachne|scorpion|crab|ant|beetle|wasp|dragonfly|moth.
Its shell is stiff, so every part turns as one piece and only the joints bend.
Writes mouth.blend, rigged.npz, one file per clip (M: joint matrices, P: skin, per frame) and clips.json, or reject.txt.
Units: degrees, and body lengths for distances. The creature faces -Y, so its left is +X."""
import bmesh, heapq, sys, json, numpy as np
from itertools import combinations
from pathlib import Path
from mathutils import Vector
from mathutils.kdtree import KDTree
sys.path.insert(0, str(Path(__file__).parent))
from body import arrays, load, save
from fit import surface_points
from gate import torn
from glass import see_through
from plant import strain
from reptile import FPS, about, bend_leg, keyed, turn, unit
from straighten import Reject, flood
from weights import along as bone_shares, step
SIZE = 1.5
CELL = 0.014
PAIRS = {'spider': 4, 'arachne': 4, 'scorpion': 4, 'crab': 4, 'ant': 3, 'beetle': 3, 'wasp': 3, 'dragonfly': 3, 'moth': 3}
# The parts that turn on the middle of the body. A spider's head is one piece with it, and so is what a beetle has under its wing cases.
# An ant's abdomen can curl.
PARTS = {'spider': ('Abdomen',), 'arachne': ('Abdomen',), 'scorpion': (), 'crab': (), 'ant': ('Head', 'Abdomen', 'AbdomenMid', 'AbdomenTip'), 'beetle': ('Head',),
    'wasp': ('Head', 'Abdomen', 'AbdomenMid', 'AbdomenTip'), 'dragonfly': ('Head', 'Abdomen', 'AbdomenMid', 'AbdomenTip'),
    'moth': ('Head', 'Abdomen', 'AbdomenMid', 'AbdomenTip')}
FLYING = ('wasp', 'dragonfly', 'moth')
CLAWED = ('scorpion', 'crab')

class ExtraLegs(Exception):
    """legs: the ones to take off, each a mask of the vertices of the mesh."""
    def __init__(self, legs):
        self.legs = legs

def tree_of(p):
    tree = KDTree(len(p))
    for i, x in enumerate(p):
        tree.insert(x, i)
    tree.balance()
    return tree

def facing(p):
    """How far to turn the mesh around so that its left and right side mirror each other, in radians."""
    q = p[::40, :] - p.mean(0)
    tree = tree_of(q)

    def lopsided(a):
        n = np.array([np.cos(a), np.sin(a), 0])
        return np.mean([min(tree.find(x)[2], 0.1) for x in q - 2 * np.outer(q @ n, n)])
    turns = np.radians(np.arange(0, 180, 4))
    best = turns[np.argmin([lopsided(a) for a in turns])]
    for reach in (3, 1):
        turns = best + np.radians(np.linspace(-reach, reach, 7))
        best = turns[np.argmin([lopsided(a) for a in turns])]
    return best

def bridged(p):
    """The points, with a few more where a wing or a foot stops just short of the body."""
    cells = np.unique(np.floor(p / CELL).astype(int), axis=0)
    left = np.isinf(flood(cells, int(abs(cells - np.median(cells, 0)).sum(1).argmin())))
    while left.any():
        tree = tree_of(cells[~left] * CELL)
        gap = [tree.find(c * CELL) for c in cells[left]]
        i = min(range(len(gap)), key=lambda k: gap[k][2])
        if gap[i][2] > 0.05 * SIZE:
            break
        a, b = cells[left][i], np.array(gap[i][0]) / CELL
        p = np.concatenate([p, (np.linspace(a, b, 20) + 0.5) * CELL])
        cells = np.unique(np.floor(p / CELL).astype(int), axis=0)
        left = np.isinf(flood(cells, int(abs(cells - np.median(cells, 0)).sum(1).argmin())))
    return p

def branches(p):
    """Everything that sticks out: (tip, how far each point is from it, its length up to a longer one or the middle), longest first."""
    cells, inv = np.unique(np.floor(p / CELL).astype(int), axis=0, return_inverse=True)
    inv = inv.ravel()
    middle = np.median(cells, 0)
    d = flood(cells, int(abs(cells - middle).sum(1).argmin()))
    if np.isinf(d[inv]).mean() > 0.01:
        raise Reject('This mesh is in several pieces')
    d[np.isinf(d)] = 0
    ix = {tuple(c): i for i, c in enumerate(cells)}
    part, length = {}, {}

    def end(i):
        while part[i] != i:
            i = part[i]
        return i
    # From the farthest cell inwards: parts grow from their ends until they meet. The shorter one ends there.
    for i in np.argsort(-d):
        near = [j for o in np.ndindex(3, 3, 3) if (j := ix.get(tuple(cells[i] + o - 1))) in part]
        ends = {end(j) for j in near}
        part[i] = max(ends, key=d.__getitem__, default=i)
        for e in ends - {part[i]}:
            part[e] = part[i]
            length[e] = d[e] - d[i]
        if not ends:
            length[i] = d[i]
    tips = [e for e in length if length[e] * CELL > 0.07]
    # specks beside the mesh are nowhere near a tip
    return [(p[inv == e].mean(0), np.minimum(flood(cells, e)[inv] * CELL, 2 * SIZE), length[e] * CELL) for e in sorted(tips, key=lambda e: -length[e])]

def profile(body):
    """The widest ball that fits into the body at each place along its length, and how high its middle is. Antennae don't count."""
    y = np.linspace(*np.percentile(body[:, 1], [0.1, 99.9]), 61)
    balls = []
    for a in y:
        s = body[abs(body[:, 1] - a) < 0.012 * SIZE]
        # between its skin above and below, not between two jaws
        core = s[abs(s[:, 0]) < 0.012 * SIZE, 2]
        z = np.linspace(core.min(), core.max(), 40) if len(core) > 5 else np.zeros(1)
        r = np.array([np.hypot(s[:, 0], s[:, 2] - k).min() if len(core) > 5 else 0 for k in z])
        balls.append((r.max(), z[r.argmax()]))
    return y, *np.array(balls).T

def follow(p, tip, away, bulge=2.2):
    """The middle of a leg from its tip to where it joins the body, how thick it is there and how far from the tip."""
    line, thick, at = [tip], [0], [0]
    for a in np.arange(CELL, away.max(), CELL):
        ring = p[(away >= a) & (away < a + 1.5 * CELL)]
        q = ring[np.linalg.norm(ring - line[-1], axis=1) < 0.08 * SIZE]
        # past the hip the skin spreads over the body
        if len(q) < max(5, 0.8 * len(ring)):
            break
        middle = q.mean(0)
        r = np.linalg.norm(q - middle, axis=1).mean()
        # the body is much thicker than the leg, even than its knee
        if a > 0.2 and r > bulge * np.median(thick[len(thick) // 3:]):
            break
        line.append(middle)
        thick.append(r)
        at.append(a)
    return (np.array(x)[::-1] for x in (line, thick, at))

def find_leg(p, tip, away):
    """Hip, knee, ankle and foot of a leg, how thick it is there, and how far up from the foot it joins the body."""
    line, thick, at = follow(p, tip, away)
    if at[0] < 0.2:
        raise Reject('A leg of this mesh is too short')
    # The knee and the ankle are where three straight pieces fit the leg best.
    n = len(line)

    def bow(i, j):
        w = unit(line[j] - line[i])
        off = line[i:j + 1] - line[i]
        return ((off - np.outer(off @ w, w)) ** 2).sum()
    knee, ankle = min(((i, j) for i in range(n // 5, n * 3 // 5) for j in range(i + n // 4, n - n // 7)),
        key=lambda k: bow(0, k[0]) + bow(*k) + bow(k[1], n - 1))
    joints = line[[0, knee, ankle, n - 1]]
    return joints, np.maximum(thick[[0, knee, ankle, max(ankle, n - 3)]], 0.008), at[0]

def spare_legs(parts, low, high, middle, pairs):
    """The legs a mesh has too many of. It has to stand on the same number of long legs on both sides. The pairs that stay are the
    ones with the most room to step."""
    stands = [b for b in parts if b[0][2] < low + 0.17 * (high - low) and b[2] > 0.4]
    left, right = (sorted((b for b in stands if (b[0][0] > middle) == side), key=lambda b: b[0][1]) for side in (True, False))
    if len(left) != len(right) or len(left) <= pairs:
        return []
    y = np.array([(a[0][1] + b[0][1]) / 2 for a, b in zip(left, right)])
    stay = max(combinations(range(len(y)), pairs), key=lambda rows: np.diff(y[list(rows)]).min())
    return [leg for side in (left, right) for row, leg in enumerate(side) if row not in stay]

def pairs_in_front(p, others, hips):
    """Jaws and feelers, for those the mesh has: a left and a right one, each as (joints, how thick, how far from the tip it starts, the branch)."""
    found = {}
    grown = []
    for tip, away, _ in others:
        if tip[1] < hips[:, 1].min() - 0.1 and tip[2] > 0.08:
            line, thick, at = follow(p, tip, away)
            if len(line) > 5:
                grown.append((line, thick, at, away))
    for a in grown:
        for b in grown:
            (la, ta, ea, _), (lb, tb, eb, _) = (a, b)
            if la[-1][0] <= lb[-1][0] or np.linalg.norm(la[-1] * [-1, 1, 1] - lb[-1]) > 0.1 or not 0.6 < ea[0] / eb[0] < 1.7:
                continue
            thin = np.median(ta) / ea[0] < 0.07
            # Spiders have feelers beside their fangs that look like fangs.
            if (kind := 'Feeler' if thin else 'Jaw') not in found or la[-1][0] - lb[-1][0] < np.subtract(*(x[0][-1][0] for x in found[kind])):
                found[kind] = (a, b)
    parts = {}
    for kind, pair in found.items():
        for side, (line, thick, at, away) in zip(('Left', 'Right'), pair):
            # its first rings still have some of the head in them
            k = np.argmax(thick <= 1.4 * np.median(thick))
            line, thick, at = (line[k:], thick[k:], at[k:])
            way = unit(line[-1] - line[0])
            off = line - line[0]
            elbow = len(line) // 4 + np.linalg.norm(off - np.outer(off @ way, way), axis=1)[len(line) // 4:-len(line) // 4].argmax()
            joints = line[[0, elbow, -1]] if kind == 'Feeler' else line[[0, -1]]
            parts[side + kind] = (joints, np.full(3, np.median(thick)), at[0], away)
    return parts

def claws(parts):
    """The two parts that are the fattest near their end: how many of the points lie there."""
    return sorted(parts, key=lambda b: ((b[1] > 0.05) & (b[1] < 0.3)).sum())[-2:]

def sort_claws(parts, middle, tail=None):
    """Which of the parts that stick out are its legs, its arms, what else ends at each claw (the second finger first) and what is left."""
    legs, arms, fingers, left = ([], {}, {}, [])
    for side, sign in (('Left', 1), ('Right', -1)):
        mine = [b for b in parts if b is not tail and sign * (b[0][0] - middle) > 0]
        limbs = mine[:5]
        if len(limbs) < 5:
            raise Reject('This mesh does not stand on eight separate legs with two arms in front')
        arm = min(limbs, key=lambda b: b[0][1])
        legs += [b for b in limbs if b is not arm]
        arms[side] = arm
        fingers[side] = [b for b in mine[5:] if np.linalg.norm(b[0] - arm[0]) < 0.3]
        left += [b for b in mine[5:] if np.linalg.norm(b[0] - arm[0]) >= 0.3]
    return legs, arms, fingers, left

def arms_and_tail(p, legs, arms, fingers, tail=None):
    """The joints of its arms, fingers and tail, if it has one, each as (joints, how thick, how far from the tip it starts, the branch)."""
    parts = {}
    for side, (tip, away, _) in arms.items():
        # the legs it touches and what else ends at the claw are no part of the way to the body
        rest = np.all([*(leg > top for *_, top, leg in legs), *(finger > long for _, finger, long in fingers[side])], 0)
        line, thick, at = follow(p[rest], tip, away[rest], np.inf)
        if at[0] < (0.45 if tail else 0.35):
            raise Reject('An arm of this mesh is too short')
        # the wrist is the narrowest place behind the claw, and the elbow where the rest bends most
        claw = np.where((at > 0.1) & (at < 0.4), thick, 0).argmax()
        wrist = np.where((at > at[claw]) & (at < at[claw] + 0.15), thick, 1).argmin()
        # the first rings still have some of the body in them
        shoulder = np.argmax(thick <= 1.45 * np.median(thick[:wrist]))
        way = unit(line[wrist] - line[shoulder])
        off = line[shoulder:wrist] - line[shoulder]
        third = len(off) // 3
        elbow = shoulder + third + np.linalg.norm(off - np.outer(off @ way, way), axis=1)[third:].argmax()
        k = [shoulder, elbow, wrist, -1]
        parts[side + 'Arm'] = (line[k], np.maximum(thick[k], 0.008), at[shoulder], away)
    for side in (side for side in fingers if fingers[side]):
        tip, away, long = fingers[side][0]
        line, thick, at = follow(p, tip, away)
        k = abs(at - long).argmin()
        parts[side + 'Finger'] = (line[[k, -1]], np.full(2, np.median(thick[k:])), at[k], away)
    if not tail:
        return parts
    tip, away, _ = tail
    line, thick, at = follow(p, tip, away)
    # its first rings are still the back of the body
    k = np.argmax(thick <= 1.4 * np.median(thick))
    line, thick, at = (line[k:], thick[k:], at[k:])
    if at[0] < 0.4:
        raise Reject('The tail of this mesh is too short')
    # the sting starts at the narrowest place near the end
    end = (at < 0.42 * at[0]) & (at > 0.2 * at[0])
    sting = np.flatnonzero(end)[thick[end].argmin()]
    k = [*np.linspace(0, sting, TAIL).round().astype(int), len(line) - 1]
    parts['Tail'] = (line[k], thick[k], at[k], away)
    return parts

def thin_from(y, wide, middle):
    """Where the long tail of a dragonfly starts: the first place behind the middle that is much thinner than the thorax."""
    behind = y > middle
    return y[behind][np.argmax(wide[behind] < 0.62 * wide[abs(y - middle) < 0.1].max())]

def find_wings(p, body, legs, others, hips, feet, kind):
    """Its wings, each as (joints, how thick, 0, minus how far each point is from where it joins the body).
    legs: which points are part of a leg. A knee can touch a wing."""
    y, wide, height = profile(body)
    off = np.hypot(p[:, 0], p[:, 2] - np.interp(p[:, 1], y, height))
    # they grow in front of the waist
    middle = hips[:, 1].mean()
    if kind == 'dragonfly':
        waist = thin_from(y, wide, middle)
    else:
        behind = (y > middle) & (y < y[np.argmax(np.where(y > middle + 0.1, wide, 0))])
        waist = y[behind][np.argmin(wide[behind])]
    cells, inv = np.unique(np.floor(p / CELL).astype(int), axis=0, return_inverse=True)
    inv = inv.ravel()
    tips = [tip for tip, _, _ in others if tip[2] > hips[:, 2].max() and abs(tip[0]) > 0.15 * SIZE and tip[1] > hips[:, 1].min()]
    # The body is seldom round. The tightest tube around it that leaves each wing alone in the open is where the wings start.
    ball = np.interp(p[:, 1], y, wide)
    for k in np.arange(1.1, 4, 0.1):
        out = np.bincount(inv, (off > k * ball + 0.01) & ~legs) > 0.5 * np.bincount(inv)
        wings = []
        for tip in tips:
            if any(np.linalg.norm(p[wing] - tip, axis=1).min() < 2 * CELL for wing, _ in wings):
                continue
            ids = np.flatnonzero(out)
            start = np.linalg.norm((cells[ids] + 0.5) * CELL - tip, axis=1).argmin()
            wing = np.zeros(len(cells), bool)
            wing[ids[np.isfinite(flood(cells[ids], start))]] = True
            wings.append((wing[inv], tip))
        # the end of a fat abdomen sticks out of the tube too
        wings = [w for w in wings if w[0].sum() > 0.15 * max(x.sum() for x, _ in wings)]
        sides = [np.sign(tip[0]) for _, tip in wings]
        if {1, -1} <= set(sides) and not any((np.sign(p[wing, 0]) != side).mean() > 0.02 or any(np.linalg.norm(p[wing] - foot, axis=1).min() < 0.1 for foot in feet)
                for (wing, _), side in zip(wings, sides)):
            break
    else:
        raise Reject('The wings of this mesh are not clear of its body and legs')
    parts = {}
    for side, sign in (('Left', 1), ('Right', -1)):
        mine = sorted((w for w, way in zip(wings, sides) if way == sign), key=lambda w: p[w[0], 1].min())
        for name, (wing, _) in zip(('Wing', 'HindWing'), mine):
            tree = tree_of(p[~wing & (p[:, 1] < waist)])
            q = p[wing]
            gap = np.array([tree.find(x)[2] for x in q])
            edge = q[gap < max(1.5 * CELL, 1.2 * gap.min())]
            root = edge.mean(0)
            tree = tree_of(edge)
            far = np.full(len(p), 0.1)
            far[wing] = [-tree.find(x)[2] for x in q]
            tip = p[far <= np.percentile(far[wing], 2)].mean(0)
            long = np.linalg.norm(tip - root)
            parts[side + name] = (np.array([root, (root + tip) / 2, tip]), np.array([0.015, 0.3 * long, 0.3 * long]), 0, far)
    return parts, waist

def along_skin(v, f, wings, waist):
    """The wings again, with how far each vertex is from where they join the body. The edge of a wing can lie so close over a fat
    abdomen that only the skin between them tells which is which."""
    spots, ids = np.unique(v.round(5), axis=0, return_inverse=True)
    ids = ids.ravel()
    near = [set() for _ in spots]
    for a, b, c in ids[f]:
        near[a] |= {b, c}
        near[b] |= {a, c}
        near[c] |= {a, b}
    far = {name: np.zeros(len(spots)) for name in wings}
    for name, wing in wings.items():
        far[name][ids] = wing[3]
    owner = np.full(len(spots), '', dtype=object)
    owner[(spots[:, 1] < waist) | (spots[:, 2] < min(wing[0][0][2] for wing in wings.values()) - 0.06)] = 'body'
    for name in wings:
        owner[far[name] < -0.03] = name
    todo = [(0.0, i) for i in np.flatnonzero(owner != '')]
    dist = np.where(owner != '', 0, np.inf)
    while todo:
        d, i = heapq.heappop(todo)
        for j in near[i] if d <= dist[i] else ():
            if (way := d + np.linalg.norm(spots[i] - spots[j])) < dist[j]:
                dist[j], owner[j] = way, owner[i]
                heapq.heappush(todo, (way, j))
    found = {}
    for name, (joints, thick, top, _) in wings.items():
        over = spots[:, 1] >= waist
        found[name] = (joints, thick, top, np.where(over & (owner != ''), np.where(owner == name, -np.linalg.norm(spots - joints[0], axis=1), 0.1), far[name])[ids])
    return found

# move: (side, back, up); turn: (pitch, yaw, roll) of the whole body, pitch + is nose down; head: pitch and yaw; belly: how far
# the abdomen hangs and how far it points to its left. first, second: how much the front legs have left the ground,
# and where to, seen from the body: (share, out, back, up). air: how far the body takes all feet along. curl: how far
# the legs have folded over the belly. jaw: how far both jaws open, below 0 is shut, and how much farther the left than the right one.
# feel: how far the feelers point up and out, and how much more the left than the right one.
# arm: how far its arms point up and out, how far they are stretched (1 is straight, below 0 folded in) and how much
# farther up the left than the right one. claw: how far they open, and how much farther the left one. tail: how steep each
# of its joints is, 0 is straight back, 90 up and 180 forwards. sway: how far the tail bends to its right.
# wing: how far the wings are spread (0 is folded over the back), how far they then point back and up, and how far their front edge
# is up. flap: how far they beat up and down. dangle: how far the legs hang down while it flies.
REST = dict(move=(0.0, 0, 0), turn=(0.0, 0, 0), head=(0.0, 0), belly=(0.0, 0), first=(0.0, 0, 0, 0), second=(0.0, 0, 0, 0), air=0.0, curl=0.0, jaw=(0.0, 0), feel=(0.0, 0, 0), arm=(0.0, 0, 0, 0), claw=(0.0, 0), tail=(0.0,) * 6, sway=0.0, wing=(0.0, 0, 0, 0), flap=0.0, dangle=0.0)
TAIL = 6
HIT = dict(end=18, jaw={0:(0,0),3:(16,0),9:(4,0),18:(0,0)}, feel={0:(0,0,0),4:(18,12,6),10:(-6,0,-3),18:(0,0,0)}, move={0:(0,0,0),3:(.02,.055,-.02),9:(0,.015,.01),18:(0,0,0)}, turn={0:(0,0,0),3:(-9,-9,7),9:(3,2,-2),18:(0,0,0)}, head={0:(0,0),3:(-14,16),18:(0,0)}, belly={0:(0,0),4:(-8,8),10:(-5,-3),18:(0,0)},
  first={0:(0,0,0,0),3:(1,-.02,.06,.09),10:(0,0,0,0),18:(0,0,0,0)})
DEATH = dict(end=54, jaw={0:(0,0),6:(28,0),18:(10,0),26:(20,0),40:(12,3),54:(12,3)}, feel={0:(0,0,0),6:(20,14,0),20:(-10,4,8),34:(6,14,-6),54:(8,16,-5)}, move={0:(0,0,0),5:(0,.02,.05),15:(.07,0,.13),24:(.10,0,0),54:(.10,0,0)}, turn={0:(0,0,0),5:(-10,-6,-14),15:(4,0,-105),24:(0,4,-184),29:(0,4,-173),35:(0,4,-180),54:(0,4,-180)},
  belly={0:(0,0),24:(8,0),36:(0,0),54:(0,0)}, air={0:0,5:.2,10:1,54:1}, curl={0:0,8:.1,24:.45,33:.3,46:1,54:1})
EAT = dict(end=72, jaw={0:(0,0),10:(16,0),16:(-9,0),22:(12,5),28:(-9,0),34:(14,-5),40:(-9,0),46:(12,5),52:(-9,0),58:(9,-4),64:(-3,0),72:(0,0)}, feel={0:(0,0,0),12:(-8,-6,4),24:(-4,-8,-6),36:(-9,-4,6),48:(-4,-8,-5),60:(-8,-4,4),72:(0,0,0)}, move={0:(0,0,0),12:(0,-.01,-.03),60:(0,-.01,-.03),72:(0,0,0)}, turn={0:(0,0,0),12:(7,0,0),22:(9,3,0),32:(7,-2,0),42:(9,-3,0),52:(7,2,0),60:(8,0,0),72:(0,0,0)},
  head={0:(0,0),12:(10,0),19:(18,5),26:(8,-4),33:(18,-6),40:(8,4),47:(18,5),54:(8,0),72:(0,0)}, belly={0:(0,0),30:(-4,0),50:(3,0),72:(0,0)},
  first={0:(0,0,0,0),10:(1,-.05,-.03,.05),20:(1,-.09,-.01,.02),28:(1,-.05,-.04,.06),36:(1,-.09,-.01,.02),44:(1,-.05,-.04,.06),52:(1,-.09,-.01,.02),60:(1,-.04,-.02,.05),72:(0,0,0,0)})
# None is the shape the tail of the mesh has. STRIKE is as low as its back allows, between the two in ARCS.
COIL, HIGH, STRIKE = ((62, 88, 118, 150, 190, 255), (48, 72, 100, 130, 165, 235), 'strike')
ARCS = np.array([(126, 166, 180, 183, 187, 208), (92, 128, 160, 186, 205, 228)])
ACTIONS = {
 'scorpion': {
  'Grab': dict(end=34, move={0:(0,0,0),8:(0,.05,.01),12:(0,-.09,-.01),20:(0,-.06,-.01),34:(0,0,0)}, turn={0:(0,0,0),8:(-4,0,0),12:(4,0,0),34:(0,0,0)}, tail={0:None,10:HIGH,24:HIGH,34:None}, sway={0:0,12:0,20:6,34:0},
   arm={0:(0,0,0,0),8:(18,34,-.5,0),12:(2,-10,.9,0),16:(2,-12,.85,0),24:(10,-12,-.4,0),34:(0,0,0,0)}, claw={0:(0,0),7:(34,0),11:(36,0),14:(-30,0),24:(-30,0),34:(0,0)}),
  'Sting': dict(end=40, move={0:(0,0,0),11:(0,.05,.02),15:(0,-.20,.05),21:(0,-.19,.05),40:(0,0,0)}, turn={0:(0,0,0),11:(-6,0,0),15:(15,0,0),21:(14,0,0),40:(0,0,0)}, tail={0:None,10:COIL,12:COIL,15:STRIKE,17:STRIKE,20:STRIKE,30:HIGH,40:None}, sway={0:0,40:0},
   arm={0:(0,0,0,0),10:(16,20,-.2,0),15:(4,30,.2,0),21:(4,30,.2,0),40:(0,0,0,0)}, claw={0:(0,0),10:(32,0),21:(30,0),32:(-10,0),40:(0,0)}),
  'Threat': dict(end=66, move={0:(0,0,0),12:(0,.03,.02),52:(0,.03,.02),66:(0,0,0)}, turn={0:(0,0,0),12:(-9,0,0),20:(-8,4,2),32:(-10,-4,-2),44:(-8,4,2),52:(-9,0,0),66:(0,0,0)}, tail={0:None,12:COIL,20:HIGH,28:COIL,36:HIGH,44:COIL,52:COIL,66:None}, sway={0:0,20:14,32:-14,44:14,54:0,66:0},
   arm={0:(0,0,0,0),12:(26,26,.1,0),20:(24,28,.1,8),32:(28,24,.1,-8),44:(24,28,.1,8),52:(26,26,.1,0),66:(0,0,0,0)}, claw={0:(0,0),12:(36,0),17:(32,0),19:(-30,0),23:(34,0),31:(36,0),33:(-30,0),37:(34,0),52:(34,0),66:(0,0)}),
  'Hit': dict(end=18, move={0:(0,0,0),3:(.02,.055,-.02),9:(0,.015,.01),18:(0,0,0)}, turn={0:(0,0,0),3:(-6,-9,6),9:(2,2,-2),18:(0,0,0)}, tail={0:None,4:COIL,18:None}, sway={0:0,4:-24,10:12,18:0}, arm={0:(0,0,0,0),3:(22,14,-.5,6),10:(4,4,-.1,0),18:(0,0,0,0)}, claw={0:(0,0),3:(30,0),10:(6,0),18:(0,0)}),
  'Eat': dict(end=72, move={0:(0,0,0),12:(0,-.01,-.015),60:(0,-.01,-.015),72:(0,0,0)}, turn={0:(0,0,0),12:(4,0,0),24:(5,2,0),36:(5,-2,0),48:(5,2,0),60:(4,0,0),72:(0,0,0)}, sway={0:0,20:5,44:-5,72:0}, tail={0:None,72:None},
   arm={0:(0,0,0,0),10:(-4,-4,.35,0),20:(4,-16,-.75,12),28:(-3,-10,.05,-14),36:(4,-16,-.75,-12),44:(-3,-10,.05,14),52:(4,-16,-.75,12),62:(-3,-4,.1,0),72:(0,0,0,0)}, claw={0:(0,0),8:(26,0),12:(-30,0),24:(-30,0),28:(4,18),32:(-30,0),40:(-30,0),44:(4,-18),48:(-30,0),60:(-20,0),72:(0,0)}),
  'Death': dict(end=54, move={0:(0,0,0),5:(0,.03,.04),12:(.01,.02,-.02),22:(.02,.0,-.3),54:(.02,.0,-.3)}, turn={0:(0,0,0),5:(-8,-6,-6),12:(4,3,4),22:(3,5,5),28:(1,5,3),54:(1,5,3)}, tail={0:None,6:COIL,12:STRIKE,17:COIL,30:(20,-10,-40,-40,-30,-20),54:(20,-10,-40,-40,-30,-20)}, sway={0:0,8:-20,15:22,30:38,40:46,54:46}, curl={0:0,12:.08,26:.34,38:.45,54:.45},
   arm={0:(0,0,0,0),5:(28,18,-.2,6),12:(16,10,.2,-6),24:(-30,12,.25,0),54:(-30,14,.2,0)}, claw={0:(0,0),5:(36,0),12:(-20,0),18:(26,0),30:(8,6),54:(12,8)}),
 },
 'spider': {
  'Bite': dict(end=28, jaw={0:(0,0),8:(46,0),11:(40,0),13:(-9,0),18:(-4,0),28:(0,0)}, move={0:(0,0,0),8:(0,.07,-.02),12:(0,-.11,.0),16:(0,-.10,-.02),28:(0,0,0)}, turn={0:(0,0,0),8:(-15,0,0),12:(13,0,0),16:(11,0,0),28:(0,0,0)}, belly={0:(0,0),8:(-8,0),13:(-9,0),28:(0,0)},
   first={0:(0,0,0,0),7:(1,.02,-.02,.20),12:(1,-.05,-.10,.05),17:(1,-.04,-.06,.03),27:(0,0,0,0),28:(0,0,0,0)}),
  'Stab': dict(end=32, jaw={0:(0,0),10:(26,0),18:(12,0),32:(0,0)}, move={0:(0,0,0),10:(0,.04,.02),14:(0,-.06,-.01),18:(0,-.05,-.01),32:(0,0,0)}, turn={0:(0,0,0),10:(-24,0,0),14:(6,0,0),18:(5,0,0),32:(0,0,0)}, belly={0:(0,0),10:(-12,0),15:(-6,0),32:(0,0)},
   first={0:(0,0,0,0),10:(1,-.05,.0,.46),14:(1,-.09,-.10,.0),18:(1,-.09,-.10,.01),30:(0,0,0,0),32:(0,0,0,0)}),
  'Threat': dict(end=66, jaw={0:(0,0),12:(42,0),20:(34,6),30:(44,-6),40:(34,6),52:(40,0),66:(0,0)}, move={0:(0,0,0),12:(0,.05,.03),52:(0,.05,.03),66:(0,0,0)}, turn={0:(0,0,0),12:(-30,0,0),20:(-28,5,3),30:(-31,-5,-3),40:(-28,5,3),52:(-30,0,0),66:(0,0,0)}, belly={0:(0,0),12:(-12,0),52:(-12,0),66:(0,0)},
   first={0:(0,0,0,0),12:(1,.02,.04,.46),20:(1,.06,.02,.40),30:(1,.0,.06,.48),40:(1,.06,.02,.40),52:(1,.02,.04,.46),64:(0,0,0,0),66:(0,0,0,0)},
   second={0:(0,0,0,0),14:(1,.0,-.04,.30),24:(1,.02,-.02,.35),34:(1,.0,-.06,.27),44:(1,.02,-.02,.35),52:(1,.0,-.04,.30),62:(0,0,0,0),66:(0,0,0,0)}),
  'Leap': dict(end=44, jaw={0:(0,0),13:(6,0),19:(46,0),25:(-9,0),32:(-4,0),44:(0,0)}, move={0:(0,0,0),10:(0,.05,-.08),13:(0,0,.04),18:(0,-.22,.20),24:(0,-.42,.0),28:(0,-.42,-.05),33:(0,-.3,.04),38:(0,-.02,.0),44:(0,0,0)}, turn={0:(0,0,0),10:(-6,0,0),14:(-20,0,0),20:(-4,0,0),24:(10,0,0),32:(0,0,0),44:(0,0,0)},
   belly={0:(0,0),10:(-8,0),18:(4,0),25:(-10,0),44:(0,0)}, air={0:0,12:0,14:1,23:1,38:1,44:1}, first={0:(0,0,0,0),13:(0,0,0,0),18:(1,.0,-.06,.16),24:(0,0,0,0),44:(0,0,0,0)}),
 },
 'ant': {
  'Bite': dict(end=26, jaw={0:(0,0),8:(38,0),10:(36,0),13:(-9,0),20:(-9,0),26:(0,0)}, feel={0:(0,0,0),8:(16,-10,0),13:(22,-14,0),26:(0,0,0)}, move={0:(0,0,0),8:(0,.05,.0),12:(0,-.10,-.01),16:(0,-.09,-.01),26:(0,0,0)}, turn={0:(0,0,0),8:(-8,0,0),12:(5,0,0),26:(0,0,0)}, head={0:(0,0),8:(-26,0),12:(12,0),15:(6,14),18:(6,-14),21:(4,6),26:(0,0)}, belly={0:(0,0),8:(8,0),13:(-8,0),26:(0,0)}),
  'Sting': dict(end=40, jaw={0:(0,0),10:(34,0),15:(-9,0),26:(-9,0),40:(0,0)}, feel={0:(0,0,0),12:(16,10,0),18:(8,-12,3),25:(12,-10,-3),40:(0,0,0)}, move={0:(0,0,0),12:(0,.02,.09),17:(0,-.06,.08),25:(0,-.06,.08),40:(0,0,0)}, turn={0:(0,0,0),12:(-10,0,0),17:(-12,0,0),25:(-12,0,0),40:(0,0,0)}, head={0:(0,0),12:(6,0),25:(8,0),40:(0,0)}, belly={0:(0,0),12:(66,0),17:(122,0),20:(108,0),23:(122,0),40:(0,0)},
   first={0:(0,0,0,0),12:(1,-.03,-.06,.14),25:(1,-.03,-.08,.12),38:(0,0,0,0),40:(0,0,0,0)}),
  'Threat': dict(end=60, jaw={0:(0,0),10:(36,0),17:(30,0),20:(-9,0),24:(34,0),30:(38,0),37:(30,0),40:(-9,0),44:(32,0),60:(0,0)}, feel={0:(0,0,0),10:(16,10,0),20:(10,14,7),30:(18,8,-7),40:(10,14,7),60:(0,0,0)}, move={0:(0,0,0),10:(0,.03,.03),48:(0,.03,.03),60:(0,0,0)}, turn={0:(0,0,0),10:(-20,0,0),20:(-18,5,0),30:(-21,-5,0),40:(-18,5,0),48:(-20,0,0),60:(0,0,0)}, head={0:(0,0),10:(-8,0),20:(-4,12),30:(-8,-12),40:(-4,12),48:(-6,0),60:(0,0)},
   belly={0:(0,0),10:(-14,0),20:(-10,8),30:(-16,-8),40:(-10,8),60:(0,0)}, first={0:(0,0,0,0),10:(1,.02,-.02,.20),20:(1,.04,-.04,.16),30:(1,.02,-.02,.22),40:(1,.04,-.04,.16),48:(1,.02,-.02,.2),58:(0,0,0,0),60:(0,0,0,0)}),
 },
 'beetle': {
  'Bite': dict(end=26, jaw={0:(0,0),8:(36,0),10:(34,0),13:(-12,0),20:(-12,0),26:(0,0)}, move={0:(0,0,0),8:(0,.05,.0),12:(0,-.10,-.02),16:(0,-.09,-.02),26:(0,0,0)}, turn={0:(0,0,0),8:(-7,0,0),12:(6,0,0),26:(0,0,0)}, head={0:(0,0),8:(-16,0),12:(8,0),15:(4,10),18:(4,-10),26:(0,0)}),
  'Toss': dict(end=36, jaw={0:(0,0),9:(32,0),13:(30,0),16:(-12,0),19:(-10,0),24:(30,0),36:(0,0)}, move={0:(0,0,0),9:(0,.03,-.04),14:(0,-.12,-.04),19:(0,-.09,.04),24:(0,-.07,.03),36:(0,0,0)}, turn={0:(0,0,0),9:(9,0,0),14:(11,0,0),19:(-24,0,0),24:(-18,0,0),36:(0,0,0)}, first={0:(0,0,0,0),14:(0,0,0,0),19:(1,.02,-.04,.10),24:(1,.02,-.04,.06),32:(0,0,0,0),36:(0,0,0,0)}, head={0:(0,0),9:(12,0),14:(14,0),19:(-26,0),24:(-18,0),36:(0,0)}),
  'Threat': dict(end=60, jaw={0:(0,0),10:(34,0),17:(28,0),20:(-12,0),24:(32,0),30:(36,0),37:(28,0),40:(-12,0),44:(30,0),60:(0,0)}, move={0:(0,0,0),10:(0,.03,.04),48:(0,.03,.04),60:(0,0,0)}, turn={0:(0,0,0),10:(-20,0,0),20:(-17,4,3),30:(-21,-4,-3),40:(-17,4,3),48:(-20,0,0),60:(0,0,0)}, head={0:(0,0),10:(-14,0),20:(-6,10),30:(-14,-10),40:(-6,10),60:(0,0)},
   first={0:(0,0,0,0),10:(1,.02,-.03,.18),20:(1,.05,-.04,.13),30:(1,.02,-.03,.2),40:(1,.05,-.04,.13),48:(1,.02,-.03,.18),58:(0,0,0,0),60:(0,0,0,0)}),
 },
}
# How the legs of a spider queen help while the human half attacks. human.py moves the rest.
ACTIONS['arachne'] = {name: ACTIONS['spider'][name] for name in ('Stab', 'Leap')} | {
  'Slash': dict(end=36, move={0:(0,0,0),9:(0,.05,-.01),13:(0,-.09,-.01),18:(0,-.08,-.01),36:(0,0,0)}, turn={0:(0,0,0),9:(-5,-5,0),13:(5,6,0),18:(4,5,0),36:(0,0,0)}, belly={0:(0,0),9:(-5,4),14:(6,-5),36:(0,0)}),
  'Thrust': dict(end=32, move={0:(0,0,0),9:(0,.06,-.02),13:(0,-.12,-.02),17:(0,-.11,-.02),32:(0,0,0)}, turn={0:(0,0,0),9:(-5,-4,0),13:(6,4,0),17:(5,4,0),32:(0,0,0)}, belly={0:(0,0),9:(-6,0),14:(6,0),32:(0,0)}),
  'Shoot': dict(end=56, move={0:(0,0,0),14:(0,.03,-.01),41:(0,.03,-.01),44:(0,.05,-.01),56:(0,0,0)}, turn={0:(0,0,0),14:(-4,0,0),41:(-4,0,0),44:(-7,0,0),56:(0,0,0)}, belly={0:(0,0),14:(-4,0),44:(-7,0),56:(0,0)}),
  'Throw': dict(end=36, move={0:(0,0,0),11:(0,.07,.0),15:(0,-.11,-.01),19:(0,-.10,-.01),36:(0,0,0)}, turn={0:(0,0,0),11:(-10,-4,0),15:(7,5,0),36:(0,0,0)}, belly={0:(0,0),11:(-8,0),16:(8,0),36:(0,0)}, first={0:(0,0,0,0),8:(1,.0,-.02,.10),11:(1,.0,-.03,.16),15:(1,-.02,-.08,.01),24:(1,-.02,-.08,.01),30:(1,.0,-.03,.05),34:(0,0,0,0),36:(0,0,0,0)}),
  'Cast': dict(end=52, move={0:(0,0,0),14:(0,.04,-.02),24:(0,.05,-.02),29:(0,-.05,.0),38:(0,-.04,.0),52:(0,0,0)}, turn={0:(0,0,0),14:(-5,0,0),24:(-9,0,0),29:(5,0,0),52:(0,0,0)}, belly={0:(0,0),24:(-10,0),30:(8,0),52:(0,0)}),
  'Threat': dict(end=60, move={0:(0,0,0),8:(0,-.01,-.03),16:(0,.04,.03),44:(0,.04,.03),60:(0,0,0)}, turn={0:(0,0,0),8:(4,0,0),16:(-14,0,0),24:(-13,4,2),34:(-15,-4,-2),44:(-14,0,0),60:(0,0,0)}, belly={0:(0,0),16:(-10,0),44:(-10,0),60:(0,0)},
   first={0:(0,0,0,0),9:(0,0,0,0),16:(1,.04,-.02,.34),24:(1,.08,-.02,.28),34:(1,.03,-.0,.36),44:(1,.06,-.02,.30),54:(1,.0,.0,.05),58:(0,0,0,0),60:(0,0,0,0)}),
  # its legs give way
  'Death': {k: x for k, x in ACTIONS['scorpion']['Death'].items() if k in ('end', 'move', 'turn', 'curl')},
}
# A crab does much of what a scorpion does, without a tail.
ACTIONS['crab'] = {name: {k: x for k, x in ACTIONS['scorpion'][name].items() if k not in ('tail', 'sway')} for name in ('Grab', 'Hit', 'Eat')} | {
  'Slam': dict(end=36, move={0:(0,0,0),10:(0,.06,.03),14:(0,-.10,-.02),20:(0,-.09,-.02),36:(0,0,0)}, turn={0:(0,0,0),10:(-20,0,0),14:(11,0,0),20:(9,0,0),36:(0,0,0)}, arm={0:(0,0,0,0),9:(62,8,.3,0),11:(66,8,.3,0),14:(-14,-4,.8,0),20:(-12,-4,.7,0),36:(0,0,0,0)}, claw={0:(0,0),9:(30,0),13:(-30,0),22:(-30,0),36:(0,0)}),
  'Threat': dict(end=66, move={0:(0,0,0),12:(0,.03,.04),52:(0,.03,.04),66:(0,0,0)}, turn={0:(0,0,0),12:(-17,0,0),20:(-16,3,5),32:(-18,-3,-5),44:(-16,3,5),52:(-17,0,0),66:(0,0,0)},
   arm={0:(0,0,0,0),12:(46,22,.3,0),20:(42,24,.3,16),32:(48,20,.3,-16),44:(42,24,.3,16),52:(46,22,.3,0),66:(0,0,0,0)}, claw={0:(0,0),12:(36,0),17:(32,0),19:(-30,0),23:(34,0),31:(36,0),33:(-30,0),37:(34,0),52:(34,0),66:(0,0)}),
  'Death': dict(DEATH, arm={0:(0,0,0,0),6:(40,20,.3,8),16:(20,24,.2,-8),26:(-8,10,.1,0),34:(14,16,.2,6),46:(-20,-6,-.5,0),54:(-20,-6,-.5,0)}, claw={0:(0,0),6:(36,0),16:(-20,0),26:(30,0),40:(6,4),54:(10,6)}),
}
# In the air, a wasp is this many body lengths above where it stands.
FLY = 0.42
HOVER = dict(move=(0.0, 0, FLY), turn=(-20.0, 0, 0), head=(16.0, 0), belly=(26.0, 0), air=1.0, dangle=1.0, wing=(1.0, 14, 20, 0), flap=44.0)
above = lambda z: FLY + z
ACTIONS['wasp'] = {
  'Hover': dict(still=HOVER, end=48, move={0:(0,0,FLY),12:(.015,0,above(.025)),24:(0,0,FLY),36:(-.015,0,above(.025)),48:(0,0,FLY)}, turn={0:(-20,0,0),12:(-18,2,3),24:(-21,0,0),36:(-18,-2,-3),48:(-20,0,0)}, belly={0:(26,0),14:(31,3),38:(22,-3),48:(26,0)}),
  'Fly': dict(still=dict(HOVER, head=(0.0, 0), wing=(1.0, 12, 20, 8), flap=45.0), end=32, move={0:(0,0,FLY),8:(.01,0,above(.02)),16:(0,0,FLY),24:(-.01,0,above(.02)),32:(0,0,FLY)}, turn={0:(6,0,0),8:(8,1,4),16:(6,0,0),24:(8,-1,-4),32:(6,0,0)}, belly={0:(4,0),10:(8,0),26:(1,0),32:(4,0)}),
  'TakeOff': dict(still=HOVER, end=32, move={0:(0,0,0),8:(0,.01,-.04),13:(0,0,.10),24:(0,0,above(.04)),32:(0,0,FLY)}, turn={0:(0,0,0),8:(4,0,0),13:(-26,0,0),24:(-24,0,0),32:(-20,0,0)}, head={0:(0,0),13:(14,0),32:(16,0)}, belly={0:(0,0),8:(-6,0),16:(12,0),32:(26,0)},
   air={0:0,9:0,14:1,32:1}, dangle={0:0,12:0,22:1,32:1}, wing={0:(0,14,20,0),7:(1,14,30,0),12:(1,14,20,0),32:(1,14,20,0)}, flap={0:0,5:0,10:40,14:50,24:48,32:44}),
  'Land': dict(still=HOVER, end=36, move={0:(0,0,FLY),14:(0,0,.10),18:(0,0,-.03),24:(0,0,.01),36:(0,0,0)}, turn={0:(-20,0,0),12:(-24,0,0),18:(-2,0,0),24:(2,0,0),36:(0,0,0)}, head={0:(16,0),14:(14,0),24:(0,0),36:(0,0)}, belly={0:(26,0),16:(8,0),20:(-6,0),36:(0,0)},
   air={0:1,12:1,17:0,36:0}, dangle={0:1,5:1,14:0,36:0}, wing={0:(1,14,20,0),20:(1,14,16,0),32:(0,14,20,0),36:(0,14,20,0)}, flap={0:44,14:48,18:34,22:0,36:0}),
  'Sting': dict(still=HOVER, end=48, jaw={0:(0,0),10:(30,0),16:(-6,0),30:(-6,0),48:(0,0)}, move={0:(0,0,FLY),10:(0,.12,above(.12)),16:(0,-.34,above(-.13)),20:(0,-.26,above(-.10)),24:(0,-.38,above(-.13)),29:(0,-.30,above(-.06)),48:(0,0,FLY)}, turn={0:(-20,0,0),10:(-34,0,0),16:(-62,0,0),20:(-52,0,0),24:(-64,0,0),30:(-40,0,0),48:(-20,0,0)},
   head={0:(16,0),10:(20,0),16:(30,0),30:(24,0),48:(16,0)}, belly={0:(26,0),10:(8,0),16:(84,0),20:(66,0),24:(88,0),32:(40,0),48:(26,0)}),
  'Bite': dict(still=HOVER, end=36, jaw={0:(0,0),9:(40,0),13:(36,0),15:(-9,0),19:(-9,0),36:(0,0)}, move={0:(0,0,FLY),9:(0,.10,above(.08)),14:(0,-.34,above(-.12)),19:(0,-.32,above(-.13)),36:(0,0,FLY)}, turn={0:(-20,0,0),9:(-34,0,0),14:(10,0,0),19:(6,0,0),36:(-20,0,0)}, head={0:(16,0),9:(4,0),14:(14,0),17:(8,12),20:(8,-12),24:(12,0),36:(16,0)}, belly={0:(26,0),9:(10,0),14:(30,0),36:(26,0)}),
  'Hit': dict(still=HOVER, end=24, jaw=HIT['jaw'], move={0:(0,0,FLY),4:(.03,.15,above(-.07)),12:(.02,.08,above(-.04)),24:(0,0,FLY)}, turn={0:(-20,0,0),4:(-44,-16,24),12:(-12,6,-8),24:(-20,0,0)}, head={0:(16,0),4:(-6,16),24:(16,0)}, belly={0:(26,0),4:(50,8),12:(14,-4),24:(26,0)}, wing={0:(1,14,20,0),4:(1,-6,26,0),12:(1,14,20,0),24:(1,14,20,0)}, flap={0:44,4:16,12:50,24:44}),
  'Threat': dict(end=60, jaw=ACTIONS['ant']['Threat']['jaw'], feel=ACTIONS['ant']['Threat']['feel'], move=ACTIONS['ant']['Threat']['move'], turn=ACTIONS['ant']['Threat']['turn'], head=ACTIONS['ant']['Threat']['head'], first=ACTIONS['ant']['Threat']['first'], belly={0:(0,0),12:(24,0),24:(30,8),36:(24,-8),48:(30,0),60:(0,0)},
   wing={0:(0,14,34,0),10:(1,14,34,0),48:(1,14,34,0),60:(0,14,34,0)}, flap={0:0,10:0,13:20,20:20,23:0,30:0,33:20,42:20,46:0,60:0}),
  'Death': dict(still=HOVER, end=60, jaw=DEATH['jaw'], move={0:(0,0,FLY),4:(.02,.05,above(.05)),20:(.06,.02,-.35),24:(.07,0,-.20),28:(.07,0,-.35),60:(.07,0,-.35)}, turn={0:(-20,0,0),4:(-40,-20,-20),12:(-10,60,-100),20:(0,110,-178),24:(4,116,-172),28:(0,118,-180),60:(0,118,-180)}, head={0:(16,0),20:(-6,0),60:(4,0)}, belly={0:(26,0),6:(50,0),20:(0,0),34:(24,0),60:(20,0)},
   dangle={0:1,14:0,60:0}, curl={0:0,12:.1,24:.45,33:.3,46:.85,60:.85}, wing={0:(1,14,20,0),20:(1,24,0,0),60:(1,30,-4,0)}, flap={0:44,4:20,8:40,14:26,20:10,26:0,36:0,40:8,44:0,60:0}),
}
# A dragonfly lies flat in the air, and grabs its prey with its legs.
DART = dict(HOVER, turn=(-4.0, 0, 0), head=(3.0, 0), belly=(4.0, 0), wing=(1.0, -2, 4, 0), flap=34.0)
ACTIONS['dragonfly'] = {
  'Hover': dict(still=DART, end=48, move={0:(0,0,FLY),9:(.03,0,above(.01)),22:(.03,.01,above(.03)),30:(-.03,0,above(.02)),42:(-.02,0,FLY),48:(0,0,FLY)}, turn={0:(-4,0,0),6:(-3,2,8),12:(-4,0,0),25:(-3,-2,-9),31:(-5,0,0),44:(-4,1,4),48:(-4,0,0)}, belly={0:(4,0),14:(7,4),34:(2,-4),48:(4,0)}),
  'Fly': dict(still=dict(DART, turn=(8.0, 0, 0), head=(-4.0, 0), belly=(-3.0, 0), flap=36.0), end=32, move={0:(0,0,FLY),8:(.01,0,above(.02)),16:(0,0,FLY),24:(-.01,0,above(.02)),32:(0,0,FLY)}, turn={0:(8,0,0),8:(9,1,5),16:(8,0,0),24:(9,-1,-5),32:(8,0,0)}),
  'TakeOff': dict(still=DART, end=28, move={0:(0,0,0),7:(0,.01,-.03),12:(0,0,.12),21:(0,0,above(.05)),28:(0,0,FLY)}, turn={0:(0,0,0),7:(3,0,0),12:(-14,0,0),21:(-8,0,0),28:(-4,0,0)}, head={0:(0,0),28:(3,0)}, belly={0:(0,0),12:(8,0),28:(4,0)},
   air={0:0,8:0,13:1,28:1}, dangle={0:0,11:0,20:1,28:1}, wing={0:(0,-2,4,0),6:(1,-2,4,0),28:(1,-2,4,0)}, flap={0:0,3:0,8:30,14:42,28:34}),
  'Land': dict(still=DART, end=32, move={0:(0,0,FLY),14:(0,0,.10),18:(0,0,-.02),24:(0,0,.01),32:(0,0,0)}, turn={0:(-4,0,0),12:(-12,0,0),18:(-1,0,0),24:(1,0,0),32:(0,0,0)}, head={0:(3,0),24:(0,0),32:(0,0)}, belly={0:(4,0),14:(10,0),20:(-4,0),32:(0,0)},
   air={0:1,12:1,17:0,32:0}, dangle={0:1,5:1,14:0,32:0}, wing={0:(1,-2,4,0),20:(1,-2,4,0),28:(0,-2,4,0),32:(0,-2,4,0)}, flap={0:34,14:40,18:26,22:0,32:0}),
  'Snatch': dict(still=DART, end=44, jaw={0:(0,0),10:(30,0),17:(34,0),20:(-6,0),44:(0,0)}, move={0:(0,0,FLY),10:(0,.12,above(.10)),16:(0,-.36,above(-.14)),21:(0,-.40,above(-.08)),30:(0,-.14,above(.10)),44:(0,0,FLY)}, turn={0:(-4,0,0),10:(-20,0,0),14:(16,0,0),17:(-32,0,0),22:(-24,0,0),30:(-10,0,0),44:(-4,0,0)},
   head={0:(3,0),10:(8,0),17:(18,0),24:(22,0),44:(3,0)}, belly={0:(4,0),10:(-6,0),17:(30,0),22:(24,0),44:(4,0)}, first={0:(0,0,0,0),10:(1,.02,-.10,.10),16:(1,.03,-.22,.20),20:(1,-.10,-.10,.12),28:(1,-.10,-.08,.10),44:(0,0,0,0)}, second={0:(0,0,0,0),10:(1,.0,-.10,.06),16:(1,.02,-.26,.14),20:(1,-.14,-.16,.08),28:(1,-.14,-.14,.08),44:(0,0,0,0)}),
  'Bite': dict(still=DART, end=30, jaw=ACTIONS['wasp']['Bite']['jaw'] | {30:(0,0)}, move={0:(0,0,FLY),8:(0,.10,above(.05)),13:(0,-.38,above(-.10)),18:(0,-.35,above(-.11)),30:(0,0,FLY)}, turn={0:(-4,0,0),8:(-16,0,0),13:(12,0,0),18:(8,0,0),30:(-4,0,0)}, head={0:(3,0),8:(-6,0),13:(10,0),16:(6,12),19:(6,-12),30:(3,0)}, belly={0:(4,0),8:(-8,0),14:(10,0),30:(4,0)}),
  'Hit': dict(still=DART, end=22, jaw=HIT['jaw'], move={0:(0,0,FLY),4:(.04,.14,above(-.07)),12:(.02,.06,above(-.03)),22:(0,0,FLY)}, turn={0:(-4,0,0),4:(-24,-16,28),12:(4,6,-8),22:(-4,0,0)}, head={0:(3,0),4:(-8,16),22:(3,0)}, belly={0:(4,0),4:(24,14),12:(-4,-6),22:(4,0)}, wing={0:(1,-2,4,0),4:(1,-14,16,0),12:(1,-2,4,0),22:(1,-2,4,0)}, flap={0:34,4:12,12:40,22:34}),
  'Threat': dict(ACTIONS['wasp']['Threat'], belly={0:(0,0),12:(-14,0),24:(-20,8),36:(-14,-8),48:(-18,0),60:(0,0)}, wing={0:(0,-2,4,0),10:(1,-2,14,0),48:(1,-2,14,0),60:(0,-2,4,0)}),
  'Death': dict(ACTIONS['wasp']['Death'], still=DART, turn={0:(-4,0,0), **{f: a for f, a in ACTIONS['wasp']['Death']['turn'].items() if f}}, head={0:(3,0),20:(-6,0),60:(4,0)}, belly={0:(4,0),6:(30,8),20:(-6,0),34:(10,4),60:(6,4)}, wing={0:(1,-2,4,0),20:(1,8,0,0),60:(1,6,-4,0)}, flap={0:34,4:14,8:34,14:24,20:10,26:0,36:0,40:8,44:0,60:0}),
}
# A moth hangs under its big wings.
FLUTTER = dict(HOVER, turn=(-14.0, 0, 0), head=(10.0, 0), belly=(16.0, 0), wing=(1.0, 0, 26, 0), flap=48.0)
OPEN = (0, 0, 26, 0)
ACTIONS['moth'] = {
  'Hover': dict(still=FLUTTER, end=48, move={0:(0,0,FLY),12:(.02,0,above(.03)),24:(0,.01,above(-.01)),36:(-.02,0,above(.03)),48:(0,0,FLY)}, turn={0:(-14,0,0),12:(-11,3,5),24:(-16,0,0),36:(-11,-3,-5),48:(-14,0,0)}, belly={0:(16,0),14:(21,3),38:(13,-3),48:(16,0)}),
  'Fly': dict(still=dict(FLUTTER, turn=(5.0, 0, 0), head=(-3.0, 0), belly=(3.0, 0), flap=50.0), end=48, move={0:(0,0,FLY),11:(.03,0,above(.04)),22:(-.01,0,above(-.02)),35:(-.03,0,above(.03)),48:(0,0,FLY)}, turn={0:(5,0,0),11:(1,2,8),22:(9,0,-2),35:(2,-2,-8),48:(5,0,0)}),
  'TakeOff': dict(still=FLUTTER, end=40, move={0:(0,0,0),9:(0,.01,-.03),16:(0,0,.10),30:(0,0,above(.04)),40:(0,0,FLY)}, turn={0:(0,0,0),9:(4,0,0),16:(-20,0,0),40:(-14,0,0)}, head={0:(0,0),40:(10,0)}, belly={0:(0,0),16:(8,0),40:(16,0)},
   air={0:0,11:0,17:1,40:1}, dangle={0:0,15:0,27:1,40:1}, wing={0:OPEN,8:(1,0,30,0),40:(1,0,26,0)}, flap={0:0,3:0,12:44,18:52,40:48}),
  'Land': dict(still=FLUTTER, end=40, move={0:(0,0,FLY),16:(0,0,.10),20:(0,0,-.02),27:(0,0,.01),40:(0,0,0)}, turn={0:(-14,0,0),14:(-18,0,0),20:(-1,0,0),27:(1,0,0),40:(0,0,0)}, head={0:(10,0),27:(0,0),40:(0,0)}, belly={0:(16,0),18:(5,0),40:(0,0)},
   air={0:1,14:1,19:0,40:0}, dangle={0:1,6:1,16:0,40:0}, wing={0:(1,0,26,0),22:(1,0,30,0),36:OPEN,40:OPEN}, flap={0:48,16:46,22:20,28:0,40:0}),
  'Ram': dict(still=FLUTTER, end=44, move={0:(0,0,FLY),12:(0,.16,above(.14)),19:(0,-.40,above(-.14)),23:(0,-.34,above(-.10)),44:(0,0,FLY)}, turn={0:(-14,0,0),12:(-30,0,0),18:(24,0,0),21:(-12,0,0),44:(-14,0,0)}, head={0:(10,0),12:(16,0),18:(-10,0),44:(10,0)}, belly={0:(16,0),12:(4,0),20:(34,0),44:(16,0)},
   wing={0:(1,0,26,0),11:(1,-6,40,0),16:(1,26,20,0),21:(1,0,34,0),44:(1,0,26,0)}, flap={0:48,11:40,16:8,21:40,28:52,44:48}, first={0:(0,0,0,0),12:(1,.02,-.06,.08),18:(1,-.02,-.20,.14),24:(1,-.02,-.12,.10),44:(0,0,0,0)}),
  # it shakes dust from its wings
  'Dust': dict(still=FLUTTER, end=56, move={0:(0,0,FLY),10:(0,.05,above(.10)),40:(0,.03,above(.08)),56:(0,0,FLY)}, turn={0:(-14,0,0),10:(-34,0,0),16:(-30,6,7),22:(-34,-6,-7),28:(-30,6,7),34:(-34,-6,-7),42:(-30,0,0),56:(-14,0,0)}, head={0:(10,0),10:(24,0),42:(22,0),56:(10,0)}, belly={0:(16,0),12:(36,0),42:(32,0),56:(16,0)},
   wing={0:(1,0,26,0),10:(1,-8,18,14),42:(1,-8,18,14),56:(1,0,26,0)}, flap={0:48,10:22,14:16,40:16,46:40,56:48}),
  'Hit': dict(ACTIONS['wasp']['Hit'], still=FLUTTER, turn={0:(-14,0,0),4:(-36,-16,24),12:(-6,6,-8),24:(-14,0,0)}, head={0:(10,0),4:(-6,16),24:(10,0)}, belly={0:(16,0),4:(40,8),12:(8,-4),24:(16,0)}, wing={0:(1,0,26,0),4:(1,-12,44,0),12:(1,0,26,0),24:(1,0,26,0)}, flap={0:48,4:14,12:52,24:48}),
  # it throws its wings open to show what is on them
  'Threat': dict({k: x for k, x in ACTIONS['wasp']['Threat'].items() if k != 'jaw'}, belly={0:(0,0),12:(-12,0),24:(-16,6),36:(-12,-6),48:(-14,0),60:(0,0)}, wing={0:OPEN,8:(1,4,66,0),13:(1,-10,16,0),26:(1,-10,20,0),31:(1,2,60,0),36:(1,-10,16,0),48:(1,-10,18,0),60:OPEN}),
  'Death': dict(ACTIONS['wasp']['Death'], still=FLUTTER, turn={0:(-14,0,0), **{f: a for f, a in ACTIONS['wasp']['Death']['turn'].items() if f}}, head={0:(10,0),20:(-6,0),60:(4,0)}, belly={0:(16,0),6:(36,0),20:(0,0),34:(14,0),60:(10,0)}, wing={0:(1,0,26,0),8:(1,6,50,0),20:(1,4,4,0),60:(1,4,0,0)}, flap={0:48,4:20,8:36,14:26,20:10,26:0,36:0,40:6,44:0,60:0}),
}
# Neighboring legs take turns, so a spider always stands on four legs and an insect on three. ripple: how much later each leg in front follows.
GAITS = {'Walk': dict(frames=24, reach=.16, duty=.62, lift=.07, ripple=.05), 'Run': dict(frames=11, reach=.2, duty=.5, lift=.075, ripple=.02)}
# A crab is fast to its sides. aside: 1 is to its left.
SCUTTLE = dict(frames=11, reach=.24, duty=.52, lift=.075, ripple=.04)
ASIDE = {'ScuttleLeft': dict(SCUTTLE, aside=1), 'ScuttleRight': dict(SCUTTLE, aside=-1)}

class Rig:

    def __init__(self, v, f, kind):
        self.f = f
        self.fangs = kind == 'spider'
        legs, body, front = self.stand(v, kind)
        y, wide, height = profile(body)
        hips = [legs[f'L{i}'][0][0][1] / 2 + legs[f'R{i}'][0][0][1] / 2 for i in (1, PAIRS[kind])]
        self.hind = hips[1]
        fattest = y[np.argmax(wide)]
        # the narrowest place between two others
        narrow = lambda a, b: (k := np.flatnonzero((y >= a) & (y <= max(b, a + 0.05))))[np.argmin(wide[k])]
        skull = y[np.argmax(np.where(y < hips[0] - 0.08, wide, 0))]
        # the waist is behind the wings
        roots = [joints[0][1] + 0.05 for name, (joints, *_) in front.items() if 'Wing' in name]
        at = {'Head': narrow(skull, hips[0]), 'Abdomen': np.argmax(y >= max(thin_from(y, wide, np.mean(hips)), *roots)) if kind == 'dragonfly' else
            narrow(max([min(hips[1], fattest - 0.1), *roots]), fattest)}
        for part, share in (('AbdomenMid', 0.4), ('AbdomenTip', 0.7)):
            at[part] = round(at['Abdomen'] + share * (len(y) - 1 - at['Abdomen']))
        self.names, self.par = (['Root', 'Body'], [-1, 0])
        middle = np.array([0, np.mean(hips), np.interp(np.mean(hips), y, height)])
        bind = [np.eye(4), np.eye(4)]
        bind[1][:3, 3] = middle
        self.cut = {}
        for part in PARTS[kind]:
            m = np.eye(4)
            # one slice alone can have a gap in its skin
            m[:3, 3] = (0, y[at[part]], np.median(height[max(at[part] - 2, 0):at[part] + 3]))
            if part == 'Head':
                m[:3, :3] = np.diag([-1.0, -1, 1])
            self.cut[part] = len(self.names)
            self.names.append(part)
            self.par.append(self.cut[part] - 1 if part in ('AbdomenMid', 'AbdomenTip') else 1)
            bind.append(m)
        self.legs, self.bones = ({}, {})
        self.front = {}
        for name, (joints, *_) in front.items():
            self.front[name] = joints
            self.bones[name] = len(self.names)
            chain = ([name[:-3] + part for part in ('Arm', 'Forearm', 'Claw')] if 'Arm' in name
                else [*(f'Tail{k + 1}' for k in range(TAIL - 1)), 'Stinger'] if name == 'Tail' else [name, name + 'Tip'])
            holder = self.names.index(name[:-6] + 'Claw') if 'Finger' in name else 1 if 'Wing' in name else self.cut.get('Head', 1)
            for k in range(len(joints) - 1):
                self.par.append(holder if k == 0 else len(self.names) - 1)
                self.names.append(chain[k])
                m = np.eye(4)
                way = unit(joints[k + 1] - joints[k])
                x = unit(np.cross(way, [0, 0, 1.0]))
                m[:3, :3] = np.stack([x, way, np.cross(x, way)], -1)
                m[:3, 3] = joints[k]
                bind.append(m)
        # how far the jaws close before their tips meet
        self.shut = min((np.degrees(np.arcsin(min(abs(j[1][0]) / np.linalg.norm(j[1] - j[0]), 1))) for name, j in self.front.items() if 'Jaw' in name), default=0)
        for name, (joints, *_) in legs.items():
            self.legs[name] = joints
            self.bones[name] = len(self.names)
            for k, part in enumerate(('Upper', 'Lower', 'Foot')):
                self.par.append(1 if k == 0 else len(self.names) - 1)
                self.names.append(f"{'Left' if name[0] == 'L' else 'Right'}{part}{name[1]}")
                m = np.eye(4)
                way = unit(joints[k + 1] - joints[k])
                x = unit(np.cross(way, [0, 0, 1.0]))
                m[:3, :3] = np.stack([x, way, np.cross(x, way)], -1)
                m[:3, 3] = joints[k]
                bind.append(m)
        self.bind = np.array(bind)
        w = np.zeros((len(self.v), len(self.names)))
        w[:, 1] = 1
        for part, i in self.cut.items():
            behind = -1 if part == 'Head' else 1
            # the abdomen curls over most of its length
            soft = 0.4 * (y[-1] - y[at['Abdomen']]) if part in ('AbdomenMid', 'AbdomenTip') else 0.07
            share = step(0.5 + behind * (self.v[:, 1] - self.bind[i, 1, 3]) / soft)
            w[:, i] = share * w[:, self.par[i]]
            w[:, self.par[i]] -= w[:, i]
        for name, (joints, thick, top, away) in {**legs, **front}.items():
            # the body stays stiff right up to the leg
            on = step((np.max(top) - away) / (2 * thick[0]) + 0.1)[:, None]
            b = self.bones[name]
            w *= 1 - on
            if name == 'Tail':
                # it curves too much for flat cuts, so each joint is as far from the tip as its ring of skin
                past = np.stack([np.ones(len(away)), *(step((top[k] - away) / (2 * thick[k]) + 0.5) for k in range(1, TAIL))], 1)
                shares = past - np.c_[past[:, 1:], 0 * away]
            else:
                shares = bone_shares(self.v, joints, thick, 0.8)
            w[:, b:b + len(joints) - 1] += on * shares
        np.put_along_axis(w, np.argsort(w, 1)[:, :-4], 0, 1)
        self.w = w / w.sum(1, keepdims=True)
        self.rest = REST
        self.wings = {name: np.flatnonzero(self.w[:, b:b + 2].sum(1) > 0.9) for name, b in self.bones.items() if 'Wing' in name}
        self.takes_turns = kind == 'dragonfly'
        self.broad = kind == 'moth'
        # one beat of the wings takes this many frames
        self.beat = 8 if self.broad else 4
        # the wings of a dragonfly and a moth always stay open
        self.folded = {name: (18 if 'Hind' in name else -2, 6, 0) if self.takes_turns else (6, 8, 0) if self.broad else self.fold(name) for name in self.wings}
        if 'Tail' in self.front:
            way = np.diff(self.front['Tail'], axis=0)
            self.rest = dict(REST, tail=tuple(np.degrees(np.unwrap(np.arctan2(way[:, 2], way[:, 1])))))
            tail = self.bones['Tail']
            # how far the skin of each piece of the tail is from its middle
            off = [np.linalg.norm(np.cross(self.v[self.w[:, tail + k] > 0.6] - self.front['Tail'][k], unit(way[k])), axis=1) for k in range(TAIL)]
            self.thick = np.array([np.percentile(x, 98) for x in off])
        self.reaching = {name: np.flatnonzero(self.w[:, [i for i, n in enumerate(self.names) if n[:len(name) - 3] == name[:-3] and n.endswith(('Arm', 'Forearm', 'Claw', 'Finger'))]].sum(1) > 0.9)[::3]
            for name in self.front if 'Arm' in name}
        # enough of the body's skin to tell where it is lowest
        self.trunk = np.flatnonzero(self.w[:, [1, *self.cut.values(), *(b for name, b in self.bones.items() if 'Jaw' in name)]].sum(1) > 0.9)[::2]
        # how high the end of each foot is above its sole
        self.feet = {name: np.flatnonzero(self.w[:, self.bones[name] + 2] > 0.5) for name in legs}
        self.sole = {name: self.legs[name][3][2] - self.v[ids, 2].min() for name, ids in self.feet.items()}

    def stand(self, v, kind):
        """Puts the mesh on its feet at its working size, facing -Y. Returns the legs, numbered from the front, the points of the body, and its jaws and feelers."""
        v = (v - (v.min(0) + v.max(0)) / 2) * SIZE / np.ptp(v, 0).max()
        p = bridged(surface_points(v, self.f, 60000))
        # broad wings differ too much from side to side
        a = facing(p[p[:, 2] < np.median(p[:, 2])] if kind == 'moth' else p)
        R = np.array([[np.cos(a), np.sin(a), 0], [-np.sin(a), np.cos(a), 0], [0, 0, 1]])
        v, p = (v @ R.T, p @ R.T)
        low, high = np.percentile(p[:, 2], [0.1, 99.9])
        pairs = PAIRS[kind]
        parts = branches(p)
        shift = np.array([p[:, 0].mean(), 0, 0])
        backwards = False
        if kind == 'scorpion':
            tip, away, _ = max(parts, key=lambda b: b[0][2])
            # its tail starts at the back, and its claws are far in front
            backwards = next(follow(p, tip, away))[0][1] < np.mean([b[0][1] for b in parts])
        elif kind == 'crab':
            backwards = np.mean([b[0][1] for b in claws(parts[:10])]) > np.mean([b[0][1] for b in parts[:10]])
        if backwards:
            around = np.array([-1, -1, 1])
            v, p, shift = (v * around, p * around, shift * around)
            parts = [(tip * around, away, long) for tip, away, long in parts]
        tail = max(parts, key=lambda b: b[0][2]) if kind == 'scorpion' else None
        if kind in CLAWED:
            legs, arms, fingers, left = sort_claws(parts, shift[0], tail)
            parts = legs + left
        elif spare := spare_legs(parts, low, high, shift[0], pairs):
            tree = tree_of(p)
            near = np.array([[i for _, i, _ in tree.find_n(x, 6)] for x in v])
            tops = [(list(follow(p, tip, away))[2][0], long) for tip, away, long in spare]
            # one with a frayed foot can't be followed
            raise ExtraLegs([away[near].mean(1) < (top if top > 0.2 else long) for (_, away, _), (top, long) in zip(spare, tops)])
        # raised wings make it much higher
        found = [i for i, b in enumerate(parts) if b[0][2] < low + (0.12 if kind in FLYING else 0.25) * (high - low)][:2 * pairs]
        others = [b for i, b in enumerate(parts) if i not in found]
        found = [parts[i] for i in found]
        if len(found) < 2 * pairs or sum(b[0][0] > shift[0] for b in found) != pairs:
            raise Reject(f"This mesh does not stand on {('six', 'eight')[pairs == 4]} separate legs")
        shift[2] = np.median([b[0][2] for b in found])
        v, p = (v - shift, p - shift)
        tree = tree_of(p)
        near = np.array([[i for _, i, _ in tree.find_n(x, 6)] for x in v])
        legs = []
        for tip, away, _ in found:
            # a claw or a tuft of hair beside the end of a foot is no part of the way to the body
            rest = np.all([np.full(len(p), True), *(fork > long for end, fork, long in others if long < 0.2 and np.linalg.norm(end - tip) < 0.2)], 0)
            legs.append((*find_leg(p[rest], tip - shift, away[rest]), away))
        grown = {}
        if kind in CLAWED:
            placed = lambda b: (b[0] - shift, *b[1:])
            grown = arms_and_tail(p, legs, {side: placed(b) for side, b in arms.items()}, {side: [placed(b) for b in x] for side, x in fingers.items()}, placed(tail) if tail else None)
        body = p[np.all([away > np.max(top) for _, _, top, away in (*legs, *grown.values())], 0)]
        y, wide, _ = profile(body)
        # The fattest part is the abdomen, but a dragonfly has a long thin one behind its legs, and the thorax of a moth is as fat. A scorpion already faces the right way.
        if kind in ('dragonfly', 'moth'):
            # without the wings, which reach forward
            ends = np.percentile(body[abs(body[:, 0]) < 0.04 * SIZE, 1], [1, 99]) if kind == 'moth' else y
            back = np.mean(ends) > np.mean([leg[0][0][1] for leg in legs])
        else:
            back = y[np.argmax(wide)] >= y.mean()
        flip = np.array([1, 1, 1] if grown or back else [-1, -1, 1])
        # The mesh model likes to hide a few more legs under the belly. Jaws are in front of the legs, and the end of the
        # abdomen is farthest back.
        self.extra = []
        hips = np.array([leg[0][0] for leg in legs]) * flip
        for tip, away, _ in others:
            line, _, at = follow(p, tip - shift, away)
            root, tip = (line[0] * flip, line[-1] * flip)
            if at[0] > 0.2 and root[2] - tip[2] > 0.06 and tip[2] < hips[:, 2].min() and hips[:, 1].min() < tip[1] < y[-1] - 0.1:
                self.extra.append(away[near].mean(1) < at[0])
        front = {name: (joints, thick, top, away[near].mean(1)) for name, (joints, thick, top, away) in ({} if kind == 'arachne' else pairs_in_front(p * flip, [((tip - shift) * flip, away, long) for tip, away, long in others], hips) if not grown else grown).items()}
        if kind in FLYING:
            placed = [((tip - shift) * flip, away, long) for tip, away, long in others]
            on_legs = np.any([away < np.max(top) for _, _, top, away in legs], 0)
            wings, waist = find_wings(p * flip, body * flip, on_legs, placed, hips, [leg[0][3] * flip for leg in legs], kind)
            front.update(along_skin(v * flip, self.f, {name: (joints, thick, top, far[near].mean(1)) for name, (joints, thick, top, far) in wings.items()}, waist))
            body = p[np.all([far > 0 for *_, far in wings.values()] + [away > np.max(top) for _, _, top, away in legs], 0)]
        self.v = v * flip
        legs = [(joints * flip, thick, top, away[near].mean(1)) for joints, thick, top, away in legs]
        named = {}
        for side, sign in (('L', 1), ('R', -1)):
            mine = sorted((leg for leg in legs if sign * leg[0][3][0] > 0), key=lambda leg: leg[0][3][1])
            named.update({f'{side}{i + 1}': leg for i, leg in enumerate(mine)})
        return named, body * flip, front

    def skin(self, A, ids=slice(None)):
        T = (self.w[ids] @ A[:, :3].reshape(len(A), 12)).reshape(-1, 3, 4)
        return np.einsum('vab,vb->va', T[..., :3], self.v[ids]) + T[..., 3]

    def spread(self, name, back, up, edge):
        """Turns a wing until it points that far back and up from straight out, with its front edge that far up."""
        joints, sign = (self.front[name], 1 if 'Left' in name else -1)
        rest = unit(joints[2] - joints[0])
        if self.broad:
            # both wings of a side overlap, so they turn as one, and back is from where they are
            ways = [unit(x[2] - x[0]) for other, x in self.front.items() if 'Wing' in other and other[0] == name[0]]
            risen = np.degrees(np.arcsin(np.mean(ways, 0)[2]))
            return turn_about([0, 1, 0], sign * (risen - up)) @ turn_about([0, 0, 1], sign * back) @ turn_about(rest, -sign * edge)
        flat = np.linalg.svd(self.v[self.wings[name][::2]] - self.v[self.wings[name][::2]].mean(0), full_matrices=False)[2][2]
        b, u = np.radians([back, up])
        way = np.array([sign * np.cos(u) * np.cos(b), np.cos(u) * np.sin(b), np.sin(u)])
        frame = lambda way, top: np.stack([way, x := unit(np.cross(top, way)), np.cross(way, x)], -1)
        level = frame(way, np.array([0, 0, 1.0]))
        return turn_about(way, -sign * edge) @ level @ frame(rest, flat * np.sign(flat[2])).T

    def fold(self, name):
        """The flattest way to lay a wing back over the body. It stays out of the body, and as far as it can on its own side."""
        sign, root = (1 if 'Left' in name else -1, self.front[name][0])
        far = lambda q: q[np.linalg.norm(q - root, axis=1) > 0.08 * SIZE]
        wing = far(self.v[self.wings[name]])[::8]
        body = far(self.v[self.w[:, [1, *self.cut.values()]].sum(1) > 0.5])
        # how high the body is around each place
        size = 0.02
        top = np.full((120, 120), -9.0)
        at = lambda q: tuple(np.clip((q[:, :2] / size + 60).astype(int), 1, 118).T)
        for dx, dy in np.ndindex(3, 3):
            i, j = at(body)
            np.maximum.at(top, (i + dx - 1, j + dy - 1), body[:, 2])

        def cost(way):
            q = (wing - root) @ self.spread(name, *way).T + root
            back, up, edge = way
            across = max(0.004 - (sign * q[:, 0]).min(), 0)
            inside = max((top[at(q)] + 0.01 - q[:, 2]).max(), 0)
            return -back + 1.5 * up - 0.6 * edge + 400 * across + 3000 * inside
        return min(((back, up, edge) for back in range(34, 78, 4) for up in range(6, 54, 4) for edge in (0, -20, -40, -60)), key=cost)

    def strike(self):
        """The lowest way to bring the sting over the head without touching the back."""
        joints = self.front['Tail']
        back = self.v[self.w[:, 1] > 0.9]
        back = back[abs(back[:, 0]) < 2 * self.thick[0]]
        long = np.linalg.norm(np.diff(joints, axis=0), axis=1)
        for k in np.linspace(0, 1, 11):
            a = np.radians((1 - k) * ARCS[0] + k * ARCS[1])
            line = np.r_[[joints[0, 1:]], joints[0, 1:] + np.cumsum(long[:, None] * np.stack([np.cos(a), np.sin(a)], 1), 0)]
            # points along it from the second piece to the sting
            at = np.linspace(1, TAIL - 1, 30)
            y, z, thick = (np.interp(at, range(TAIL + 1), x) for x in (*line.T, [*self.thick, self.thick[-1]]))
            top = np.array([back[abs(back[:, 1] - q) < 0.03, 2].max(initial=-1) for q in y])
            if (z - thick > top).all():
                break
        return tuple(np.degrees(a))

    def reach(self, A, c):
        """Moves its arms, claws and tail. They stay above the ground."""
        for name, ids in self.reaching.items():
            joints, sign, b = (self.front[name], 1 if 'Left' in name else -1, self.bones[name])
            up, out, stretch, more = c['arm']
            upper, fore = np.diff(joints, axis=0)[:2]
            bend = np.degrees(np.arccos(unit(upper) @ unit(fore)))
            axis = np.cross(fore, upper)
            f = name[:-3] + 'Finger'
            if f in self.front:
                root, tip = self.front[f]
                hinge = np.cross(joints[3] - root, tip - root)
                # it closes until it nearly touches the other finger
                gap = np.degrees(np.arccos(unit(joints[3] - root) @ unit(tip - root)))
                pinch = about(root, turn_about(hinge, max(c['claw'][0] + sign * c['claw'][1], -0.9 * gap)))
            lift = 0
            for _ in range(5):
                # the shoulder and the wrist make up for the elbow, so the claw keeps pointing the same way
                parent = A[1] @ about(joints[0], turn(-up - sign * more - lift, sign * out, 0))
                for k, share in enumerate((-0.5, 1, -0.5)):
                    parent = A[b + k] = parent @ about(joints[k], turn_about(axis, share * stretch * bend))
                if f in self.front:
                    A[self.bones[f]] = A[b + 2] @ pinch
                low = self.skin(A, ids)[:, 2].min()
                if low > 0:
                    break
                lift += np.degrees(np.arctan2(0.004 - low, np.linalg.norm(joints[3] - joints[0])))
        if 'Tail' not in self.front:
            return
        joints, b = (self.front['Tail'], self.bones['Tail'])
        end = A[1, :3, :3] @ joints[0] + A[1, :3, 3]
        for k, (steep, rest) in enumerate(zip(c['tail'], self.rest['tail'])):
            long = joints[k + 1] - joints[k]
            for _ in range(60):
                a = np.radians(steep)
                T = A[1, :3, :3] @ turn_about(np.array([0, -np.sin(a), np.cos(a)]), c['sway'][k]) @ turn(steep - rest, 0, 0)
                if (end + T @ long)[2] > self.thick[k:k + 2].max():
                    break
                steep += 3
            A[b + k, :3, :3] = T
            A[b + k, :3, 3] = end - T @ joints[k]
            end = end + T @ long

    def pose(self, c, steps=None):
        """steps: how far each foot is from its place, as (out, back, up). Returns the joints, the skin and how far a foot misses its place."""
        A = np.tile(np.eye(4), (len(self.names), 1, 1))
        # it rears up over its hind legs
        pitch, yaw, roll = c['turn']
        hind = np.array([0, self.hind, self.bind[1, 2, 3]])
        pivot = self.bind[1, :3, 3] + (pitch < 0) * (1 - c['dangle']) * (hind - self.bind[1, :3, 3])
        A[1] = about(self.bind[1, :3, 3], turn(0, yaw, roll)) @ about(pivot, turn(pitch, 0, 0))
        A[1, :3, 3] += np.array(c['move']) * SIZE
        if self.broad:
            # each beat throws it up
            A[1, 2, 3] += c['air'] * 0.0006 * c['flap'] * SIZE * np.sin(2 * np.pi * c['beat'] / self.beat - 0.6)
        for part, i in self.cut.items():
            hang, aside = c['belly']
            if 'AbdomenTip' in self.cut:
                hang *= 0.6 if part == 'Abdomen' else 0.3
                aside *= 0.6 if part == 'Abdomen' else 0.3
            pitch, yaw = c['head'] if part == 'Head' else (-hang, -aside)
            A[i] = A[self.par[i]] @ about(self.bind[i, :3, 3], turn(pitch, yaw, 0))
        for name, joints in self.front.items():
            b, sign = (self.bones[name], 1 if 'Left' in name else -1)
            if 'Jaw' in name:
                wide = max(c['jaw'][0] + sign * c['jaw'][1], -self.shut)
                # fangs swing forward, other jaws open sideways
                A[b] = A[self.par[b]] @ about(joints[0], turn(-wide, 0.3 * sign * wide, 0) if self.fangs and wide > 0 else turn(0, sign * wide, 0))
                continue
            if 'Wing' in name:
                open_, *goal = c['wing']
                goal[0] += 15 * ('Hind' in name and not self.broad)
                beat = 2 * np.pi * c['beat'] / self.beat + np.pi * (self.takes_turns and 'Hind' in name)
                goal[1] += c['flap'] * np.cos(beat)
                goal[2] -= 0.4 * c['flap'] * np.sin(beat)
                back, up, edge = open_ * np.array(goal) + (1 - open_) * np.array(self.folded[name])
                A[b] = A[1] @ about(joints[0], self.spread(name, back, up, edge))
                bend = unit(np.cross(joints[2] - joints[0], [0, 0, 1.0]))
                A[b + 1] = A[b] @ about(joints[1], turn_about(bend, 0.35 * c['flap'] * np.sin(beat)))
                continue
            for k, (up, out, more) in enumerate((c['feel'], c['trail'])):
                A[b + k] = A[self.par[b + k]] @ about(joints[k], turn(-up - sign * more, sign * out + more, 0))
        trunk = [1, *self.cut.values(), *(b + k for name, joints in self.front.items() for b in [self.bones[name]] for k in range(len(joints) - 1))]
        place = {}
        for name, rest in self.legs.items():
            out, back, up = steps[name] if steps else (0, 0, 0)
            place[name] = np.array([rest[3][0] + out * SIZE, rest[3][1] + back * SIZE, self.sole[name] + up * SIZE])
        # neither the belly nor a dead body's back sinks into the ground, and planted feet stay within reach
        for _ in range(12):
            A[trunk, 2, 3] += max(-self.skin(A, self.trunk)[:, 2].min(), 0)
            pull = np.zeros(3)
            for name, rest in self.legs.items():
                raised = c['air'] or c['first'][0] * (name[1] == '1') or c['second'][0] * (name[1] == '2')
                if not raised and not (steps and steps[name][2]):
                    r = place[name] - A[1, :3, :3] @ rest[0] - A[1, :3, 3]
                    full = np.linalg.norm(rest[1] - rest[0]) + np.linalg.norm(rest[3] - rest[1])
                    pull += 0.5 * unit(r) * max(np.linalg.norm(r) - 0.985 * full, 0)
            A[trunk, :3, 3] += pull
            if not pull.any():
                break
        if self.reaching:
            self.reach(A, c)
        for name, ids in self.wings.items():
            b, root = (self.bones[name], self.front[name][0])
            for _ in range(4):
                skin = self.skin(A, ids)
                low = skin[skin[:, 2].argmin()]
                if low[2] >= 0:
                    break
                # it lies on the ground
                hinge = A[b, :3, :3] @ root + A[b, :3, 3]
                way = low - hinge
                A[b:b + 2] = about(hinge, turn_about(np.cross(way, [0, 0, 1.0]), np.degrees(-low[2] / np.linalg.norm(way)))) @ A[b:b + 2]
        miss = 0
        for name, rest in self.legs.items():
            sign, row = (1 if name[0] == 'L' else -1, int(name[1]))
            up = steps[name][2] if steps else 0
            held = rest[3] + 0.0
            share = c['air']
            if row < 3 and (raised := c['first' if row == 1 else 'second'])[0]:
                held += np.array([sign * raised[1], raised[2], raised[3]]) * SIZE
                share = max(share, raised[0])
            if c['dangle']:
                long = np.linalg.norm(rest[1] - rest[0]) + np.linalg.norm(rest[3] - rest[1])
                held += c['dangle'] * (rest[0] + long * np.array([(sign * 0.32, -0.12, -0.5), (sign * 0.36, 0.22, -0.55), (sign * 0.24, 0.5, -0.5)][row - 1]) - held)
            folded = rest[0] + (rest[3] - rest[0]) * [0.3, 0.3, 0] - [0, 0, 0.55 * np.linalg.norm(rest[1] - rest[0])]
            held += c['curl'] * (folded - held)
            goal = (1 - share) * place[name] + share * (A[1, :3, :3] @ held + A[1, :3, 3])
            goal[2] = max(goal[2], self.sole[name])
            hip = A[1, :3, :3] @ rest[0] + A[1, :3, 3]
            # the foot folds in while it is in the air
            fold = turn_about(np.cross(rest[2] - rest[1], rest[3] - rest[2]), 28 * min(up / 0.07, 1) + 45 * c['curl'] * c['air'])
            tip = rest[2] + fold @ (rest[3] - rest[2])
            b = self.bones[name]
            for _ in range(3):
                (upper, lower), knee, _, off = bend_leg(np.array([rest[0], rest[1], tip]), hip, goal)
                ankle = knee + lower @ (rest[2] - rest[1])
                for k, (T, was, now) in enumerate(((upper, rest[0], hip), (lower, rest[1], knee), (lower @ fold, rest[2], ankle))):
                    A[b + k, :3, :3] = T
                    A[b + k, :3, 3] = now - T @ was
                # a leg folded close to the body stands on the side of its foot
                if not c['curl'] or c['air'] or (low := self.skin(A, self.feet[name])[:, 2].min()) > -0.002:
                    break
                goal[2] -= low
            if share == 0 and up == 0:
                miss = max(miss, off)
        P = self.skin(A)
        if c['air']:
            low = max(-P[:, 2].min(), 0)
            A[1:, 2, 3] += low
            P[:, 2] += low
        return A, P, miss

def turn_about(axis, degrees):
    x, y, z = unit(axis)
    K = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    a = np.radians(degrees)
    return np.eye(3) + np.sin(a) * K + (1 - np.cos(a)) * K @ K

def trailing(poses, loops=False):
    """Feelers bend back when the head moves, their tips a little later. A tail swings from its root to its tip."""
    pitch = np.array([p['turn'][0] + p['head'][0] for p in poses])
    yaw = np.array([p['turn'][1] + p['head'][1] for p in poses])
    feel = np.array([p['feel'] for p in poses])
    n = np.arange(len(poses))
    before = lambda x, k: x[(n - k) % len(n) if loops else np.maximum(n - k, 0)]
    drag = lambda k: np.clip(0.5 * np.stack([before(pitch, k) - before(pitch, k + 3), 0 * pitch, before(yaw, k + 3) - before(yaw, k)], 1), -22, 22)
    first, second = (feel + drag(0), 0.6 * before(feel, 3) + drag(2))
    # each joint of the tail follows the one before it
    swing = np.array([p['sway'] for p in poses])
    sway = np.cumsum([before(swing, 2 * k) / TAIL for k in range(TAIL)], 0).T
    return [dict(p, feel=a, trail=b, sway=s, beat=k) for k, (p, a, b, s) in enumerate(zip(poses, first, second, sway))]

def closer(rig, share, n):
    """Steps that bring all but the front feet nearer to the body in the first frames of a clip and back out in its last ones, half of the legs at a time."""
    frames = []
    for f in range(n):
        steps = {}
        for name, joints in rig.legs.items():
            late = 5 * ((int(name[1]) + (name[0] == 'R')) % 2)
            u = np.clip(min(f - late, n - 1 - f - late) / 6, 0, 1)
            # the front ones have to hold up its head
            u *= name[1] != '1'
            way = share * (joints[0] - joints[3])[:2] / SIZE * step(u)
            steps[name] = (*way, 0.05 * np.sin(np.pi * u) if 0 < u < 1 else 0)
        frames.append(steps)
    return frames

def gait(rig, G, reach):
    frames = []
    pairs = len(rig.legs) // 2
    for f in range(G['frames']):
        t = f / G['frames']
        steps = {}
        for name in rig.legs:
            row = int(name[1]) - 1
            phase = (t + 0.5 * ((row + (name[0] == 'R')) % 2) + G['ripple'] * (pairs - 1 - row)) % 1
            if phase < G['duty']:
                back, up = (reach * (phase / G['duty'] - 0.5), 0)
            else:
                u = (phase - G['duty']) / (1 - G['duty'])
                slow = reach / G['duty'] * (1 - G['duty'])
                back = reach * (0.5 - (3 * u * u - 2 * u ** 3)) + slow * (u * (1 - u) ** 2 + u * u * (u - 1))
                up = max(G['lift'] * np.sin(np.pi * u ** 0.85) ** 1.3, 1e-6)
            steps[name] = (-G['aside'] * back, 0, up) if G.get('aside') else (0, back, up)
        w = 2 * np.pi * t
        c = dict(rig.rest, move=(0.006 * np.sin(w), 0, 0.006 * np.cos(2 * w)), turn=(1.2 * np.sin(2 * w), 2.5 * np.sin(w), 1.5 * np.cos(w)),
            head=(1.5 * np.sin(2 * w + 1), -3 * np.sin(w)), belly=(2.5 * np.sin(2 * w - 1), 3.5 * np.sin(w - 1)))
        c['feel'] = (3 * np.sin(2 * w), 5 * np.sin(w + 0.7), 5 * np.cos(w))
        c['sway'] = 14 * np.sin(w)
        c['tail'] = tuple(a + 2.5 * np.sin(2 * w - 0.5 * k) for k, a in enumerate(rig.rest['tail']))
        c['arm'] = (4 + 2 * np.sin(2 * w), 2 * np.sin(w), -0.1, 2.5 * np.cos(w))
        frames.append((c, steps))
    A, P, miss = zip(*(rig.pose(*x) for x in zip(trailing([c for c, _ in frames], True), [x for _, x in frames])))
    return A, P, reach * SIZE / G['duty'] * FPS / G['frames'], max(miss)

def animate(rig, kind):
    still = lambda poses: (*(x := list(zip(*(rig.pose(c) for c in trailing(poses, True)))))[:2], 0, max(x[2]))
    n = 72
    b = 2 * np.pi * np.arange(n + 1) / n
    # it breathes and feels around
    clips = {'Idle': still([dict(rig.rest, move=(0, 0, 0.006 * np.sin(x)), turn=(1.2 * np.sin(x), 0, 0), head=(3 * np.sin(2 * x), 7 * np.sin(x)), belly=(3 * np.sin(x - 0.6), 0),
        jaw=(3 - 3 * np.cos(2 * x), 2 * np.sin(x)), feel=(7 * np.sin(2 * x), 6 * np.sin(x + 1), 9 * np.sin(3 * x)),
        arm=(2 + 2 * np.sin(x), 3 * np.sin(x + 1), 0.08 * np.sin(2 * x), 3 * np.sin(2 * x + 1)), claw=(6 - 6 * np.cos(2 * x), 6 * np.sin(x)), sway=9 * np.sin(x), wing=(0.5 - 0.5 * np.cos(2 * x), 0, 38, 0) if rig.broad else (0.12 * max(np.sin(3 * x), 0) ** 4, 14, 20, 0),
        tail=tuple(a + 3 * np.sin(x - 0.4 * k) for k, a in enumerate(rig.rest['tail']))) for x in b])}
    toes = {side: sorted(joints[3][1] for name, joints in rig.legs.items() if name[0] == side) for side in 'LR'}
    room = min(min(np.diff(y)) for y in toes.values()) / SIZE
    for name, G in (GAITS | ASIDE if kind == 'crab' else GAITS).items():
        if kind in FLYING and name == 'Run':
            continue
        # the longest step the legs can make without touching each other
        for k in (1, 0.88, 0.76, 0.64, 0.52, 0.4, 0.28):
            clips[name] = gait(rig, G, k * (G['reach'] if 'aside' in G else min(G['reach'], 0.85 * room)))
            if clips[name][3] < 0.0005:
                break
    for name, c in {'Hit': HIT, 'Death': DEATH, 'Eat': EAT, **ACTIONS[kind]}.items():
        if 'tail' in c:
            shapes = {None: rig.rest['tail'], STRIKE: rig.strike()}
            c = dict(c, tail={f: shapes.get(a, a) for f, a in c['tail'].items()})
        poses = keyed(c, {**rig.rest, **c.get('still', {})}, c['end'] + 1)
        # To tip far, a low body needs its feet nearer. When that isn't enough, it tips less.
        tries = [(1, 0), (1, 0.15), (1, 0.3), (1, 0.45), (0.85, 0.3), (0.7, 0.3), (0.55, 0.3), (0.4, 0.3), (0.25, 0)]
        for k, share in tries:
            done = []
            for p, steps in zip(trailing([dict(p, turn=(k * p['turn'][0], *p['turn'][1:]), belly=k * p['belly'], head=k * p['head']) for p in poses]), closer(rig, share, len(poses))):
                done.append(rig.pose(p, steps if share else None))
                if k > 0.25 and (done[-1][2] > 0.0005 or done[-1][1][:, 2].min() < -0.008):
                    break
            else:
                break
        A, P, miss = zip(*done)
        clips[name] = (A, P, 0, max(miss))
        print(name, 'tips', k, share)
    return clips

def cut_off(body, legs):
    """Takes legs off a mesh, each a mask of its vertices. Returns its new arrays."""
    print('cut off', len(legs), 'extra legs')
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.verts.ensure_lookup_table()
    rings = [[bm.verts[i] for i in np.flatnonzero(leg)] for leg in legs]
    for ring in rings:
        # two legs can share vertices, which went with the first
        ring = [x for x in ring if x.is_valid]
        # into the point where it grew out of the body
        edge = {w for x in ring for e in x.link_edges for w in e.verts} - set(ring)
        if not edge:
            # a piece of its own, or gone with the leg before
            bmesh.ops.delete(bm, geom=ring)
            continue
        middle = sum((x.co for x in edge), Vector()) / len(edge)
        bmesh.ops.pointmerge(bm, verts=ring, merge_co=middle)
    bm.to_mesh(body.data)
    bm.free()
    return arrays(body)

def main(src, folder, kind):
    body, v, f = load(src)
    if reason := torn(v, f):
        raise Reject(reason)
    try:
        rig = Rig(v, f, kind)
    except ExtraLegs as extra:
        v, f = cut_off(body, extra.legs)
        rig = Rig(v, f, kind)
    if rig.extra:
        v, f = cut_off(body, rig.extra)
        rig = Rig(v, f, kind)
    if rig.wings and not rig.broad:
        on = np.isin(np.arange(len(rig.v)), np.concatenate(list(rig.wings.values())))
        see_through(body, on[f].all(1))
    save(body, rig.v, folder / 'mouth.blend')
    d = dict(names=np.array(rig.names), parents=np.array(rig.par), bind=rig.bind, skin_v=rig.v, skin_f=f, skin_w=rig.w, fused=np.zeros((0, 3), int))
    np.savez(folder / 'rigged.npz', **d)
    report = {}
    for name, (A, P, speed, off) in animate(rig, kind).items():
        P = np.array(P)
        np.savez(folder / f'{name}.npz', M=np.array(A) @ rig.bind, P=P)
        report[name] = dict(frames=len(P), loops=name in ('Idle', 'Eat', 'Walk', 'Run', 'Hover', 'Fly', *ASIDE), metres_per_second=round(float(speed), 3),
            slip_mm=round(float(off) * 1000, 2), stretched=round(strain(d, P), 4), lowest_mm=round(float(P[..., 2].min()) * 1000, 1))
        print(name, report[name])
    (folder / 'clips.json').write_text(json.dumps(report))

if __name__ == '__main__':
    src, folder, kind = sys.argv[sys.argv.index('--') + 1:]
    try:
        main(src, Path(folder), kind)
    except Reject as reason:
        (Path(folder) / 'reject.txt').write_text(str(reason))
