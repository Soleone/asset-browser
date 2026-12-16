"""Run with $MESH_MODELS/trellis2/env/bin/python test/mesh_hidden_test.py. Needs the GPU, no model weights."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mesh"))
from simplify import replay


def rebuilt(mesh):
    with TemporaryDirectory() as temp:
        source = Path(temp) / "source.ply"
        mesh.export(source)
        replay(source, 2000, 64, "prop")
        return trimesh.load(source.with_name("source_2000.ply"), process=False)


class MeshHiddenTest(unittest.TestCase):
    def test_closed_shape_loses_its_inner_layer(self):
        ball = rebuilt(trimesh.creation.icosphere(subdivisions=4, radius=.5))
        self.assertGreater(np.linalg.norm(ball.triangles_center, axis=1).min(), .5)

    def test_open_cup_keeps_its_inside(self):
        cup = trimesh.creation.icosphere(subdivisions=5, radius=.5)
        cup.update_faces(cup.triangles_center[:, 2] < .2)
        cup.remove_unreferenced_vertices()
        distance = np.linalg.norm(rebuilt(cup).triangles_center, axis=1)
        self.assertGreater((distance < .5).mean(), .3)
        self.assertGreater((distance > .5).mean(), .3)


if __name__ == "__main__":
    unittest.main()
