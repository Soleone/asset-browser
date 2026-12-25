"""Removes or smooths the marked spots of a mesh and writes the result as another one, with the same files as
mesh_trellis.py except the low meshes. Runs in the TRELLIS env.

usage: python touch_up.py <mesh.ply> <out.ply> remove|smooth <marks>
marks is JSON, a list of [x, y, z, radius] in the coordinates of the mesh's .glb.
"""
import json
import sys
from hashlib import sha256
from pathlib import Path

import numpy as np
import trimesh
from scipy.sparse import coo_matrix, diags
from scipy.sparse.csgraph import connected_components
from scipy.sparse.linalg import spsolve
from scipy.spatial import cKDTree

# Bumps narrower than a mark go, while a limb as thick as the mark keeps its thickness.
SMOOTHING = .25


def neighbors(edges, count):
    """Every point's neighbors, weighted to add up to 1."""
    ends = np.concatenate([edges, edges[:, ::-1]])
    joined = coo_matrix((np.ones(len(ends)), (ends[:, 0], ends[:, 1])), shape=(count, count)).tocsr()
    joined.data[:] = 1
    return diags(1 / np.maximum(np.asarray(joined.sum(1)).ravel(), 1)) @ joined


def edges_of(faces):
    return np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])


def bend_least(points, faces, free, stiffness=None):
    """Moves the free points to where the surface bends least. With a stiffness it stays near the shape it has."""
    # What bends at a free point depends on the points up to two edges away.
    near = free.copy()
    for _ in range(2):
        near[faces[near[faces].any(1)]] = True
    index = np.cumsum(near) - 1
    local = index[faces[near[faces].all(1)]]
    count = int(near.sum())
    pull = neighbors(edges_of(local), count) - diags(np.ones(count))
    bend = (pull @ pull).tocsr()
    inside, start = free[near], points[near]
    known = -bend[inside][:, ~inside] @ start[~inside]
    system = bend[inside][:, inside]
    if stiffness is not None:
        known = stiffness * known + start[inside]
        system = stiffness * system + diags(np.ones(int(inside.sum())))
    moved = points.copy()
    moved[free] = np.column_stack([spsolve(system.tocsc(), column) for column in known.T])
    return moved


def loops_of(edges):
    """Directed edges that close, as loops that pass every point once."""
    onward = {}
    for start, end in edges.tolist():
        onward.setdefault(start, []).append(end)
    loops = []
    for start in list(onward):
        while onward[start]:
            path, place = [start], {start: 0}
            while onward.get(path[-1]):
                point = onward[path[-1]].pop()
                if point in place:
                    loops.append(path[place[point]:])
                    for passed in path[place[point] + 1:]:
                        del place[passed]
                    path = path[:place[point] + 1]
                else:
                    place[point] = len(path)
                    path.append(point)
    return [loop for loop in loops if len(loop) > 2]


def cap(loop, points, values, first, edge):
    """Rings from a loop to its middle. first is the number of the first new point."""
    count, rim, colors = len(loop), points[loop], values[loop]
    rings = max(1, round(np.linalg.norm(rim - rim.mean(0), axis=1).mean() / edge))
    steps = (np.arange(1, rings) / rings)[:, None, None]
    inner = lambda outer: np.concatenate([(outer + (outer.mean(0) - outer) * steps).reshape(-1, outer.shape[1]), [outer.mean(0)]])
    middle = first + (rings - 1) * count
    numbers = np.concatenate([[loop], first + np.arange((rings - 1) * count).reshape(-1, count)])
    onward = np.roll(numbers, -1, 1)
    a, b, c, d = (part.ravel() for part in (numbers[:-1], onward[:-1], onward[1:], numbers[1:]))
    faces = np.concatenate([np.column_stack([b, a, d]), np.column_stack([b, d, c]),
                            np.column_stack([onward[-1], numbers[-1], np.full(count, middle)])])
    return inner(rim), inner(colors), faces


