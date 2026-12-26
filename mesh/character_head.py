"""Gives a character the head that was built from a close-up of its picture. Hair, hoods, helmets and collars cover most
necks, so no one height suits as the cut: the seam goes where the old and the new surface agree best. That can be under a
collar, or around a face whose hood stays. Under long loose hair only the face is new. mesh_trellis.py runs join() on the body and the head.

usage: python character_head.py closest <crop> <drawing>...    prints which drawing is most like the crop, from 0
       python character_head.py glow <crop> <drawing>    gives the drawing the glowing eyes of the crop
       python character_head.py tints <crop> <cutout> <out.png>    the cutout with the overall colors of the crop
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.optimize import least_squares
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import breadth_first_order, maximum_flow
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

import tones
from creature.portrait import pieces, tinted

# Where the head is in every picture, since all are drawn over the same pose: left, top and size as shares of its width.
CLOSE_UP = (.4, .015, .2)
# What a seam costs where it fits: up to 1.4 million on short hair, beards, a helmet and a hood. Through long loose
# hair, whose strands never match, it was 4, and 1.6 around the face alone.
MOST = 2_500_000


def closest(crop, drawings):
    """Another face, or a beard that wasn't there, is further off in light and tint than another drawing of the same one."""
    def middle(path):
        picture = np.asarray(Image.open(path).convert("RGB").resize((128, 128), Image.LANCZOS)) / 255
        return ndimage.gaussian_filter(tones.oklab(picture), (1.5, 1.5, 0))[38:108, 36:92].reshape(-1, 3)

    wanted = middle(crop)

    def off(path):
        drawn = middle(path)
        light = drawn[:, 0] - np.polyval(np.polyfit(wanted[:, 0], drawn[:, 0], 1), wanted[:, 0])
        tint = (drawn - wanted)[:, 1:]
        return np.quantile(abs(light), .98) + 3 * np.quantile(np.linalg.norm(tint - np.median(tint, 0), axis=1), .98)
    return int(np.argmin([off(path) for path in drawings]))


def keep_glow(crop, drawing):
    """Drawn anew, glowing eyes mostly become plain ones, whatever the prompt says. They stand out from what is around them
    in brightness and in color at once, unlike eyes, scars and trims."""
    original = np.asarray(Image.open(crop).convert("RGB")) / 255
    drawn = np.asarray(Image.open(drawing).convert("RGB")) / 255
    lab = tones.oklab(original)
    spot, around = (ndimage.gaussian_filter(lab, (blur, blur, 0)) for blur in (4, 25))
    chroma = lambda lab: np.linalg.norm(lab[:, :, 1:], axis=2)
    out = np.minimum((spot - around)[:, :, 0] / .12, (chroma(spot) - chroma(around)) / .04)
    face = np.zeros(out.shape, bool)
    face[200:640, 250:774] = True
    glowing = ndimage.binary_propagation(face & (out > .95), mask=face & (out > .35))
    share = ndimage.gaussian_filter(ndimage.binary_dilation(glowing, iterations=10) * 1., 5)[:, :, None] if glowing.any() else 0
    Image.fromarray(((drawn * (1 - share) + original * share) * 255).round().astype(np.uint8)).save(drawing)


def match_tints(crop, cutout, out):
    """A close-up comes out brighter than what it was drawn over, and the head would not match the body."""
    picture = np.asarray(Image.open(cutout).convert("RGBA")) / 255
    covered = picture[:, :, 3] > .8
    lab = tones.oklab(picture[:, :, :3])
    wanted = tones.oklab(np.asarray(Image.open(crop).convert("RGB").resize(covered.shape[::-1])) / 255)
    inner = ndimage.binary_erosion(covered, iterations=20)
    share = ndimage.gaussian_filter(covered * 1., 12) + 1e-6
    broad = lambda plane: (ndimage.gaussian_filter(plane * covered, 12) / share)[inner]
    for axis in range(3):
        ours, theirs = broad(lab[:, :, axis]), broad(wanted[:, :, axis])
        slope = np.clip(np.cov(ours, theirs)[0, 1] / ours.var(), .75, 1.3) if axis == 0 else 1
        lab[:, :, axis] = (lab[:, :, axis] - ours.mean()) * slope + theirs.mean()
    Image.fromarray((np.dstack([tones.from_oklab(lab), picture[:, :, 3]]).clip(0, 1) * 255).round().astype(np.uint8)).save(out)


