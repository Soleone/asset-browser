"""Run with Blender Python (`blender -b --factory-startup --python-exit-code 1 -P test/motion_grounding_test.py`)."""
import math
import sys
import unittest
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts/motion'))
from grounding import clamp_hands_to_floor, evaluated_world_verts, ground_feet, solve_two_bone_elbow


def make_arm_scene(wrist_z):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    arm_data = bpy.data.armatures.new('Rig')
    rig = bpy.data.objects.new('Rig', arm_data)
    bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    pelvis = arm_data.edit_bones.new('pelvis')
    pelvis.head, pelvis.tail = (0, 0, 0.9), (0, 0, 1.0)
    ball = arm_data.edit_bones.new('ball_r')
    ball.head, ball.tail = (0, 0, 0.03), (0, -0.1, 0.03)
    ball.parent = pelvis
    ua = arm_data.edit_bones.new('upperarm_r')
    ua.head, ua.tail = (0, 0, 0.70), (0, -0.18, 0.42)
    ua.parent = pelvis
    la = arm_data.edit_bones.new('lowerarm_r')
    la.head, la.tail = (0, -0.18, 0.42), (0, -0.10, wrist_z)
    la.parent = ua
    ha = arm_data.edit_bones.new('hand_r')
    ha.head, ha.tail = (0, -0.10, wrist_z), (0, -0.10, wrist_z - 0.12)
    ha.parent = la
    bpy.ops.object.mode_set(mode='OBJECT')

    # Mesh with one dipping foot quad and one dipping hand quad.
    verts = [
        (-0.1, -0.1, -0.02), (0.1, -0.1, -0.02), (0.1, 0.1, 0.05), (-0.1, 0.1, 0.05),
        (-0.05, -0.12, wrist_z - 0.10), (0.05, -0.12, wrist_z - 0.10),
        (0.05, -0.08, wrist_z - 0.02), (-0.05, -0.08, wrist_z - 0.02),
    ]
    me = bpy.data.meshes.new('Body')
    me.from_pydata(verts, [], [(0, 1, 2, 3), (4, 5, 6, 7)])
    obj = bpy.data.objects.new('Body', me)
    bpy.context.collection.objects.link(obj)
    obj.parent = rig
    mod = obj.modifiers.new('Arm', 'ARMATURE')
    mod.object = rig
    vg_foot = obj.vertex_groups.new(name='ball_r')
    vg_foot.add([0, 1, 2, 3], 1.0, 'REPLACE')
    vg_hand = obj.vertex_groups.new(name='hand_r')
    vg_hand.add([4, 5, 6, 7], 1.0, 'REPLACE')

    rig.animation_data_create()
    act = bpy.data.actions.new('Test')
    rig.animation_data.action = act
    for b in rig.pose.bones:
        b.rotation_mode = 'QUATERNION'
        b.keyframe_insert('location', frame=1)
        b.keyframe_insert('rotation_quaternion', frame=1)
        b.keyframe_insert('location', frame=2)
        b.keyframe_insert('rotation_quaternion', frame=2)
    return rig, obj


class GroundingTest(unittest.TestCase):
    def test_solve_two_bone_elbow_preserves_lengths_and_plane(self):
        shoulder = Vector((0, 0, 1.0))
        elbow = Vector((0, -0.2, 0.7))
        wrist = Vector((0, -0.1, 0.4))
        a = (elbow - shoulder).length
        b = (wrist - elbow).length
        target = wrist + Vector((0, 0, 0.08))
        new_e, new_w = solve_two_bone_elbow(shoulder, elbow, target, a, b)
        self.assertAlmostEqual((new_e - shoulder).length, a, places=5)
        self.assertAlmostEqual((new_w - new_e).length, b, places=5)
        self.assertLess((new_w - target).length, 1e-4)
        self.assertAlmostEqual(new_e.x, 0.0, places=5)
        self.assertLess(new_e.y, shoulder.y)

        # Unreachable target clamps cleanly without NaN.
        far_e, far_w = solve_two_bone_elbow(shoulder, elbow, shoulder + Vector((0, 0, 5.0)), a, b)
        self.assertTrue(all(math.isfinite(c) for c in (*far_e, *far_w)))
        self.assertAlmostEqual((far_e - shoulder).length, a, places=4)
        self.assertAlmostEqual((far_w - far_e).length, b, places=4)

    def test_ground_feet_lifts_only_dipping_frames(self):
        rig, obj = make_arm_scene(wrist_z=0.30)
        # Frame 2 is above ground; frame 1 dips by -2 cm.
        bpy.context.scene.frame_set(2)
        rig.pose.bones['pelvis'].location = (0, 0.05, 0)
        rig.pose.bones['pelvis'].keyframe_insert('location', frame=2)
        lifted = ground_feet(rig, obj, 1, 2)
        self.assertEqual(len(lifted), 1)
        self.assertEqual(lifted[0][0], 1)
        self.assertAlmostEqual(lifted[0][1], 0.02, places=5)
        bpy.context.scene.frame_set(1)
        self.assertAlmostEqual(float(evaluated_world_verts(obj)[:4, 2].min()), 0.0, places=5)
        bpy.context.scene.frame_set(2)
        self.assertAlmostEqual(float(evaluated_world_verts(obj)[:4, 2].min()), 0.03, places=5)

    def test_clamp_hands_to_floor_lifts_hand_and_preserves_orientation(self):
        rig, obj = make_arm_scene(wrist_z=0.05)
        bpy.context.scene.frame_set(1)
        before_hand_rot = (rig.matrix_world.to_quaternion() @ rig.pose.bones['hand_r'].matrix.to_quaternion()).copy()
        before_min_z = float(evaluated_world_verts(obj)[4:, 2].min())
        self.assertAlmostEqual(before_min_z, -0.05, places=5)
        res = clamp_hands_to_floor(rig, obj, 1, 1)
        self.assertEqual(len(res['r']), 1)
        self.assertEqual(len(res['l']), 0)
        bpy.context.scene.frame_set(1)
        after_min_z = float(evaluated_world_verts(obj)[4:, 2].min())
        after_hand_rot = (rig.matrix_world.to_quaternion() @ rig.pose.bones['hand_r'].matrix.to_quaternion()).copy()
        self.assertGreaterEqual(after_min_z, -1e-4)
        self.assertAlmostEqual(abs(before_hand_rot.dot(after_hand_rot)), 1.0, places=4)


if __name__ == '__main__':
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(GroundingTest)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
