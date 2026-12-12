"""Run with python3 test/mesh_selection_test.py. No GPU or model weights needed."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mesh"))
from selection import pick_character


def take(edges, stretched, peak=40, arm=1, detail=True):
    return dict(open_edges=edges, stretched_edges=stretched, max_stretch_mm=peak,
                forearm_cm=arm, reference_detail=detail)


class CharacterSelectionTest(unittest.TestCase):
    def test_robed_character(self):
        # The fewest open edges put the wrist well outside the forearm. The other two bend similarly.
        self.assertEqual(pick_character({"s2": take(76, 212, 72.1, 4.3), "s1": take(106, 182, 57.9, 1.1),
                                         "s42": take(121, 180, 86.3, 2.0)}), "s1")

    def test_prefers_better_deformation_without_accepting_a_torn_mesh(self):
        self.assertEqual(pick_character({"torn": take(500, 1), "stiff": take(48, 43),
                                         "spike": take(49, 2, 180), "clean": take(76, 22)}), "clean")

    def test_prefers_aligned_detail_on_similar_rigs(self):
        self.assertEqual(pick_character({"plain": take(4, 8, detail=False), "aligned": take(5, 8)}), "aligned")

    def test_never_publishes_a_failed_rig(self):
        failed = {"bad": {"rig_failed": True}}
        self.assertEqual(pick_character({**failed, "only": take(350, 12)}), "only")
        with self.assertRaisesRegex(ValueError, "could be rigged"):
            pick_character(failed)


if __name__ == "__main__":
    unittest.main()