class Frame:
    """Where the close-up is on the body, whose mesh is as high as what its cutout shows."""

    def __init__(self, points, cutout):
        rows, width = shown_rows(cutout)
        self.unit = np.ptp(points[:, 2]) / np.ptp(rows) * width
        self.top = points[:, 2].max() + rows[0] / width * self.unit
        self.size = CLOSE_UP[2] * self.unit
        self.middle = np.median(points[points[:, 2] > self.at(.525)], 0)

    def at(self, share):
        """The height of a row of the close-up, from 0 at its top to 1."""
        return self.top - (CLOSE_UP[1] + share * CLOSE_UP[2]) * self.unit


def shown_rows(cutout):
    alpha = np.asarray(Image.open(cutout).convert("RGBA"))[:, :, 3]
    return np.flatnonzero((alpha > 204).any(1))[[0, -1]], alpha.shape[1]


def fit(head, body, frame, head_cutout):
    """The function that lays the head over the body's own. The close-up says how large it is, and about where."""
    rows, width = shown_rows(head_cutout)
    scale = np.ptp(rows) / width * frame.size / np.ptp(head[:, 2])
    rng = np.random.default_rng(0)
    some = lambda points, count: points[rng.permutation(len(points))[:count]]
    low = frame.at(.925)
    own = some(body[(body[:, 2] > low) & (np.linalg.norm(body[:, :2] - frame.middle[:2], axis=1) < .45 * frame.size)], 60_000)
    tree, head = cKDTree(own), some(head, 60_000)
    center = np.median(head[head[:, 2] > head[:, 2].max() - .55 * np.ptp(head[:, 2])], 0)

    def place(at, points):
        return Rotation.from_rotvec(at[1:4]).apply(points - center) * np.exp(at[0]) * scale + at[4:]

    def attempt(start, count, rounds):
        def off(at):
            placed = place(at, head[:count])
            counts = np.clip((placed[:, 2] - low) / (.05 * frame.size), 0, 1)
            return np.r_[tree.query(placed)[0] * counts, cKDTree(placed).query(own[:count])[0]] / np.sqrt(count) / frame.size * 100
        return least_squares(off, start, loss="soft_l1", f_scale=.02, diff_step=1e-3, max_nfev=rounds)

    best = min((attempt(np.r_[0, 0, 0, yaw, frame.middle], 2500, 14) for yaw in (-.4, 0, .4)), key=lambda found: found.cost)
    found = attempt(best.x, 15_000, 12).x
    return lambda points: place(found, points)


def scattered(points, faces, lab, cell):
    """Points all over a surface, about 12 in every cell of it, and their colors."""
    rng = np.random.default_rng(0)
    corners = points[faces]
    area = np.linalg.norm(np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), axis=1) / 2
    face = np.repeat(np.arange(len(faces)), rng.poisson(area * 12 / cell ** 2))
    spots = rng.random((len(face), 2))
    spots = np.where(spots.sum(1, keepdims=True) > 1, 1 - spots, spots)
    weights = np.c_[1 - spots.sum(1), spots]
    return tuple(np.einsum("nj,njd->nd", weights, values[face]) for values in (corners, lab[faces]))


