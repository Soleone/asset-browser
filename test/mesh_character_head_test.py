"""Run with $MESH_MODELS/trellis2/env/bin/python test/mesh_character_head_test.py."""
import sys, tempfile
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mesh'))
import character_head


def stacked(widths, nose=0):
    """A figure of rings, 1 high and facing -Y, with the width at each height."""
    heights = np.linspace(0, 1, 700)
    around = np.linspace(0, 2 * np.pi, 220, endpoint=False)
    reach = np.interp(heights, *widths)[:, None] + nose * np.exp(-((heights[:, None] - .9) / .008) ** 2 - ((around - np.pi * 1.5) / .2) ** 2)
    points = np.stack([reach * np.cos(around), reach * np.sin(around), np.broadcast_to(heights[:, None], reach.shape)], 2).reshape(-1, 3)
    i, j = np.meshgrid(np.arange(699), np.arange(220), indexing='ij')
    a, b = i * 220 + j, i * 220 + (j + 1) % 220
    return points, np.concatenate([np.stack([a, b, b + 220], 2).reshape(-1, 3), np.stack([a, b + 220, a + 220], 2).reshape(-1, 3)])


man = [0, .78, .82, .84, .86, .9, .97, 1], [.12, .12, .1, .035, .035, .055, .05, .001]
with tempfile.TemporaryDirectory() as folder:
    body_picture, head_picture = Path(folder) / 'body.png', Path(folder) / 'head.png'
    # The body fills the picture like the pose does: from .045 to .95.
    art = np.zeros((1000, 1000, 4), np.uint8)
    art[45:950, 390:610] = [150, 110, 90, 255]
    Image.fromarray(art).save(body_picture)
    art = np.zeros((1000, 1000, 4), np.uint8)
    art[150:, 100:900] = [150, 110, 90, 255]  # from the top of the head to the lower edge of the close-up
    Image.fromarray(art).save(head_picture)
    skin = lambda points, material: (np.full((len(points), 3), [.6, .45, .35]), np.full((len(points), 2), material, np.uint8))
    points, faces = stacked(man)
    body = (points, faces, *skin(points, 0))
    shown = character_head.CLOSE_UP[1] + character_head.CLOSE_UP[2]
    lowest = 1 - (shown - .045) / .905

    def close_up(points, faces):
        used = faces[(points[faces][:, :, 2] > lowest).all(1)]
        bust = np.unique(used)
        turn = trimesh.transformations.rotation_matrix(.2, [0, 0, 1])[:3, :3]
        return points[bust] @ turn.T * 5 + [.1, .2, -4], np.searchsorted(bust, used), *skin(bust, 7)

    (made, triangles, _, materials), _, _, _, seam = character_head.join(body, close_up(*stacked(man, nose=.02)), body_picture, head_picture)
    new = materials[:, 0] == 7
    assert new[made[:, 2] > .88].all() and not new[made[:, 2] < .78].any(), 'a new head on the old shoulders'
    front = made[triangles].mean(1)
    assert front[(abs(front[:, 2] - .9) < .005) & (abs(front[:, 0]) < .01), 1].min() < -.07, 'with its nose to the front'
    assert (character_head.depth_at(made[new & (made[:, 2] > .9)], *seam.values()) > 0).all(), 'and its colors come from its own grid'
    assert triangles.max() < len(made)

    # A wild shock of hair that the body doesn't have, down past the shoulders.
    shaggy = [0, .7, .75, .95, 1], [.12, .12, .19, .15, .001]
    wild = close_up(*stacked(shaggy))
    character_head.MOST = 60_000  # this figure is far smoother than a real one
    assert character_head.join(body, wild, body_picture, head_picture) is None, 'no seam hides'
    assert character_head.join(body, wild, body_picture, head_picture, whatever_it_costs=True), 'but somebody chose it'

    # The same face with other hair, down past the shoulders.
    points, faces, colors, materials = close_up(*stacked(man, nose=.02))
    colors[points[:, 1] > .2] = [.1, .5, .1]
    character_head.MOST = 30_000
    made, _, _, materials = character_head.join(body, (points, faces, colors, materials), body_picture, head_picture)[0]
    new = (materials[:, 0] == 7) & (made[:, 2] > .8)
    assert new[made[:, 1] < -.05].any() and not new[made[:, 1] > .03].any(), 'a new face, and the hair it had'

    # A long beak on the old head, where the new one has none.
    points, faces = stacked(man)
    beak = trimesh.creation.cone(radius=.02, height=.24, sections=40)
    beak = beak.subdivide().subdivide().subdivide().subdivide()
    beak.apply_transform(trimesh.transformations.rotation_matrix(np.pi / 2, [1, 0, 0]))
    beak.apply_translation([0, -.045, .9])
    beaked = np.concatenate([points, beak.vertices]), np.concatenate([faces, beak.faces + len(points)])
    made, triangles, _, _ = character_head.join((*beaked, *skin(beaked[0], 0)), close_up(points, faces), body_picture, head_picture, True)[0]
    assert made[triangles][:, :, 1].min() > -.2, 'nothing of it floats in front'

    # Eyes that glow get their glow back.
    drawn, original = np.full((1024, 1024, 3), 90), np.full((1024, 1024, 3), 90)
    row, column = np.indices((1024, 1024))
    for x in (430, 590):
        original[np.hypot(row - 400, column - x) < 14] = [255, 170, 40]
    paths = [Path(folder) / f'{name}.png' for name in ('lit', 'plain')]
    for path, art in zip(paths, (original, drawn)):
        Image.fromarray(art.astype(np.uint8)).save(path)
    character_head.keep_glow(*paths)
    kept = np.asarray(Image.open(paths[1]))
    assert (kept[400, 430] == [255, 170, 40]).all() and (kept[700] == 90).all()

    # The same face drawn brighter is still the same. One with a beard is not.
    rng = np.random.default_rng(0)
    face = np.kron(rng.integers(90, 200, (16, 16, 1)), np.ones((32, 32, 3)))
    beard = face.copy()
    beard[300:400, 180:340] = [30, 20, 10]
    paths = [Path(folder) / f'{name}.png' for name in ('crop', 'beard', 'brighter')]
    for path, art in zip(paths, (face, beard, face * 1.15 + 5)):
        Image.fromarray(art.clip(0, 255).astype(np.uint8)).save(path)
    assert character_head.closest(paths[0], paths[1:]) == 1
