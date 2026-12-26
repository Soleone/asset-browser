"""Run with $MESH_MODELS/trellis2/env/bin/python test/mesh_portrait_test.py."""
import sys, tempfile
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mesh/creature'))
import portrait


def figure():
    """Shoulders, a neck, a head with a nose and a knot of hair, as one surface of stacked rings."""
    heights = np.linspace(0, 1, 400)
    widths = np.interp(heights, [0, .55, .6, .7, .82, .9, .92, .96, 1], [.4, .4, .06, .06, .12, .05, .04, .05, .001])
    around = np.linspace(0, 2 * np.pi, 160, endpoint=False)
    nose = .05 * np.exp(-((heights[:, None] - .8) / .015) ** 2 - ((around - np.pi * 1.5) / .15) ** 2)
    reach = widths[:, None] + nose
    points = np.stack([reach * np.cos(around) * .75, reach * np.sin(around), np.broadcast_to(heights[:, None], reach.shape)], 2).reshape(-1, 3)
    i, j = np.meshgrid(np.arange(399), np.arange(160), indexing='ij')
    a, b = i * 160 + j, i * 160 + (j + 1) % 160
    faces = np.concatenate([np.stack([a, b, b + 160], 2).reshape(-1, 3), np.stack([a, b + 160, a + 160], 2).reshape(-1, 3)])
    return points, faces


points, faces = figure()
assert .59 < portrait.find_neck(points) < .72, 'the neck, not the knot of hair'

with tempfile.TemporaryDirectory() as folder:
    picture = Path(folder) / 'cutout.png'
    art = np.zeros((256, 256, 4), np.uint8)
    art[40:216, 60:196] = [150, 110, 90, 255]
    Image.fromarray(art).save(picture)
    colors, materials = np.full((len(points), 3), [.6, .45, .35]), np.zeros((len(points), 2), np.uint8)
    # The close-up starts at the shoulders, bigger and turned.
    bust = np.unique(faces[(points[faces][:, :, 2] > .5).all(1)])
    bust_faces = faces[(points[faces][:, :, 2] > .5).all(1)] - bust[0]
    turn = trimesh.transformations.rotation_matrix(.3, [0, 0, 1])[:3, :3]
    head = (points[bust] @ turn.T * 2.2 + [.1, .2, -1.5], bust_faces, colors[bust], materials[bust] + 7)
    (made, triangles, _, made_materials), _, _, moved, seam = portrait.join((points, faces, colors, materials), head, picture, picture)
    neck = seam['neck']
    assert abs(moved(head[0]) - points[bust])[points[bust, 2] > neck].max() < .01, 'the head lies where the old one was'
    assert set(made_materials[made[:, 2] > neck + .03].ravel()) == {7}, 'of the old head only the stump inside the new neck is left'
    assert (made_materials[made[:, 2] < neck - .1] == 0).all() and made[:, 0].max() > .29, 'the body is as it was'
    assert triangles.max() < len(made)

    # A new neck that bulges to the front keeps its front.
    bulge = points[bust] - [0, .055, 0] * np.exp(-((points[bust, 2:] - .66) / .05) ** 2) * (points[bust, 1:2] < 0)
    (made, triangles, *_), *_ = portrait.join((points, faces, colors, materials), (bulge @ turn.T * 2.2, *head[1:]), picture, picture)
    front = made[triangles].mean(1)
    front = front[(abs(front[:, 0]) < .03) & (abs(front[:, 2] - .66) < .01)]
    assert front[:, 1].min() < -.082, 'eased onto the old neck, but not cut off at 1.3 times its width'

    ball = trimesh.creation.icosphere(4)
    other = (np.asarray(ball.vertices) * [1, .1, .3], np.asarray(ball.faces), np.full((len(ball.vertices), 3), .5), np.zeros((len(ball.vertices), 2), np.uint8))
    assert portrait.join((points, faces, colors, materials), other, picture, picture) is None, 'something else is not a head'
