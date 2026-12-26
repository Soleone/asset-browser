"""Gives a half-human the head that was built from a close-up of its picture. On a whole creature the head is a few
percent of the mesh: too little for a mouth and eyelids of its own. mesh_trellis.py runs join() on the body and the head.

usage: python portrait.py <cutout> <out.png> <left> <top> <size>    crops the close-up, in shares of the picture's width
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.optimize import least_squares
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

sys.path.insert(0, str(Path(__file__).parent.parent))
import tones


def crop(cutout, out, left, top, size):
    picture = Image.open(cutout).convert("RGBA")
    plain = Image.new("RGBA", picture.size, (200, 200, 200, 255))
    plain.alpha_composite(picture)
    x, y, side = (round(share * picture.width) for share in (left, top, size))
    plain.crop((x, y, x + side, y + side)).convert("RGB").resize((1024, 1024), Image.LANCZOS).save(out)


def pieces(faces, count):
    """Which of the connected pieces each vertex is in."""
    links = faces[:, [0, 1, 1, 2]].reshape(-1, 2)
    return connected_components(coo_matrix((np.ones(len(links)), links.T), (count, count)), False)[1]


def find_neck(points):
    """The height of the bottom of the neck: below the first clear constriction from the top. A knot of hair makes a
    faint one above it, and the waist can make a deeper one below."""
    top, height = points[:, 2].max(), np.ptp(points[:, 2])
    cell = .008 * np.ptp(points, 0).max()
    levels = np.arange(top - .004 * height, top - .45 * height, -.004 * height)
    middle = np.median(points[points[:, 2] > top - .01 * height, :2], 0)
    widths = np.zeros(len(levels))
    for i, level in enumerate(levels):
        cells = np.unique(np.floor(points[abs(points[:, 2] - level) < .002 * height, :2] / cell), axis=0)
        if not len(cells):
            continue
        pairs = cKDTree(cells).query_pairs(1.5, output_type="ndarray")
        piece = connected_components(coo_matrix((np.ones(len(pairs)), pairs.T), (len(cells),) * 2), False)[1]
        rings = [cells[piece == k] * cell for k in range(piece.max() + 1)]
        # The one around the last middle, or the nearest: straps and spikes stand beside it.
        ring = max(rings, key=lambda ring: (min((middle - ring.min(0)).min(), (ring.max(0) - middle).min(), 0), len(ring)))
        middle = (ring.min(0) + ring.max(0)) / 2
        widths[i] = np.sqrt(np.prod(np.ptp(ring, 0) + cell))
    above, below = np.maximum.accumulate(widths), np.maximum.accumulate(widths[::-1])[::-1]
    depth = np.minimum(above, below) - widths
    start = (depth > .4 * depth.max()).argmax()
    end = start + (depth[start:] <= 0).argmax()
    neck = start + depth[start:end].argmax()
    wider = np.flatnonzero(widths[neck:] > 1.04 * widths[neck])
    return levels[neck + wider[0] - 1]


def fit(head, body, neck):
    """Size, turn and place that lay the head over the body's own, as a function, and how far off nine tenths of it
    are at most, as a share of the head's height."""
    rng = np.random.default_rng(0)
    some = lambda points, count: points[rng.permutation(len(points))[:count]]
    own = some(body[body[:, 2] > neck], 40_000)
    size, middle, tree = body[:, 2].max() - neck, np.median(own, 0), cKDTree(own)
    head = some(head, 40_000)

    def attempt(share, yaw, count, rounds, start=None):
        part = head[head[:, 2] > head[:, 2].max() - share * np.ptp(head[:, 2])]
        center = np.median(part, 0)
        part, target = part[:count], own[:count // 8]
        if start is None:
            start = np.r_[np.log(size / (share * np.ptp(head[:, 2]))), 0, 0, yaw, middle]

        def place(at, points):
            return Rotation.from_rotvec(at[1:4]).apply(points - center) * np.exp(at[0]) + at[4:]

        def off(at):
            placed = place(at, part)
            return np.r_[tree.query(placed)[0] / np.sqrt(len(placed)),
                         cKDTree(placed).query(target)[0] / np.sqrt(len(target))] / size * 300
        found = least_squares(off, start, loss="soft_l1", f_scale=.3, diff_step=1e-3, max_nfev=rounds)
        return found.cost, share, yaw, found.x, lambda points: place(found.x, points)

    best = min((attempt(share, yaw, 2000, 14) for share in (.5, .6, .7, .8) for yaw in (-.4, 0, .4)), key=lambda one: one[0])
    place = attempt(best[1], best[2], 20_000, 15, best[3])[4]
    placed = place(head)
    return place, np.quantile(tree.query(placed[placed[:, 2] > neck])[0], .9) / size


def above_neck(points, faces, neck):
    """The faces of the head: what hangs together with its top once it is cut at the neck, and what lies within, like eyes."""
    over = points[faces].mean(1)[:, 2] > neck
    piece = pieces(faces[over], len(points))
    used = np.unique(faces[over])
    main = np.bincount(piece[used]).argmax()
    low, high = points[used[piece[used] == main]].min(0), points[used[piece[used] == main]].max(0)
    count = np.bincount(piece[used])
    centers = np.stack([np.bincount(piece[used], axis) for axis in points[used].T], 1) / np.maximum(count, 1)[:, None]
    ours = ((centers > low) & (centers < high)).all(1)
    ours[main] = True
    over[over] = ours[piece[faces[over][:, 0]]]
    return over


def tinted(points, colors, cutout):
    """The colors of a mesh with the tints of its picture, and the function that gives them."""
    match = tones.tinting(points, colors, np.asarray(Image.open(cutout).convert("RGBA")) / 255)
    return match(colors), match


def join(body, head, body_cutout, head_cutout):
    """body and head: (points, faces, colors 0 to 1, materials). Returns the same for the creature with its new head, and
    what full_color.py needs to read the colors of both: how to recolor the body's cells, how to recolor the head's,
    where a point of the new head was before, and the height of the neck. None if the head doesn't fit."""
    points, faces, colors, materials = body
    neck = find_neck(points)
    size = points[:, 2].max() - neck
    place, off = fit(head[0], points, neck)
    print(f"head: neck {size / np.ptp(points[:, 2]):.3f} below the top, off by {off:.3f} of the head", file=sys.stderr)
    if off > .06:
        return None
    placed = place(head[0])
    colors, match_body = tinted(points, colors, body_cutout)
    head_colors, match_head = tinted(head[0], head[2], head_cutout)

    old = np.zeros(len(points), bool)
    old[faces[above_neck(points, faces, neck)]] = True
    ring = points[(abs(points[:, 2] - neck) < .02 * size) & old]
    middle = (ring[:, :2].min(0) + ring[:, :2].max(0)) / 2
    ours = head[1][above_neck(placed, head[1], neck - .12 * size)]
    reach = 1.3 * np.median(np.linalg.norm(ring[:, :2] - middle, axis=1))
    beside = lambda spots: np.linalg.norm(spots[:, :2] - middle, axis=1) > reach
    # The new neck can be wider than the old one, or lean to a side. What lies under its upper part is still neck.
    upper = placed[np.unique(ours)] - [*middle, neck]
    upper = upper[(upper[:, 2] > .1 * size) & (upper[:, 2] < .15 * size)]
    side = lambda spots: ((np.arctan2(spots[:, 1], spots[:, 0]) / np.pi + 1) * 12).astype(int) % 24
    wide = np.full(24, reach)
    np.maximum.at(wide, side(upper), 1.1 * np.linalg.norm(upper[:, :2], axis=1))
    wide = np.minimum(wide, 1.5 * reach)
    # The new neck eases onto the old one toward the cut, not onto a chin that hung lower. Past the cut, each of the two
    # goes on inside the other: edge to edge they would leave a line of gaps.
    low = np.unique(ours)
    low = low[placed[low, 2] < neck + .23 * size]
    trunk = points[(points[:, 2] < neck) | ~beside(points)]
    away, near = cKDTree(trunk).query(placed[low], k=12, workers=4)
    step = trunk[near].mean(1) - placed[low]
    step = step[cKDTree(placed[low]).query(placed[low], k=150, workers=4)[1]].mean(1)  # keeps scales and folds as they are
    down = np.clip((neck + .23 * size - placed[low, 2]) / (.15 * size), 0, 1)
    # It reaches further at the cut, where there is no chin to pull down.
    far = .08 + .1 * np.clip((neck + .12 * size - placed[low, 2]) / (.1 * size), 0, 1)
    weight = down * down * (3 - 2 * down) * np.clip(2 - away[:, 0] / (far * size), 0, 1)
    inward = lambda spots, past: (np.r_[middle, 0] - spots) * [1, 1, 0] * np.clip(past / (.06 * size), 0, 1)[:, None] * .25
    moved = placed.copy()
    moved[low] += (step + inward(placed[low] + step, neck - placed[low, 2])) * weight[:, None]
    # Its shoulders come along where they are that high. Beside the neck only what lies on the old head stays, like hair,
    # and nothing that this cuts loose.
    spots = placed[ours].mean(1)
    away, near = cKDTree(points).query(spots, workers=4)
    around = spots[:, :2] - middle
    within = np.linalg.norm(around, axis=1) < wide[side(around)]
    ours = ours[within | (spots[:, 2] > neck + .03 * size) & old[near] &
                (away < .03 * size + .35 * (spots[:, 2] - neck))]
    piece = pieces(ours, len(placed))[ours[:, 0]]
    ours = ours[(np.bincount(piece)[piece] > .02 * len(ours)) | (placed[ours].mean(1)[:, 2] > neck + .3 * size)]
    low = np.intersect1d(low, ours)
    kept = ~old[faces].all(1) | ((points[:, 2] < neck + .06 * size) & ~beside(points))[faces].all(1)
    sunk = points.copy()
    sunk[old] += inward(points[old], points[old, 2] - neck)

    # What is left between the two necks in color fades out over the body's.
    rim = low[abs(placed[low, 2] - neck) < .08 * size]
    lab = tones.oklab(colors)
    edge = np.flatnonzero(abs(points[:, 2] - neck) < .08 * size)
    away, near = cKDTree(moved[rim]).query(points[edge])
    edge, near = edge[away < .08 * size], near[away < .08 * size]
    steps = tones.oklab(head_colors)[rim[near]] - lab[edge]
    same = np.linalg.norm(steps, axis=1) < .22  # not a strap beside skin
    edge, steps = edge[same], steps[same]
    alike = lambda points, lab: np.c_[points / (.33 * size), lab / .03]
    known = cKDTree(alike(points[edge], lab[edge]))

    def fade(points, colors):
        close = np.flatnonzero((points[:, 2] > neck - .4 * size) & (points[:, 2] < neck + .1 * size))
        lab = tones.oklab(colors[close])
        away, near = known.query(alike(points[close], lab), k=60, workers=4)
        weight = np.clip(1.5 - away[:, 0], 0, 1) * np.clip((points[close, 2] - neck + .4 * size) / (.33 * size), 0, 1)
        colors = colors.copy()
        colors[close] = tones.from_oklab(lab + steps[near].mean(1) * weight[:, None])
        return colors

    colors = fade(points, colors)
    used, head_used = np.unique(faces[kept]), np.unique(ours)
    number = np.zeros(len(points), int)
    number[used] = np.arange(len(used))
    head_number = np.zeros(len(placed), int)
    head_number[head_used] = np.arange(len(head_used)) + len(used)
    whole = (np.concatenate([sunk[used], moved[head_used]]), np.concatenate([number[faces[kept]], head_number[ours]]),
             np.concatenate([colors[used], head_colors[head_used]]), np.concatenate([materials[used], head[3][head_used]]))
    return whole, lambda points, colors: fade(points, match_body(colors)), match_head, place, {"neck": neck}


if __name__ == "__main__":
    crop(*sys.argv[1:3], *map(float, sys.argv[3:]))