class Seam:
    """The cheapest cut through the space around the head: free where neither surface is, dearer the further apart the two
    are in place and color. How far a point is on the head's side of it, below 0 on the body's."""

    def __init__(self, surfaces, frame, only_face=False):
        """surfaces: points, faces and OKLab colors of the body and of the placed head."""
        self.only_face = only_face
        size, cells = frame.size, 64
        self.cell = 1.3 * size / cells
        self.low = np.r_[frame.middle[:2] - .65 * size, frame.at(1.05)]
        top = max(points[:, 2].max() for points, *_ in surfaces) + 2 * self.cell
        shape = np.array([cells, cells, int(np.ceil((top - self.low[2]) / self.cell))])

        near = []
        for points, faces, lab in surfaces:
            centers = (points[faces].mean(1) - self.low) / self.cell
            near.append(scattered(points, faces[((centers > -2) & (centers < shape + 2)).all(1)], lab, self.cell))
        cost = np.zeros(shape)
        for (points, lab), (others, other_lab) in (near, near[::-1]):
            away, nearest = cKDTree(others).query(points, workers=4)
            differ = np.linalg.norm(lab - other_lab[nearest], axis=1)
            bad = np.minimum(away / (.01 * size), 8) + np.minimum(differ / .06, 4)
            where = np.floor((points - self.low) / self.cell).astype(int)
            inside = ((where >= 0) & (where < shape)).all(1)
            np.add.at(cost, tuple(where[inside].T), (.35 + bad[inside] ** 1.5) / 12)
        cost = ndimage.gaussian_filter(cost, .7)

        x, y, z = (np.indices(shape) + .5) * self.cell + self.low[:, None, None, None] - np.r_[frame.middle[:2], 0][:, None, None, None]
        around = np.hypot(x, y)
        if only_face:  # from the hairline to the chin
            face = (np.hypot(x / (.13 * size), (z - frame.at(.43)) / (.23 * size)) < 1) & (y < -.08 * size)
        else:
            face = (z > frame.at(.6)) & (around < .3 * size) & (y < -.02 * size)
        body = ((z < frame.at(.95)) | (around > .55 * size) & (z < frame.at(.425)) | (y > .6 * size)) & ~face
        number = np.arange(cost.size).reshape(shape)
        source, sink, most = cost.size, cost.size + 1, 10 ** 7
        links = [(np.full(face.sum(), source), number[face], np.full(face.sum(), most)),
                 (number[body], np.full(body.sum(), sink), np.full(body.sum(), most))]
        for axis in range(3):
            ahead, behind = (np.take(number, range(*span), axis).ravel() for span in ((1, shape[axis]), (0, shape[axis] - 1)))
            between = 2 + 100 * (cost.ravel()[ahead] + cost.ravel()[behind])
            links += [(ahead, behind, between), (behind, ahead, between)]
        starts, ends, room = (np.concatenate(part) for part in zip(*links))
        graph = csr_matrix((room.clip(1, most).astype(np.int32), (starts, ends)), shape=(sink + 1, sink + 1))
        found = maximum_flow(graph, source, sink)
        self.cost = found.flow_value
        left = graph - found.flow
        left.data[left.data < 0] = 0
        left.eliminate_zeros()
        ours = np.zeros(sink + 1, bool)
        ours[breadth_first_order(left, source, return_predecessors=False)] = True
        ours = ours[:cost.size].reshape(shape)
        inside, outside = ndimage.distance_transform_edt(ours), ndimage.distance_transform_edt(~ours)
        self.depth = ndimage.gaussian_filter(np.where(ours, inside - .5, .5 - outside), 1.2).astype(np.float32)

    def __call__(self, points):
        return depth_at(points, self.depth, self.low, self.cell)

    def saved(self):
        return {"seam_depth": self.depth, "seam_low": self.low, "seam_cell": self.cell}


def depth_at(points, depth, low, cell):
    found = ndimage.map_coordinates(depth, ((points - low) / cell - .5).T, order=1, mode="nearest") * cell
    return np.where(points[:, 2] < low[2], -len(depth) * cell, found)


def normals(points, faces):
    across = np.cross(points[faces[:, 1]] - points[faces[:, 0]], points[faces[:, 2]] - points[faces[:, 0]])
    sums = np.stack([np.bincount(faces.ravel(), np.repeat(axis, 3), len(points)) for axis in across.T], 1)
    return sums / (np.linalg.norm(sums, axis=1, keepdims=True) + 1e-12)


def eased(points, facing, depth, body, body_facing, body_depth, size):
    """The head's points, moved onto the body toward the seam."""
    reach = .09 * size
    low, close = np.flatnonzero(abs(depth) < reach), np.flatnonzero(abs(body_depth) < 1.5 * reach)
    away, near = cKDTree(body[close]).query(points[low], k=8, workers=4)
    # Not onto the inside of a collar or a hood.
    alike = np.einsum("nkd,nd->nk", body_facing[close][near], facing[low]) > .3
    weights = alike + 1e-6
    step = (body[close][near] * weights[..., None]).sum(1) / weights.sum(1)[:, None] - points[low]
    known = alike.any(1) * np.clip(2 - away[:, 0] / (.04 * size), 0, 1)
    around = cKDTree(points[low]).query(points[low], k=60, workers=4)[1]  # keeps folds and strands as they are
    weights = known[around] + 1e-6
    step = (step[around] * weights[..., None]).sum(1) / weights.sum(1)[:, None]
    ease = np.clip(1 - np.maximum(depth[low], 0) / reach, 0, 1)
    moved = points.copy()
    moved[low] += step * (ease * ease * (3 - 2 * ease) * known[around].mean(1))[:, None]
    return moved


def adrift(kept, faces, points, head, size):
    """Which faces belong to a part of the old head that the cut left in the air, like the tip of a beak where the new beak
    is shorter: nothing of the new head is where it was cut off."""
    piece = pieces(kept, len(points))
    used = np.zeros(len(points), bool)
    used[kept] = True
    gone = np.bincount(faces.ravel(), minlength=len(points)) > np.bincount(kept.ravel(), minlength=len(points))
    cut = np.flatnonzero(used & gone)
    away = ndimage.median(cKDTree(head).query(points[cut], workers=4)[0], piece[cut], np.arange(piece.max() + 1))
    away[np.bincount(piece[kept[:, 0]]).argmax()] = 0  # the body
    return away[piece[kept[:, 0]]] > .03 * size