def remove(points, faces, values, marked):
    """Cuts the marked points out with every piece that comes loose, and closes the holes. Returns which points went."""
    def pieces(kept):
        edges = edges_of(kept)
        return connected_components(coo_matrix((np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(len(points),) * 2), directed=False)[1]

    whole = pieces(faces)
    kept = ~marked[faces].any(1)
    parts = pieces(faces[kept])
    sizes = np.bincount(parts[~marked], minlength=len(points))
    # The largest part of everything that was in one piece stays.
    order = np.argsort(sizes[parts])
    largest = np.full(len(points), -1)
    largest[whole[order]] = parts[order]
    kept &= (parts == largest[whole])[faces[:, 0]]
    if kept.sum() < len(faces) / 2:
        raise SystemExit("That would remove most of the mesh. Mark a smaller spot.")

    key = lambda edges: edges[:, 0] * len(points) + edges[:, 1]
    stay, gone = edges_of(faces[kept]), edges_of(faces[~kept])
    # Along the cut, a side that stays has lost its other half.
    open_edges = stay[np.isin(key(stay), key(gone[:, ::-1])) & ~np.isin(key(stay), key(stay[:, ::-1]))]
    edge = np.linalg.norm(points[stay[:, 0]] - points[stay[:, 1]], axis=1).mean()
    new_points, new_values, new_faces, first = [points], [values], [faces[kept]], len(points)
    for loop in loops_of(open_edges):
        for made, all_made in zip(cap(loop, points, values, first, edge), (new_points, new_values, new_faces)):
            all_made.append(made)
        first += len(new_points[-1])
    points_after, faces_after = np.concatenate(new_points), np.concatenate(new_faces)
    capped = np.arange(first) >= len(points)
    if capped.any():
        points_after = bend_least(points_after, faces_after, capped)
    used = np.zeros(first, bool)
    used[faces_after] = True
    return points_after, faces_after, np.concatenate(new_values), used


def smooth(points, faces, marks, marked):
    edges = edges_of(faces[marked[faces].any(1)])
    edge = np.linalg.norm(points[edges[:, 0]] - points[edges[:, 1]], axis=1).mean()
    # The mean of six neighbors differs from a point by a quarter of the edge squared times the curvature.
    return bend_least(points, faces, marked, (SMOOTHING * marks[:, 3].mean() / edge) ** 4 * 16)


def recolor(path, out, before, went, moved, added, values):
    """The color grid gives up the cells of what went, moves with what moved, and gets cells for what was added."""
    grid = dict(np.load(path))
    turn, shift = grid["to_grid"][:3, :3], grid["to_grid"][:3, 3]
    coords, colors = grid["coords"], grid["values"]
    touched = went | (moved != 0).any(1)
    cells = before[touched] @ turn.T + shift
    near = np.flatnonzero(((coords >= cells.min(0) - 2) & (coords <= cells.max(0) + 2)).all(1))
    nearest = cKDTree(before).query((coords[near] + .5 - shift) @ np.linalg.inv(turn).T, workers=-1)[1]
    places = coords.astype(np.float64)
    places[near] += moved[nearest] @ turn.T
    keep = np.ones(len(coords), bool)
    keep[near] = ~went[nearest]
    fresh = np.full((len(added), colors.shape[1]), 255, np.uint8)
    fresh[:, :5] = values
    places = np.concatenate([places[keep].round(), np.floor(added @ turn.T + shift)]).clip(0, 65535).astype(np.uint16)
    places, first = np.unique(places, axis=0, return_index=True)
    grid.update(coords=places, values=np.concatenate([colors[keep], fresh])[first])
    np.savez_compressed(out, **grid)


def touch(points, faces, values, mode, marks):
    """points, faces and values after it, which old points went, and how far each moved. Added points come last."""
    marked = np.zeros(len(points), bool)
    for *middle, radius in marks:
        marked |= ((points - middle) ** 2).sum(1) < radius ** 2
    if not marked.any():
        raise SystemExit("There is nothing at the marked spot.")
    if mode == "remove":
        after, faces, values, used = remove(points, faces, values, marked)
        return after, faces, values, used, np.zeros_like(points)
    after = smooth(points, faces, marks, marked)
    return after, faces, values, np.ones(len(points), bool), after - points


def main(source, out, mode, marks):
    import torch
    from simplify import save_preview
    mesh = trimesh.load(source, process=False)
    # Seams have a point for each side. They are cut and moved as one.
    points, index, joined = np.unique(np.asarray(mesh.vertices, np.float64), axis=0, return_index=True, return_inverse=True)
    faces = joined.ravel()[np.asarray(mesh.faces)]
    material = np.load(source.with_suffix(".material.npy"))
    values = np.column_stack([np.asarray(mesh.visual.vertex_colors)[index, :3], material[index]]).astype(np.float64)
    marks = np.array(json.loads(marks), np.float64)
    marks[:, :3] = marks[:, [0, 2, 1]] * [1, -1, 1]  # a glb has Y up
    after, faces, values, used, moved = touch(points, faces, values, mode, marks)

    values = values.round().clip(0, 255).astype(np.uint8)
    numbers = np.cumsum(used) - 1
    vertices, triangles = after[used].astype(np.float32), numbers[faces]
    kept = values[used]
    trimesh.Trimesh(vertices, triangles, vertex_colors=np.column_stack([kept[:, :3], np.full(len(kept), 255, np.uint8)]), process=False).export(out)
    np.save(out.with_suffix(".material.npy"), kept[:, 3:])
    notes = json.loads(source.with_suffix(".json").read_text())
    written = {"ply_sha256": out, "material_sha256": out.with_suffix(".material.npy")}
    if source.with_suffix(".grid.npz").exists():
        written["grid_sha256"] = out.with_suffix(".grid.npz")
        recolor(source.with_suffix(".grid.npz"), written["grid_sha256"], points, ~used[:len(points)], moved, after[len(points):], values[len(points):])
    save_preview(out.with_suffix(".glb"), *(torch.tensor(part, device="cuda", dtype=kind) for part, kind in (
        (vertices, torch.float32), (triangles, torch.int32), (kept[:, :3] / 255, torch.float32))))
    # The low meshes are of the shape before.
    notes.pop("grids", None)
    notes.update({name: sha256(file.read_bytes()).hexdigest() for name, file in written.items()},
                 faces=len(triangles), vertices=len(vertices), touched=notes.get("touched", []) + [mode])
    out.with_suffix(".json").write_text(json.dumps(notes, indent=2))


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]), *sys.argv[3:])
