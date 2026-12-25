"""Finds the fingers of a hand: each by itself when there are five, or four as in a cartoon, or else as one piece that bends at
three joints. Generated hands often have fused, curled or too many fingers, but all but the thumb still close together around a handle."""
import heapq
import itertools
import numpy as np
from mathutils.kdtree import KDTree

# How far along the hand, from the wrist to the fingertips, the joints lie, and how wide the skin bends around them.
JOINTS = (.5, .72, .87)
BEND = .12
APART = .52
FINGERS = ('thumb', 'index', 'middle', 'ring', 'pinky')
# How long the four fingers are next to each other, and how much of a finger from its knuckle hides in the palm. The thumb
# starts close to the wrist, and the flesh there goes with it.
LENGTHS = (.95, 1.05, 1, .78)
HIDDEN, HIDDEN_THUMB = .25, .5
HALF = .5
# Where along it the thumb and the others bend.
BENDS = (.4, .72), (.45, .75)


def along_skin(points, triangles, starts):
    """How far each point is from the starts over the skin. Shells closer than 3 mm count as joined."""
    tree = KDTree(len(points))
    for i, point in enumerate(points):
        tree.insert(point, i)
    tree.balance()
    links = [[(j, apart) for _, j, apart in tree.find_range(point, .003)] for point in points]
    for a, b in np.unique(np.sort(np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]]), 1), axis=0):
        apart = float(np.linalg.norm(points[a] - points[b]))
        links[a].append((b, apart))
        links[b].append((a, apart))
    far = np.full(len(points), np.inf)
    far[starts] = 0
    queue = [(0.0, int(i)) for i in starts]
    while queue:
        d, i = heapq.heappop(queue)
        if d > far[i]:
            continue
        for j, apart in links[i]:
            if d + apart < far[j]:
                far[j] = d + apart
                heapq.heappush(queue, (d + apart, j))
    return far, links


def from_wrist(points, triangles, wrist):
    """How far each point is from the wrist along the skin, its neighbours, and how long the hand is."""
    near = np.linalg.norm(points - wrist, axis=1)
    far, links = along_skin(points, triangles, np.flatnonzero(near < max(.03, np.quantile(near, .02))))
    # Inner layers of a generated mesh are only reached the long way round.
    far = np.minimum(far, 1.4 * near)
    return far, links, np.quantile(far, .99)


def tips(far, links, least):
    """The fingers as (where it parts from the next one, its points): going from the farthest skin back to the wrist, each
    starts at a tip and ends where it meets another. least: how long one has to be, to tell it from a bump.
    Scraps of skin inside the hand have an end too, but few points."""
    owner, parts, fingers = {}, {}, {}
    for i in np.argsort(-far):
        i = int(i)
        met = sorted({owner[j] for j, _ in links[i] if j in owner}, key=lambda tip: -far[tip]) or [i]
        parts.setdefault(met[0], []).append(i)
        owner[i] = met[0]
        for other in met[1:]:
            if far[other] - far[i] > least and len(parts[other]) > .03 * len(far):
                for tip in (met[0], other):
                    fingers.setdefault(tip, (far[i], np.array(parts[tip])))
            for j in parts[other]:
                owner[j] = met[0]
            parts[met[0]] += parts.pop(other)
    return list(fingers.values())


