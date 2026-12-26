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

    def test_leaves_a_head_with_detail_of_its_own_alone(self):
        self.ref[120:140, 180:300, 0] = 240
        self.assertTrue(recover_detail(self.mesh, Image.fromarray(self.ref), self.texture, own_head=True))
        self.assertTrue(np.all(self.texture[:19] == 80))
        self.assertGreater(self.texture[32, 24, 0], 100)

    def test_leaves_misaligned_or_empty_reference_untouched(self):
        self.ref[:, 200:] = 0
        for ref in (self.ref, np.zeros_like(self.ref)):
            self.assertFalse(recover_detail(self.mesh, Image.fromarray(ref), self.texture))
            self.assertTrue(np.all(self.texture == 80))

    def test_aligns_shifted_face_without_double_eyes_and_protects_hair_cap(self):
        # Single front panel covering a 1024x1024 standing figure (x in [-0.25, 0.25], z in [0, 1]).
        # UV maps x=[-0.25..0.25] -> u=[0..1], z=[0..1] -> v=[0..1] on a 512x512 texture.
        front = np.array([[-0.25, 0, 0], [0.25, 0, 0], [0.25, 0, 1], [-0.25, 0, 1]])
        uv = np.array([[0, 0], [1, 0], [1, 1], [0, 1]])
        faces = [[0, 1, 2], [0, 2, 3]]
        mesh = dict(height=1.0, positions=front[faces], normals=np.tile([0, -1, 0], (2, 3, 1)), uv=uv[faces])

        # Reference cutout (1024x1024): dark hair cap at rows 0..40, skin at 40..160, eyes at 64..70, mouth at 100..105.
        ref = np.zeros((1024, 1024, 4), np.uint8)
        ref[:, 256:768] = [190, 150, 130, 255]
        ref[:40, 256:768, :3] = [18, 18, 18]
        ref[64:70, 440:475, :3] = [30, 25, 25]
        ref[64:70, 549:584, :3] = [30, 25, 25]
        ref[100:105, 485:539, :3] = [140, 60, 65]

        # Baked texture (512x512, 2x smaller than 1024): hair bangs hang lower (rows 0..26 => screen 0..52),
        # and baked eyes/mouth sit 10 screen px lower (screen 74..80 => tex 37..40; mouth screen 110..115 => tex 55..58).
        tex = np.full((512, 512, 3), [190, 150, 130], np.uint8)
        tex[:26, :] = [18, 18, 18]
        tex[37:40, 184:219] = [40, 35, 35]
        tex[37:40, 293:328] = [40, 35, 35]
        tex[55:58, 229:283] = [140, 60, 65]

        self.assertTrue(recover_detail(mesh, Image.fromarray(ref), tex))
        # Lower-hanging hair bangs (tex row 22 => screen row 44, where ref is bright forehead skin) stay dark hair.
        self.assertLess(tex[22, 256].mean(), 40)
        # Projected eyes land on the mesh's own eye socket (tex row 38 => screen 76), NOT leaving a second dark eye at row 33 (screen 66).
        self.assertLess(tex[38, 200].mean(), 70)
        self.assertGreater(tex[33, 200].mean(), 130)

    def test_recovers_faces_on_dark_heads(self):
        # Dark skin or a helmet must not count as hair, which blocks the projection.
        self.texture[:] = 45
        self.ref[:, 128:385, :3] = 45
        self.ref[45:60, 180:300, 0] = 200
        self.assertTrue(recover_detail(self.mesh, Image.fromarray(self.ref), self.texture))
        self.assertGreater(self.texture[13, 24, 0], 100)

    def test_preserves_unshifted_brows_under_brim_shadow_and_sharp_collar(self):
        # A cap brim shadow connected to side hair in the reference must not erase unshifted dark brows,
        # and an unshifted face must not smear skin color across the collar boundary.
        front = np.array([[-0.25, 0, 0], [0.25, 0, 0], [0.25, 0, 1], [-0.25, 0, 1]])
        uv = np.array([[0, 0], [1, 0], [1, 1], [0, 1]])
        faces = [[0, 1, 2], [0, 2, 3]]
        mesh = dict(height=1.0, positions=front[faces], normals=np.tile([0, -1, 0], (2, 3, 1)), uv=uv[faces])

        ref = np.zeros((1024, 1024, 4), np.uint8)
        ref[:, 256:768] = [180, 145, 125, 255]
        ref[:52, 256:768, :3] = [90, 105, 70]  # olive cap
        ref[52:68, 256:768, :3] = [30, 25, 20]  # dark brim shadow + eyebrows touching rim
        ref[135:220, 256:768, :3] = [75, 90, 55]  # olive shirt collar

        tex = np.full((512, 512, 3), [180, 145, 125], np.uint8)
        tex[:26, :] = [90, 105, 70]
        tex[26:34, :] = [120, 100, 90]  # blurry/lighter baked brow band
        tex[68:110, :] = [75, 90, 55]

        self.assertTrue(recover_detail(mesh, Image.fromarray(ref), tex))
        # Dark brows/brim shadow (tex row 30 => screen row 60) must be projected, not blocked by hair_onto_skin.
        self.assertLess(tex[30, 256].mean(), 65)
        # Sharp green collar right below the chin (tex row 70 => screen row 140) stays green, not skin-smeared.
        self.assertGreater(int(tex[70, 256, 1]) - int(tex[70, 256, 0]), 10)


if __name__ == "__main__":
    unittest.main()
