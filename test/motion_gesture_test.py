"""Run with the local Kimodo Python (NumPy), no model or Blender required."""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts/motion'))
from gesture_score import FINGERS, FORWARD, UP, measure, score, spans


def reference(side):
    # Nine frames of palm-down pointing, then nine of an upright outward palm.
    axis = np.repeat([FORWARD, UP], 9, axis=0) * .08
    hand = np.zeros_like(axis)
    tracks = {'hand': hand, 'upperarm': hand - FORWARD * .5, 'lowerarm': hand - FORWARD * .25}
    for i, finger in enumerate(FINGERS):
        a = axis + np.array([(.03 - .02 * i) * (1 if side == 'r' else -1), 0, 0])
        b = a + axis / 2
        c = b + axis / 3
        if i:
            c[:9] = b[:9] - UP * .025
        for n, joint in enumerate((a, b, c), 1):
            tracks[f'{finger}_0{n}'] = joint
    return {f'{k}_{side}': v for k, v in tracks.items()}


class GestureTest(unittest.TestCase):
    def test_mirrored_poses(self):
        for side in ('l', 'r'):
            m = measure(reference(side), side)
            np.testing.assert_allclose(m['palm'], [90] * 9 + [0] * 9, atol=1e-5)
            result = score(m)
            self.assertEqual(result['point'], [[0, 8]])
            self.assertEqual(result['stop'], [[9, 17]])
            self.assertTrue(result['ordered_pose_proxy'])
            self.assertFalse(score({k: v[..., ::-1] for k, v in m.items()})['ordered_pose_proxy'])

    def test_fist_requires_all_four_curls_after_stop(self):
        m = measure(reference('l'), 'l')
        reversed_pose = {k: v[..., ::-1].copy() for k, v in m.items()}
        self.assertFalse(score(reversed_pose)['stop_then_fist'])
        reversed_pose['curl'][0, 9:] = 88
        self.assertTrue(score(reversed_pose)['stop_then_fist'])

    def test_rigid_hand_is_not_pointing(self):
        m = measure(reference('r'), 'r')
        m['curl'][:] = 0
        self.assertTrue(score(m)['aim_only'])
        self.assertFalse(score(m)['point'])

    def test_interrupted_hold(self):
        self.assertEqual(spans([True] * 8 + [False] + [True] * 8), [])

    def test_missing_palm_axis(self):
        tracks = reference('l')
        tracks['index_01_l'] = tracks['pinky_01_l']
        with self.assertRaises(ValueError):
            measure(tracks, 'l')


if __name__ == '__main__':
    unittest.main()
