"""Reads a mesh model's own color grid at every texel. It holds several times more detail than one color per vertex of
the high mesh can carry. Runs in the TRELLIS env.

usage: python full_color.py <grid.npz> <places.npy> <out.npy>
places holds a point of the high mesh for every texel, in the mesh's own coordinates plus 10; about 0 where there is
none. Writes the values of the grid for each, 0 to 1: red, green, blue, roughness, metallic and opacity, 1 for
all but glass, and then the point they are from. Grids from before December 2026 have no opacity. Texels without a
point get those of the nearest one that has it, so smaller versions of the texture don't pull in a background.
"""
import itertools, sys

import cv2
import numpy as np
import torch

from character_head import depth_at

BATCH = 4_000_000
# Glass comes out around half see-through, everything else at .98 and more.
GLASS = .8


def save(path, coords, values, to_grid):
    """to_grid is a 4x4 matrix from the mesh's coordinates to cells."""
    np.savez_compressed(path, coords=coords.cpu().numpy().astype(np.uint16), to_grid=np.asarray(to_grid, np.float64),
                        values=(values.clamp(0, 1) * 255).round().byte().cpu().numpy())


def key(cells):
    return (cells[:, 0] << 42) + (cells[:, 1] << 21) + cells[:, 2]


def sample(points, coords, values):
    """The cells within a cell and a half of every point, weighted smoothly by distance. The pattern of the grid doesn't
    show then. Also the sum of the weights, 0 where there are no cells."""
    keys, order = key(coords).sort()
    values = values[order]
    middle = points.floor()
    away = points - middle - .5
    weights = torch.stack([(.5 - away) ** 2 / 2, .75 - away ** 2, (.5 + away) ** 2 / 2])
    sums, total = torch.zeros(len(points), values.shape[1], device="cuda"), torch.zeros(len(points), 1, device="cuda")
    for x, y, z in itertools.product(range(3), repeat=3):
        wanted = key(middle.long() + torch.tensor([x, y, z], device="cuda") - 1)
        place = torch.searchsorted(keys, wanted).clamp(max=len(keys) - 1)
        weight = (weights[x, :, 0] * weights[y, :, 1] * weights[z, :, 2] * (keys[place] == wanted))[:, None]
        sums += weight * values[place]
        total += weight
    return sums / total.clamp(min=1e-9), total[:, 0]


def read(grid, points):
    """Where the rebuilt surface left the cells behind, coarser ones fill in."""
    coords = torch.tensor(grid["coords"].astype(np.int64), device="cuda")
    values = torch.tensor(grid["values"], device="cuda").float() / 255
    out, weight = sample(points, coords, values)
    while (missing := weight < 1e-4).any():
        points = points / 2
        coords, back, count = torch.unique(coords // 2, dim=0, return_inverse=True, return_counts=True)
        values = torch.zeros(len(coords), values.shape[1], device="cuda").index_add_(0, back, values) / count[:, None]
        out[missing], weight[missing] = sample(points[missing], coords, values)
    return out


def join(path, head, recolor, recolor_head, moved, seam):
    """Adds the grid of a new head to that of its body. moved says where a point of the head went. seam is what
    on_head() needs."""
    grid, head = np.load(path), np.load(head)
    back = np.linalg.inv(grid["to_grid"])
    colors = lambda values, points, change: np.c_[(change(points, values[:, :3] / 255) * 255).clip(0, 255).round().astype(np.uint8), values[:, 3:]]
    # A similarity is known from where it takes four points.
    corners = np.c_[moved(np.vstack([np.zeros(3), np.eye(3)])), np.ones(4)].T
    to_head = np.vstack([np.vstack([np.zeros(3), np.eye(3)]).T, np.ones(4)]) @ np.linalg.inv(corners)
    np.savez_compressed(path, coords=grid["coords"], to_grid=grid["to_grid"],
                        values=colors(grid["values"], (grid["coords"] + .5) @ back[:3, :3].T + back[:3, 3], recolor),
                        head_coords=head["coords"], head_to_grid=head["to_grid"] @ to_head, **seam,
                        head_values=colors(head["values"], None, lambda _, some: recolor_head(some)))


def on_head(points, grid):
    if "neck" in grid:
        return points[:, 2] > grid["neck"]
    return depth_at(points, *(grid[f"seam_{key}"] for key in ("depth", "low", "cell"))) > 0


def see_through(grid, points):
    """Which of these points, in the mesh's own coordinates, are glass."""
    if grid["values"].shape[1] < 6:
        return torch.zeros(len(points), dtype=torch.bool, device="cuda")
    matrix = torch.tensor(grid["to_grid"], device="cuda", dtype=torch.float32)
    return torch.cat([read(grid, part @ matrix[:3, :3].T + matrix[:3, 3])[:, 5] < GLASS for part in points.split(BATCH)])


if __name__ == "__main__":
    source, places, target = sys.argv[1:]
    grid, places = np.load(source), np.load(places)
    found = places.min(2) > 5
    spots = places[found] - 10.0

    def colors_at(spots, grid):
        matrix = grid["to_grid"]
        points = torch.tensor(spots @ matrix[:3, :3].T + matrix[:3, 3], dtype=torch.float32)
        return np.concatenate([read(grid, part.cuda()).cpu().numpy() for part in points.split(BATCH)])

    colors = colors_at(spots, grid)
    if "head_coords" in grid:
        above = on_head(spots, grid)
        colors[above] = colors_at(spots[above], {key: grid[f"head_{key}"] for key in ("coords", "to_grid", "values")})
    _, nearest = cv2.distanceTransformWithLabels((~found).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    order = np.empty(len(colors) + 1, np.int64)
    order[nearest[found]] = np.arange(len(colors))
    opacity = colors[:, 5:]
    opacity[opacity >= GLASS] = 1
    np.save(target, np.c_[colors, spots].astype(np.float32)[order[nearest]])
