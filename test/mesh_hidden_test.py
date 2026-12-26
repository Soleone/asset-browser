"""Run with $MESH_MODELS/trellis2/env/bin/python test/mesh_hidden_test.py. Needs the GPU, no model weights."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mesh"))
from simplify import replay


def rebuilt(mesh, opacity=None, kind="prop"):
    with TemporaryDirectory() as temp:
        source = Path(temp) / "source.ply"
        mesh.export(source)
        if opacity is not None:
            cells = np.argwhere(np.ones((64, 64, 64)))
            values = np.full((len(cells), 6), 255, np.uint8)
            values[:, 5] = opacity((cells + .5) / 64 - .5) * 255
            np.savez(source.with_suffix(".grid.npz"), coords=cells.astype(np.uint16), values=values,
                     to_grid=np.block([[np.eye(3) * 64, np.full((3, 1), 32)], [np.zeros((1, 3)), 1]]))
        replay(source, 2000, 64, kind)
        return trimesh.load(source.with_name("source_2000.ply"), process=False)


class MeshHiddenTest(unittest.TestCase):
    def test_closed_shape_loses_its_inner_layer(self):
        ball = rebuilt(trimesh.creation.icosphere(subdivisions=4, radius=.5))
        self.assertGreater(np.linalg.norm(ball.triangles_center, axis=1).min(), .5)

    def test_a_closed_glass_shape_keeps_what_shows_through(self):
        ball = trimesh.creation.icosphere(subdivisions=4, radius=.4) + trimesh.creation.icosphere(subdivisions=3, radius=.15)
        for opacity, kept in ((.5, True), (.98, False)):
            distance = np.linalg.norm(rebuilt(ball, lambda at: np.full(len(at), opacity)).triangles_center, axis=1)
            self.assertEqual((distance < .2).any(), kept)

    def test_a_creature_is_never_glass(self):
        ball = trimesh.creation.icosphere(subdivisions=4, radius=.4)
        whole = rebuilt(ball, lambda at: np.where(at[:, 0] > .2, .5, 1), "creature")
        self.assertTrue(whole.is_watertight)
        self.assertGreater(np.linalg.norm(whole.triangles_center, axis=1).min(), .39)

    def test_open_cup_keeps_its_inside(self):
        cup = trimesh.creation.icosphere(subdivisions=5, radius=.5)
        cup.update_faces(cup.triangles_center[:, 2] < .2)
        cup.remove_unreferenced_vertices()
        distance = np.linalg.norm(rebuilt(cup).triangles_center, axis=1)
        self.assertGreater((distance < .5).mean(), .3)
        self.assertGreater((distance > .5).mean(), .3)

    def test_a_face_gets_more_triangles_and_stays_where_it_is(self):
        size = 64 * .01 / 1.3
        face = np.array([0, -.4, 0])
        with TemporaryDirectory() as temp:
            source = Path(temp) / "source.ply"
            trimesh.creation.icosphere(subdivisions=5, radius=.4).export(source)
            near = []
            for grid in ({}, {"seam_depth": np.zeros((64, 64, 64)), "seam_low": face - size * np.array([.65, .55, .6]), "seam_cell": .01}):
                np.savez(source.with_suffix(".grid.npz"), **grid)
                replay(source, 2000, 64, "character")
                low = trimesh.load(source.with_name("source_2000.ply"), process=False)
                outer = low.triangles_center[np.linalg.norm(low.triangles_center, axis=1) > .38]
                near.append((np.linalg.norm(outer - face, axis=1) < .2 * size).mean())
                # As far off the ball as the grid's cells are wide.
                self.assertLess(abs(np.linalg.norm(low.vertices, axis=1) - .4).max(), .02)
        self.assertGreater(near[1], 3 * near[0])


if __name__ == "__main__":
    unittest.main()
