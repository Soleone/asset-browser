"""Run with Blender Python (`blender -b --factory-startup --python-exit-code 1 -P test/motion_gesture_control_test.py`)."""
import math
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

from mathutils import Euler, Matrix, Quaternion, Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts/motion'))
from gesture_control import UP, clear_off_hand, damp_roll, limit_clavicle, quiet_turn, resolve_controls


def make_bone(name, head, parent=None, rot=None):
    mat = (rot or Quaternion()).to_matrix().to_4x4()
    mat.translation = Vector(head)
    return SimpleNamespace(name=name, head_local=Vector(head), matrix_local=mat, parent=parent)


def make_rig_bones():
    pelvis = make_bone('pelvis', (0, 0, 0.95))
    s1 = make_bone('spine_01', (0, 0, 1.05), pelvis)
    s2 = make_bone('spine_02', (0, 0, 1.18), s1)
    s3 = make_bone('spine_03', (0, 0, 1.32), s2)
    neck = make_bone('neck_01', (0, 0, 1.46), s3)
    # Clavicles slope slightly downward (-8.78 deg), matching full Manny A-pose rest.
    dz = -0.15 * math.tan(math.radians(8.78))
    cl_l = make_bone('clavicle_l', (0.04, 0, 1.41), s3)
    cl_r = make_bone('clavicle_r', (-0.04, 0, 1.41), s3)
    ua_l = make_bone('upperarm_l', (0.19, 0, 1.41 + dz), cl_l)
    ua_r = make_bone('upperarm_r', (-0.19, 0, 1.41 + dz), cl_r)
    for b, p in ((s1, pelvis), (s2, s1), (s3, s2), (neck, s3), (cl_l, s3), (cl_r, s3), (ua_l, cl_l), (ua_r, cl_r)):
        chain = []
        cur = p
        while cur is not None:
            chain.append(cur)
            cur = cur.parent
        b.parent_recursive = chain
    pelvis.parent_recursive = []
    bones = {b.name: b for b in (pelvis, s1, s2, s3, neck, cl_l, cl_r, ua_l, ua_r)}
    return bones


