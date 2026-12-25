"""Finds the fingers of a hand as one piece that bends at three joints. Generated hands often have fused, curled or too many
fingers, but all but the thumb still close together around a handle."""
import heapq
import numpy as np
from mathutils.kdtree import KDTree

# How far along the hand, from the wrist to the fingertips, the joints lie, and how wide the skin bends around them.
JOINTS = (.5, .72, .87)
BEND = .12
APART = .52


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


def mitten(points, triangles, wrist):
    """points, triangles: the hand alone, in meters at human size. Returns the three joints and the tip, and how much each
    point follows each of the three bones; None without fingers that can close together."""
    near = np.linalg.norm(points - wrist, axis=1)
    far, links = along_skin(points, triangles, np.flatnonzero(near < max(.03, np.quantile(near, .02))))
    # Inner layers of a generated mesh are only reached the long way round.
    far = np.minimum(far, 1.4 * near)
    long = np.quantile(far, .99)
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
        share = np.array([(share[i] + share[[j for j, _ in links[i]]].mean(0)) / 2 if links[i] else share[i] for i in range(len(points))])
    ring = lambda at: points[finger & (abs(far - at) < .04)].mean(0)
    return np.array([ring(at) for at in (*JOINTS, .97)]), share[:, 1:]
