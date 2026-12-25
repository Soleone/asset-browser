"""Run with $MESH_MODELS/trellis2/env/bin/python test/mesh_touch_test.py. Needs no GPU."""
from pathlib import Path
import sys
import unittest

import numpy as np
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mesh"))
from touch_up import edges_of, touch


def ball(change):
    """A ball of radius 1 whose points are moved by change, and what each point is colored."""
    mesh = trimesh.creation.icosphere(subdivisions=5)
    return change(np.asarray(mesh.vertices, float)), np.asarray(mesh.faces), np.tile([90., 60, 30, 200, 0], (len(mesh.vertices), 1))


def horned(points):
    """A horn of length 1 on top."""
    top = np.clip(points[:, 2] - .95, 0, None) / .05
    return points + np.column_stack([0 * top, 0 * top, top])


class TouchTest(unittest.TestCase):
    def closed(self, points, faces):
        edges = edges_of(faces)
        key = edges[:, 0] * len(points) + edges[:, 1]
        self.assertTrue(np.isin(key, edges[:, 1] * len(points) + edges[:, 0]).all())

    def test_what_is_cut_loose_goes_too_and_the_hole_closes_in_its_color(self):
        points, faces, values = ball(horned)
        after, left, colors, used, _ = touch(points, faces, values, "remove", np.array([[0, 0, 1.2, .35]]))
        self.closed(after, left)
        self.assertLess(after[used][:, 2].max(), 1.15)
        self.assertGreater(after[used][:, 2].max(), .9)
        self.assertGreater(len(after), len(points))
        np.testing.assert_allclose(colors[len(points):], np.tile(values[0], (len(after) - len(points), 1)))

    def test_smoothing_flattens_a_bump_and_leaves_the_rest(self):
        points, faces, values = ball(lambda p: p * (1 + .1 * np.exp(-((p - [0, 0, 1]) ** 2).sum(1) / .01))[:, None])
        after, *_ = touch(points, faces, values, "smooth", np.array([[0, 0, 1, .5]]))
        far = np.linalg.norm(points - [0, 0, 1], axis=1) >= .5
        np.testing.assert_array_equal(after[far], points[far])
        self.assertLess(np.linalg.norm(after, axis=1).max(), 1.04)
        self.assertGreater(np.linalg.norm(after, axis=1).min(), .97)

    def test_it_says_so_when_a_mark_is_too_big_or_misses(self):
        points, faces, values = ball(lambda p: p)
        for mark, message in (([0, 0, 0, 2], "most of the mesh"), ([5, 0, 0, .1], "nothing at the marked spot")):
            with self.assertRaisesRegex(SystemExit, message):
                touch(points, faces, values, "remove", np.array([mark]))


if __name__ == "__main__":
    unittest.main()
