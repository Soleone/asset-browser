"""Run with Blender Python (`blender -b --factory-startup --python-exit-code 1 -P test/motion_looping_test.py`)."""
import math
import sys
import unittest
from pathlib import Path

import numpy as np
from mathutils import Quaternion, Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts/motion'))
from looping import close_loop, find_loop_window


class LoopingTest(unittest.TestCase):
    def test_find_loop_window_recovers_true_cycle(self):
        # 120-frame periodic signal with 50-frame period, starting mid-phase with slight drift.
        frames = 120
        period = 50
        joints = ['Hips', 'LeftFoot', 'RightFoot']
        pos = np.zeros((frames, 3, 3), dtype=np.float32)
        root = np.zeros((frames, 3), dtype=np.float32)
        for i in range(frames):
            ph = 2.0 * math.pi * (i / period)
            z = i * 0.04
            root[i] = [0.0, 0.0, z]
            pos[i, 0] = [0.0, 0.9 + 0.03 * math.sin(2 * ph), z]
            pos[i, 1] = [0.1, 0.05 + 0.08 * max(0.0, math.sin(ph)), z + 0.25 * math.cos(ph)]
            pos[i, 2] = [-0.1, 0.05 + 0.08 * max(0.0, -math.sin(ph)), z - 0.25 * math.cos(ph)]
        win = find_loop_window(pos, root, joints, min_frames=45)
        self.assertEqual(win['end'] - win['start'], period)
        self.assertLess(win['window_seam_m'], 0.01)

    def test_close_loop_matches_boundary_exactly_and_keeps_start(self):
        poses = []
        for i in range(60):
            root = Vector((0.0, i * 0.05, 0.0))
            pelvis = Vector((0.01 * math.sin(i * 0.1), 0.0, 0.02 * math.cos(i * 0.1)))
            rot = Quaternion((1, 0, 0), math.radians(15.0 * math.sin(i * 0.12)))
            poses.append((root, pelvis, {'thigh_l': rot, 'thigh_r': rot.inverted()}))
        contacts = np.zeros((60, 2), dtype=bool)
        closed, c_out, blend = close_loop(poses, contacts, 5, 55, blend_frames=10)
        self.assertEqual(len(closed), 51)
        self.assertEqual(len(c_out), 51)
        self.assertEqual(blend, 10)
        # Start frame is re-zeroed at root and keeps exact pose.
        self.assertAlmostEqual(closed[0][0].length, 0.0, places=6)
        self.assertLess((closed[0][1] - poses[5][1]).length, 1e-6)
        # Final frame matches start frame exactly in pelvis and rotations.
        self.assertLess((closed[-1][1] - closed[0][1]).length, 1e-6)
        for key in ('thigh_l', 'thigh_r'):
            self.assertAlmostEqual(abs(closed[-1][2][key].dot(closed[0][2][key])), 1.0, places=6)
        # Root keeps forward travel smoothly.
        self.assertGreater(closed[-1][0].y, 2.0)


if __name__ == '__main__':
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(LoopingTest)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