def digits(points, triangles, wrist, front):
    """The five fingers of an open hand, or four without a pinky, or None. points, triangles and what comes back are as for
    mitten, with three bones for each of FINGERS in turn. front: where the body faces."""
    far, links, long = from_wrist(points, triangles, wrist)
    found = tips(far, links, .08 * long)
    count = len(found)
    if count not in (4, 5):
        return None
    # They follow each other across the hand. On an arm that hangs or is held out to the side, the thumb is in front.
    centers = [points[ids].mean(0) for _, ids in found]
    order = min(itertools.permutations(range(count)), key=lambda order: sum(np.linalg.norm(centers[i] - centers[j]) for i, j in zip(order, order[1:])))
    found = [found[i] for i in (order[::-1] if (centers[order[-1]] - centers[order[0]]) @ front > 0 else order)]
    # Of four, the thumb may be the one that is missing.
    if count == 4 and found[0][0] > .8 * min(gap for gap, _ in found[1:]):
        return None
    # Two fingers can be joined further up than the others, so they agree on how long a hand's fingers are.
    seen = [far[ids].max() - gap for gap, ids in found]
    # Between webbed ones little of that shows, but from its knuckle a finger is about half as long as the hand.
    whole = max(np.linalg.norm(points[ids[far[ids].argmax()]] - wrist) for _, ids in found)
    size = max(np.median(np.divide(seen[1:], LENGTHS[:count - 1])), HALF * whole / max(LENGTHS) * (1 - HIDDEN))
    lengths = [seen[0] / (1 - HIDDEN_THUMB), *(size * x / (1 - HIDDEN) for x in LENGTHS[:count - 1])]
    joints, along, off, own = [], [], [], np.full(len(points), -1)
    for k, (gap, ids) in enumerate(found):
        tip, root = points[ids[far[ids].argmax()]], points[ids[far[ids] < gap + .06 * long]].mean(0)
        way = (tip - root) / np.linalg.norm(tip - root)
        # Fingers at rest curve, so inside the hand they go on halfway between where they came from and the wrist.
        inward = (wrist - root) / np.linalg.norm(wrist - root) - way
        knuckle = root + inward / np.linalg.norm(inward) * max(lengths[k] - np.linalg.norm(tip - root), 0)
        joints.append([knuckle, *(tip - way * lengths[k] * (1 - x) for x in BENDS[k > 0]), tip])
        # How far along the finger each point is, and how far from its middle for a finger this thick.
        along.append(1 + (points - tip) @ way / lengths[k])
        aside = np.linalg.norm(points - tip - np.outer((points - tip) @ way, way), axis=1)
        off.append(aside / np.quantile(aside[ids], .9))
        own[ids] = k
    # Further down than where it is joined to the next one, a finger has the skin around its middle.
    nearest = np.argmin(off, 0)
    own = np.where((own < 0) & (np.min(off, 0) < 1.2), nearest, own)
    share = np.zeros((len(points), 3 * count))
    for k in range(count):
        steps = [np.clip((along[k] - at) / .16 + .5, 0, 1) for at in (.7 * HIDDEN, *BENDS[k > 0])]
        steps = [np.where(own == k, x * x * (3 - 2 * x), 0) for x in steps]
        share[:, 3 * k:3 * k + 3] = np.stack([steps[0] - steps[1], steps[1] - steps[2], steps[2]], 1).clip(0)
    return np.array(joints), share


def blurred(share, links):
    return np.array([(share[i] + share[[j for j, _ in links[i]]].mean(0)) / 2 if links[i] else share[i] for i in range(len(share))])


def mitten(points, triangles, wrist):
    """points, triangles: the hand alone, in meters at human size. Returns the three joints and the tip, and how much each
    point follows each of the three bones; None without fingers that can close together."""
    far, links, long = from_wrist(points, triangles, wrist)
    if long < .08:
        return None
    # Past the knuckles the hand comes apart. Every finger bends along its own length.
    left, pieces = set(np.flatnonzero(far > APART * long).tolist()), []
    while left:
        piece = [left.pop()]
        for i in piece:
            near_by = {j for j, _ in links[i]} & left
            left -= near_by
            piece += near_by
        pieces.append(np.array(piece))
    pieces = [piece for piece in pieces if len(piece) > .01 * len(points)]
    thumb = min(pieces, key=lambda piece: far[piece].max())
    far, finger = far / long, np.ones(len(points), bool)
    if len(pieces) > 1 and far[thumb].max() < .88:
        finger[thumb] = False
    # Fingers that point every which way can't close as one.
    ways = [points[piece[far[piece].argmax()]] - points[piece[far[piece].argmin()]] for piece in pieces if finger[piece[0]]]
    ways = [way / np.linalg.norm(way) for way in ways]
    if min(a @ b for a in ways for b in ways) < .5:
        return None
    for piece in pieces:
        far[piece] = APART + (far[piece] - APART) * (1 - APART) / max(far[piece].max() - APART, .05)
    share = np.zeros((len(points), 4))
    steps = [np.clip((far - joint) / BEND + .5, 0, 1) for joint in JOINTS]
    steps = [np.where(finger, x * x * (3 - 2 * x), 0) for x in steps]
    share[:, 0] = 1 - steps[0]
    share[:, 1] = steps[0] - steps[1]
    share[:, 2] = steps[1] - steps[2]
    share[:, 3] = steps[2]
    # Between the thumb and the fingers the skin stretches instead of tearing.
    for _ in range(3):
        share = blurred(share, links)
    ring = lambda at: points[finger & (abs(far - at) < .04)].mean(0)
    return np.array([ring(at) for at in (*JOINTS, .97)]), share[:, 1:]
