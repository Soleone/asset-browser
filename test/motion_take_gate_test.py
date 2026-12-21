"""Unit tests for scripts/motion/take_gate.py."""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts/motion'))
from take_gate import evaluate_take

JOINTS = ['Hips', 'Chest', 'Head', 'LeftArm', 'RightArm', 'LeftHand', 'RightHand']


def make_take(frames=30, travel_z=0.0, yaw_deg=0.0, hip_drop=0.0, lh_y=0.9, rh_y=0.9, wobble=0.08):
    idx = {n: i for i, n in enumerate(JOINTS)}
    pos = np.zeros((frames, len(JOINTS), 3), dtype=np.float32)
    root = np.zeros((frames, 3), dtype=np.float32)
    t = np.linspace(0.0, 1.0, frames)
    for i, u in enumerate(t):
        angle = np.radians(yaw_deg * u)
        c, s = np.cos(angle), np.sin(angle)
        root[i] = [0.0, 0.0, travel_z * u]
        drop = hip_drop * np.sin(np.pi * u)
        pos[i, idx['Hips']] = [0.0, 0.95 - drop, travel_z * u]
        pos[i, idx['Chest']] = [0.0, 1.35 - drop, travel_z * u]
        pos[i, idx['Head']] = [0.0, 1.65 - drop, travel_z * u]
        pos[i, idx['LeftArm']] = [0.18 * c, 1.40 - drop, travel_z * u - 0.18 * s]
        pos[i, idx['RightArm']] = [-0.18 * c, 1.40 - drop, travel_z * u + 0.18 * s]
        sway = wobble * np.sin(2 * np.pi * u)
        pos[i, idx['LeftHand']] = [0.22 * c, lh_y - drop + sway, travel_z * u - 0.22 * s]
        pos[i, idx['RightHand']] = [-0.22 * c, rh_y - drop - sway, travel_z * u + 0.22 * s]
    return pos, root


class TakeGateTest(unittest.TestCase):
    def test_catches_low_chest_height_push(self):
        pos, root = make_take(lh_y=0.90, rh_y=0.90)
        res = evaluate_take(pos, root, JOINTS, 'Pushes a heavy crate straight ahead with both palms at chest height')
        self.assertFalse(res['ok'])
        self.assertEqual(len(res['issues']), 2)
        self.assertIn('chest_height (left)', res['issues'][0])

    def test_passes_valid_chest_height_push(self):
        pos, root = make_take(lh_y=1.32, rh_y=1.34)
        res = evaluate_take(pos, root, JOINTS, 'Pushes a heavy crate straight ahead with both palms at chest height')
        self.assertTrue(res['ok'], res['issues'])

    def test_catches_missing_both_hands(self):
        pos, root = make_take(lh_y=1.35, rh_y=0.95)
        res = evaluate_take(pos, root, JOINTS, 'Raises both forearms defensively in front of the face')
        self.assertFalse(res['ok'])
        self.assertTrue(any('face_height (right)' in msg for msg in res['issues']))

    def test_catches_frozen_and_teleport(self):
        pos, root = make_take(wobble=0.0)
        res = evaluate_take(pos, root, JOINTS, 'A standing idle')
        self.assertFalse(res['ok'])
        self.assertTrue(any('frozen' in msg for msg in res['issues']))
        pos[15, JOINTS.index('RightHand'), 1] += 0.6
        res2 = evaluate_take(pos, root, JOINTS, 'A standing idle')
        self.assertTrue(any('teleport' in msg for msg in res2['issues']))

    def test_checks_crouch_turn_and_locomotion(self):
        pos_c, root_c = make_take(hip_drop=0.02, lh_y=0.9, rh_y=0.9)
        res_c = evaluate_take(pos_c, root_c, JOINTS, 'A person crouches down and reaches to the floor to pick up an object')
        self.assertFalse(res_c['ok'])
        self.assertTrue(any('floor_reach' in m for m in res_c['issues']))
        self.assertTrue(any('crouch_depth' in m for m in res_c['issues']))

        pos_t, root_t = make_take(yaw_deg=35.0)
        res_t = evaluate_take(pos_t, root_t, JOINTS, 'A standing person quickly turns 180 degrees around')
        self.assertFalse(res_t['ok'])
        self.assertTrue(any('turn_180' in m for m in res_t['issues']))

        pos_w, root_w = make_take(travel_z=0.05)
        res_w = evaluate_take(pos_w, root_w, JOINTS, 'A tired traveler walks forward slowly')
        self.assertFalse(res_w['ok'])
        self.assertTrue(any('locomotion_travel' in m for m in res_w['issues']))


if __name__ == '__main__':
    unittest.main()
