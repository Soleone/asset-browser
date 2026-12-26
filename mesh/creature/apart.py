"""Keeps parts of a moving creature out of each other. They are filled with balls that follow their joints, whatever their shape."""
import numpy as np
from mathutils.kdtree import KDTree
from fit import surface_points
# How closely the balls follow the skin. Creatures are about 1.7 m long here, whatever size they get later.
SLACK = 0.01
# Holes in the skin up to twice this many cells wide are closed.
GAP = 2

class Solid:
    """All that is inside a mesh as seen from outside, in small cells. Mouths and hidden layers of the mesh count as filled."""

    def __init__(self, v, f, w):
        low = v.min(0) - (GAP + 2) * SLACK
        cell = lambda p: np.floor((p - low) / SLACK).astype(int)
        wall = np.zeros(cell(v.max(0)) + GAP + 3, bool)
        wall[tuple(cell(surface_points(v, f, 800000)).T)] = True
        for _ in range(GAP):
            wall = grown(wall)
        out = np.zeros_like(wall)
        out[0] = True
        size = 0
        while out.sum() > size:
            size = out.sum()
            for axis in range(3):
                # a free stretch along a line is outside if any of it is
                a, b = (np.moveaxis(x, axis, 2) for x in (wall, out))
                run = (np.cumsum(a, 2) + np.arange(a[:, :, 0].size).reshape(*a.shape[:2], 1) * (a.shape[2] + 1))
                b[:] = ~a & (np.bincount(run[b], minlength=run.max() + 1) > 0)[run]
        inside = np.argwhere(~out)
        rim = out & grown(~out)
        at = low + (inside + 0.5) * SLACK
        r = nearest(low + (np.argwhere(rim) + 0.5) * SLACK, at)[1] - (GAP + 0.5) * SLACK
        self.at, self.r, self.w = at[r > 0], r[r > 0], w
        self.skin = nearest(v, self.at)[0]

    def part(self, on):
        """The balls of the part whose vertices are in on, true or false for each."""
        return Balls(self, np.flatnonzero(on[self.skin]))

class Balls:

    def __init__(self, solid, cells):
        cells = cells[::len(cells) // 3000 + 1]
        at, r = solid.at[cells], solid.r[cells]
        reach = np.linalg.norm(at[:, None] - at, axis=2) < r[:, None] + SLACK
        # the ball that covers the most first, until the rest is not worth one
        bare, keep = np.ones(len(cells), bool), []
        while bare.mean() > 0.01:
            keep.append((reach & bare).sum(1).argmax())
            bare &= ~reach[keep[-1]]
        self.at, self.r, self.w = at[keep], r[keep], solid.w[solid.skin[cells[keep]]]

    def move(self, T):
        """Where they are in each frame. T: what each joint does to the skin, per frame."""
        return np.einsum('bj,fjac,bc->fba', self.w, T[:, :, :3], np.c_[self.at, np.ones(len(self.at))], optimize=True)

def grown(cells):
    """These cells and those next to them. None may lie on the edge of the grid."""
    out = cells.copy()
    for axis in range(3):
        for step in (-1, 1):
            out |= np.roll(cells, step, axis)
    return out

def nearest(points, wanted):
    """Which point is nearest to each wanted one, and how far it is."""
    tree = KDTree(len(points))
    for i, p in enumerate(points.tolist()):
        tree.insert(p, i)
    tree.balance()
    found = [tree.find(p)[1:] for p in wanted.tolist()]
    return np.array([i for i, _ in found]), np.array([far for _, far in found])

def smooth(x, loops, frames=3):
    """Evens out a correction over time. x: one row per frame."""
    k = np.exp(-0.5 * (np.arange(-3 * frames, 3 * frames + 1) / frames) ** 2)
    x = np.pad(x, [(3 * frames,) * 2] + [(0, 0)] * (x.ndim - 1), mode='wrap' if loops else 'edge')
    return np.apply_along_axis(np.convolve, 0, x, k / k.sum(), 'valid')
