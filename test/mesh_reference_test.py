"""Run with $MESH_MODELS/trellis2/env/bin/python test/mesh_reference_test.py."""
from pathlib import Path
import sys
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mesh"))
from reference_detail import recover_detail


class ReferenceDetailTest(unittest.TestCase):
    def setUp(self):
        # Two overlapping front-facing panels with separate UVs. Only the nearer one should receive detail.
        front = np.array([[-0.25, 0, 0], [0.25, 0, 0], [0.25, 0, 1], [-0.25, 0, 1]])
        uv = np.array([[0, 0], [0.5, 0], [0.5, 1], [0, 1]])
        faces = [[0, 1, 2], [0, 2, 3], [4, 5, 6], [4, 6, 7]]
        self.mesh = dict(height=1, positions=np.vstack([front, front + [0, 0.1, 0]])[faces],
                         normals=np.tile([0, -1, 0], (4, 3, 1)), uv=np.vstack([uv, uv + [0.5, 0]])[faces])
        self.texture = np.full((128, 128, 3), 80, np.uint8)
        self.ref = np.zeros((513, 513, 4), np.uint8)
        self.ref[:, 128:385] = [80, 80, 80, 255]
        self.ref[45:60, 180:300, 0] = 240

    def test_projects_detail_only_onto_visible_panel(self):
        self.assertTrue(recover_detail(self.mesh, Image.fromarray(self.ref), self.texture))
        self.assertGreater(self.texture[13, 24, 0], 130)
        self.assertTrue(np.all(self.texture[:, 64:] == 80))
        self.assertTrue(np.all(self.texture[64:] == 80))

    def test_leaves_misaligned_or_empty_reference_untouched(self):
        self.ref[:, 200:] = 0
        for ref in (self.ref, np.zeros_like(self.ref)):
            self.assertFalse(recover_detail(self.mesh, Image.fromarray(ref), self.texture))
            self.assertTrue(np.all(self.texture == 80))


if __name__ == "__main__":
    unittest.main()
