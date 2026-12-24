"""Verify Pixal3D export orientation and supported pipeline types without loading GPU weights."""
import importlib
import math
import os
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

MESH = Path(__file__).resolve().parents[1] / "mesh"


def load_pixal_stubbed():
    fake_moge_v1 = types.ModuleType("moge.model.v1")
    fake_moge_v1.MoGeModel = object
    fake_moge_model = types.ModuleType("moge.model")
    fake_moge = types.ModuleType("moge")
    fake_rembg = types.ModuleType("pixal3d.pipelines.rembg")
    fake_pipelines = types.ModuleType("pixal3d.pipelines")
    fake_pipelines.rembg = fake_rembg
    fake_pixal3d = types.ModuleType("pixal3d")
    fake_pil = types.ModuleType("PIL")
    fake_pil.Image = object
    stubs = {
        "inference": types.ModuleType("inference"),
        "torch": types.ModuleType("torch"),
        "PIL": fake_pil,
        "moge": fake_moge,
        "moge.model": fake_moge_model,
        "moge.model.v1": fake_moge_v1,
        "pixal3d": fake_pixal3d,
        "pixal3d.pipelines": fake_pipelines,
        "pixal3d.pipelines.rembg": fake_rembg,
    }
    sys.modules.pop("pixal", None)
    with mock.patch.dict(os.environ, {"MESH_MODELS": "/tmp/fake-models"}):
        with mock.patch.dict(sys.modules, stubs):
            if str(MESH) not in sys.path:
                sys.path.insert(0, str(MESH))
            return importlib.import_module("pixal")


def matmul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)] for i in range(3)]


def matvec(m, v):
    return tuple(sum(m[i][k] * v[k] for k in range(3)) for i in range(3))


def det3(m):
    return (
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
        - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
    )


class PixalOrientationTest(unittest.TestCase):
    def setUp(self):
        self.pixal = load_pixal_stubbed()

    def test_turn_is_proper_rotation_matching_blender_front_and_handedness(self):
        turn = self.pixal.TURN
        # Proper rotation (orthonormal, det = +1) so face winding is preserved.
        transpose = [[turn[j][i] for j in range(3)] for i in range(3)]
        prod = matmul(turn, transpose)
        for i in range(3):
            for j in range(3):
                self.assertAlmostEqual(prod[i][j], 1.0 if i == j else 0.0, places=6)
        self.assertTrue(math.isclose(det3(turn), 1.0, abs_tol=1e-6))

        # Matches Pixal3D/inference.py distance_from_fov grid->Blender rotation:
        # Pixal3D grid (+X right, +Y up, +Z toward camera) -> Blender (+X right, -Y front, +Z up).
        self.assertEqual(matvec(turn, (1.0, 0.0, 0.0)), (1.0, 0.0, 0.0))
        self.assertEqual(matvec(turn, (0.0, 1.0, 0.0)), (0.0, 0.0, 1.0))
        self.assertEqual(matvec(turn, (0.0, 0.0, 1.0)), (0.0, -1.0, 0.0))

        # Composed with mesh_trellis.save_preview's Blender->glTF Y-up transform
        # (points = vertices @ [[1,0,0],[0,0,-1],[0,1,0]]): front maps to +Z and up maps to +Y.
        to_gltf = [[1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, -1.0, 0.0]]
        self.assertEqual(matvec(to_gltf, matvec(turn, (0.0, 0.0, 1.0))), (0.0, 0.0, 1.0))
        self.assertEqual(matvec(to_gltf, matvec(turn, (0.0, 1.0, 0.0))), (0.0, 1.0, 0.0))

    def test_reconstruct_rejects_unsupported_pipeline_type(self):
        with self.assertRaisesRegex(ValueError, "1024_cascade"):
            self.pixal.reconstruct(None, "unused.png", None, 83, "512")


if __name__ == "__main__":
    unittest.main()