def fading(points, lab, depth, head, head_lab, head_depth, seam, frame):
    """A function that gives colors of the body the tints of the head toward the seam, where they show the same thing."""
    size = frame.size
    rim, edge = np.flatnonzero(abs(head_depth) < .03 * size), np.flatnonzero(abs(depth) < .03 * size)
    away, near = cKDTree(head[rim]).query(points[edge], workers=4)
    edge, near = edge[away < .03 * size], near[away < .03 * size]
    steps = head_lab[rim[near]] - lab[edge]
    # Not a collar beside skin. Around a face it is skin on both sides, however far apart their tints are.
    same = (abs(steps[:, 0]) < .3) & (np.hypot(steps[:, 1], steps[:, 2]) < (.08 if seam.only_face else .028))
    edge, steps = edge[same], steps[same]
    if len(edge) < 60:
        return lambda points, colors: colors
    alike = lambda points, lab: np.c_[points / (.3 * size), lab / .04]
    known = cKDTree(alike(points[edge], lab[edge]))

    def fade(points, colors):
        depth = seam(points)
        close = np.flatnonzero((depth > -.4 * size) & (depth < .06 * size) & (points[:, 2] > frame.at(1.4)))
        lab = tones.oklab(colors[close])
        away, near = known.query(alike(points[close], lab), k=60, workers=4)
        weight = np.clip(1.5 - away[:, 0], 0, 1) * np.clip(1 + depth[close] / (.4 * size), 0, 1)
        colors = colors.copy()
        colors[close] = tones.from_oklab(lab + steps[near].mean(1) * weight[:, None])
        return colors
    return fade


def join(body, head, body_cutout, head_cutout, whatever_it_costs=False):
    """body and head: (points, faces, colors 0 to 1, materials). Returns the same for the character with its new head, and
    what full_color.py needs to read the colors of both. None if no seam hides."""
    (points, faces, colors, materials), (_, head_faces, _, head_materials) = body, head
    frame = Frame(points, body_cutout)
    size = frame.size
    place = fit(head[0], points, frame, head_cutout)
    placed = place(head[0])
    # The body keeps its colors: the head's say more about the picture than a whole armor's average.
    head_colors, match_head = tinted(head[0], head[2], head_cutout)
    lab, head_lab = tones.oklab(colors), tones.oklab(head_colors)
    surfaces = [(points, faces, lab), (placed, head_faces, head_lab)]
    seam = Seam(surfaces, frame)
    if seam.cost > MOST:
        print(f"head: a seam for all of it costs {seam.cost}", file=sys.stderr)
        seam = Seam(surfaces, frame, only_face=True)
    print(f"head: the seam costs {seam.cost}", file=sys.stderr)
    if seam.cost > MOST and not whatever_it_costs:
        return None

    depth, head_depth = seam(points), seam(placed)
    facing, head_facing = normals(points, faces), normals(placed, head_faces)
    moved = eased(placed, head_facing, head_depth, points, facing, depth, size)
    # Past the seam, each of the two goes on inside the other: edge to edge they would leave a line of gaps.
    past = .02 * size
    inside = lambda facing, past_it: facing * np.clip(past_it / past, 0, 1)[:, None] * .006 * size
    moved -= inside(head_facing, -head_depth)
    sunk = points - inside(facing, depth)
    kept = faces[(depth[faces] < past).all(1)]
    ours = head_faces[(head_depth[head_faces] > -past).all(1)]
    kept = kept[~adrift(kept, faces, points, moved[np.unique(ours)], size)]
    # Scraps that the cut leaves. Strands of hair are as small, but whole.
    piece = pieces(ours, len(placed))[ours[:, 0]]
    count = np.bincount(piece)
    lowest = np.full(len(count), np.inf)
    np.minimum.at(lowest, piece, head_depth[ours].min(1))
    ours = ours[(count[piece] > .004 * count.max()) | (lowest[piece] > 0)]

    fade = fading(points, lab, depth, moved, head_lab, head_depth, seam, frame)
    colors = fade(points, colors)
    used, head_used = np.unique(kept), np.unique(ours)
    number, head_number = np.zeros(len(points), int), np.zeros(len(placed), int)
    number[used], head_number[head_used] = np.arange(len(used)), np.arange(len(head_used)) + len(used)
    whole = (np.concatenate([sunk[used], moved[head_used]]), np.concatenate([number[kept], head_number[ours]]),
             np.concatenate([colors[used], head_colors[head_used]]), np.concatenate([materials[used], head_materials[head_used]]))
    return whole, fade, match_head, place, seam.saved()


if __name__ == "__main__":
    if sys.argv[1] == "closest":
        print(closest(sys.argv[2], sys.argv[3:]))
    elif sys.argv[1] == "glow":
        keep_glow(*sys.argv[2:])
    else:
        match_tints(*sys.argv[2:])