def world_deltas(bones, rotations):
    out = {}
    for key in ('pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'clavicle_l', 'clavicle_r'):
        bone = bones[key]
        bind = bone.matrix_local.to_quaternion()
        rel = bind @ rotations[key] @ bind.inverted()
        out[key] = out[bone.parent.name] @ rel if bone.parent else rel
    return out


class GestureControlTest(unittest.TestCase):
    def _make_pitched_yawed_poses(self, bones, pitch_deg=20.0, yaw_deg=-60.0):
        # Frame 0 upright/forward; frame 1 pitched forward (-Y) and yawed around world Z.
        def pose_rot(pitch, yaw):
            r = {k: Quaternion() for k in bones}
            q = Euler((math.radians(pitch), 0, 0), 'XYZ').to_quaternion() @ Quaternion(UP, math.radians(yaw))
            r['spine_01'] = q
            return (Vector(), Vector(), r)

        return [pose_rot(0, 0), pose_rot(pitch_deg, yaw_deg)]

    def test_quiet_turn_local_preserves_pitch_without_lateral_roll(self):
        bones = make_rig_bones()
        poses_world = self._make_pitched_yawed_poses(bones)
        poses_local = [(r.copy(), s.copy(), {k: q.copy() for k, q in d.items()}) for r, s, d in poses_world]

        quiet_turn(bones, poses_world, 0.75, axis='world')
        quiet_turn(bones, poses_local, 0.75, axis='local')

        w_up = world_deltas(bones, poses_world[1][2])['spine_03'] @ UP
        l_up = world_deltas(bones, poses_local[1][2])['spine_03'] @ UP

        roll_w = math.degrees(math.atan2(-w_up.x, w_up.z))
        roll_l = math.degrees(math.atan2(-l_up.x, l_up.z))
        pitch_l = math.degrees(math.atan2(-l_up.y, l_up.z))

        self.assertGreater(abs(roll_w), 12.0, f'world axis must reproduce legacy pitch-to-roll coupling, got {roll_w:.2f}')
        self.assertAlmostEqual(roll_l, 0.0, places=3)
        self.assertAlmostEqual(pitch_l, 20.0, places=3)

    def test_damp_roll_reduces_lateral_tilt_preserves_pitch_and_validates(self):
        bones = make_rig_bones()
        head = make_bone('head', (0, 0, 1.6), bones['neck_01'])
        head.parent_recursive = [bones['neck_01'], *bones['neck_01'].parent_recursive]
        bones['head'] = head

        def make_poses():
            rots = {k: Quaternion() for k in bones}
            rots['spine_01'] = Euler((math.radians(10), math.radians(12), 0), 'XYZ').to_quaternion()
            rots['spine_02'] = Euler((0, math.radians(-6), 0), 'XYZ').to_quaternion()
            rots['head'] = Euler((math.radians(5), math.radians(-14), 0), 'XYZ').to_quaternion()
            return [(Vector(), Vector(), rots)]

        def world_up(rots, key):
            q = Quaternion()
            for b in reversed(bones[key].parent_recursive):
                q = q @ rots[b.name]
            return (q @ rots[key]) @ UP

        before_rots = make_poses()[0][2]
        before_sp1 = world_up(before_rots, 'spine_01')
        before_hd = world_up(before_rots, 'head')

        zero_poses = make_poses()
        damp_roll(bones, zero_poses, 0.0)
        self.assertLess((world_up(zero_poses[0][2], 'head') - before_hd).length, 1e-6)

        half_poses = make_poses()
        damp_roll(bones, half_poses, 0.5)
        half_sp1 = world_up(half_poses[0][2], 'spine_01')
        half_hd = world_up(half_poses[0][2], 'head')
        self.assertAlmostEqual(half_sp1.y, before_sp1.y, places=5)
        self.assertAlmostEqual(
            math.atan2(half_sp1.x, half_sp1.z),
            0.5 * math.atan2(before_sp1.x, before_sp1.z),
            places=4,
        )
        self.assertAlmostEqual(half_hd.y, before_hd.y, places=5)
        self.assertAlmostEqual(
            math.atan2(half_hd.x, half_hd.z),
            0.5 * math.atan2(before_hd.x, before_hd.z),
            places=4,
        )

        full_poses = make_poses()
        damp_roll(bones, full_poses, 1.0)
        for key in ('spine_01', 'spine_02', 'spine_03', 'neck_01', 'head'):
            u = world_up(full_poses[0][2], key)
            self.assertAlmostEqual(u.x, 0.0, places=5)

        with self.assertRaises(ValueError):
            damp_roll(bones, make_poses(), -0.1)
        with self.assertRaises(ValueError):
            damp_roll(bones, make_poses(), 1.1)

    def test_quiet_turn_validation_and_zero_strength(self):
        bones = make_rig_bones()
        poses = self._make_pitched_yawed_poses(bones)
        orig = {k: q.copy() for k, q in poses[1][2].items()}
        quiet_turn(bones, poses, 0.0, axis='local')
        for k, q in orig.items():
            self.assertAlmostEqual(abs(q.dot(poses[1][2][k])), 1.0, places=6)
        with self.assertRaises(ValueError):
            quiet_turn(bones, poses, 0.5, axis='bogus')
        with self.assertRaises(ValueError):
            quiet_turn(bones, poses, 1.5, axis='local')

    def test_limit_clavicle_soft_caps_elevation_preserves_depression_and_azimuth(self):
        bones = make_rig_bones()
        rest_vec = bones['upperarm_r'].head_local - bones['clavicle_r'].head_local
        rest_elev = math.atan2(rest_vec.z, math.hypot(rest_vec.x, rest_vec.y))

        def pose_with(elev_deg, yaw_deg=0.0):
            r = {k: Quaternion() for k in bones}
            q = Quaternion(UP, math.radians(yaw_deg)) @ Quaternion(Vector((0, 1, 0)), math.radians(elev_deg))
            r['clavicle_r'] = q
            return (Vector(), Vector(), r)

        poses = [pose_with(30.0, yaw_deg=12.0), pose_with(-10.0, yaw_deg=8.0), pose_with(0.0)]
        before_neg = poses[1][2]['clavicle_r'].copy()
        before_az = math.atan2((poses[0][2]['clavicle_r'] @ rest_vec).y, (poses[0][2]['clavicle_r'] @ rest_vec).x)

        limit_clavicle(bones, poses, 'r', 14.0)

        capped_vec = poses[0][2]['clavicle_r'] @ rest_vec
        capped_elev = math.degrees(math.atan2(capped_vec.z, math.hypot(capped_vec.x, capped_vec.y)) - rest_elev)
        after_az = math.atan2(capped_vec.y, capped_vec.x)
        expected = 14.0 * math.tanh(30.0 / 14.0)

        self.assertAlmostEqual(capped_elev, expected, places=2)
        self.assertLess(capped_elev, 14.0)
        self.assertAlmostEqual(after_az, before_az, places=4)
        self.assertAlmostEqual(abs(before_neg.dot(poses[1][2]['clavicle_r'])), 1.0, places=6)

        with self.assertRaises(ValueError):
            limit_clavicle(bones, poses, 'r', 0.0)

    def test_clear_off_hand_swings_non_acting_arm_outward_only(self):
        bones = make_rig_bones()
        for act_side, other, sign in (('r', 'l', 1.0), ('l', 'r', -1.0)):
            r = {k: Quaternion() for k in bones}
            poses = [(Vector(), Vector(), r)]
            clear_off_hand(bones, poses, act_side, 8.0)
            down = Vector((0, 0, -1))
            moved = poses[0][2][f'upperarm_{other}'] @ down
            self.assertGreater(moved.x * sign, 0.13, f'{other} arm should swing outward')
            self.assertAlmostEqual(moved.y, 0.0, places=5)
            # Acting arm and torso remain untouched.
            self.assertAlmostEqual(abs(poses[0][2][f'upperarm_{act_side}'].dot(Quaternion())), 1.0, places=6)
            self.assertAlmostEqual(abs(poses[0][2]['spine_03'].dot(Quaternion())), 1.0, places=6)
        poses0 = [(Vector(), Vector(), {k: Quaternion() for k in bones})]
        clear_off_hand(bones, poses0, 'r', 0.0)
        self.assertAlmostEqual(abs(poses0[0][2]['upperarm_l'].dot(Quaternion())), 1.0, places=6)
        with self.assertRaises(ValueError):
            clear_off_hand(bones, poses0, 'r', 35.0)
        with self.assertRaises(ValueError):
            clear_off_hand(bones, poses0, 'r', -1.0)

    def test_resolve_controls_defaults_overhead_gate_overrides_and_legacy(self):
        chest_path = [(0.8, -0.2), (0.8, 0.13), (0.65, 0.06)]
        overhead_path = [(0.8, 0.1), (0.7, 0.05), (0.4, -0.45)]

        self.assertEqual(resolve_controls({}, chest_path), {
            'quietTurnAxis': 'local',
            'rollDamp': 0.75,
            'clavicleMaxElev': 14,
            'offHandClear': 8,
        })
        self.assertEqual(resolve_controls({}, overhead_path), {
            'quietTurnAxis': 'local',
            'rollDamp': 0.75,
            'clavicleMaxElev': None,
            'offHandClear': 8,
        })
        self.assertEqual(resolve_controls({'profile': 'legacy'}, chest_path), {
            'quietTurnAxis': 'world',
            'rollDamp': 0,
            'clavicleMaxElev': None,
            'offHandClear': 0,
        })
        self.assertEqual(resolve_controls({
            'quietTurnAxis': 'world',
            'rollDamp': 0,
            'clavicleMaxElev': None,
            'offHandClear': 0,
        }, chest_path), {
            'quietTurnAxis': 'world',
            'rollDamp': 0,
            'clavicleMaxElev': None,
            'offHandClear': 0,
        })
        self.assertEqual(resolve_controls({'profile': 'legacy', 'rollDamp': 0.5}, chest_path)['rollDamp'], 0.5)
        self.assertEqual(resolve_controls({'clavicleMaxElev': 18}, overhead_path)['clavicleMaxElev'], 18)
        with self.assertRaises(ValueError):
            resolve_controls({'profile': 'unknown'}, chest_path)


if __name__ == '__main__':
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(GestureControlTest)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
