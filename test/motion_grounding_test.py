"""Run with Blender Python (`blender -b --factory-startup --python-exit-code 1 -P test/motion_grounding_test.py`)."""
import math
import sys
import unittest
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts/motion'))
from grounding import (
    clamp_hands_to_floor,
    evaluated_world_verts,
    ground_feet,
    region_faces,
    resolve_hand_collisions,
    solve_two_bone_elbow,
)


def make_arm_scene(wrist_z, left_foot_z=None, right_foot_z=-0.02):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    arm_data = bpy.data.armatures.new('Rig')
    rig = bpy.data.objects.new('Rig', arm_data)
    bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    pelvis = arm_data.edit_bones.new('pelvis')
    pelvis.head, pelvis.tail = (0, 0, 0.9), (0, 0, 1.0)
    if left_foot_z is None:
        ball = arm_data.edit_bones.new('ball_r')
        ball.head, ball.tail = (0, 0, 0.03), (0, -0.1, 0.03)
        ball.parent = pelvis
    else:
        for side, sx, fz in (('l', 0.1, left_foot_z), ('r', -0.1, right_foot_z)):
            th = arm_data.edit_bones.new(f'thigh_{side}')
            th.head, th.tail = (sx, 0, 0.9), (sx, -0.05, 0.45)
            th.parent = pelvis
            ca = arm_data.edit_bones.new(f'calf_{side}')
            ca.head, ca.tail = (sx, -0.05, 0.45), (sx, 0.0, 0.08 + fz)
            ca.parent = th
            ft = arm_data.edit_bones.new(f'foot_{side}')
            ft.head, ft.tail = (sx, 0.0, 0.08 + fz), (sx, -0.12, fz)
            ft.parent = ca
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

    if left_foot_z is None:
        verts = [
            (-0.1, -0.1, right_foot_z), (0.1, -0.1, right_foot_z),
            (0.1, 0.1, right_foot_z + 0.07), (-0.1, 0.1, right_foot_z + 0.07),
            (-0.05, -0.12, wrist_z - 0.10), (0.05, -0.12, wrist_z - 0.10),
            (0.05, -0.08, wrist_z - 0.02), (-0.05, -0.08, wrist_z - 0.02),
        ]
        faces = [(0, 1, 2, 3), (4, 5, 6, 7)]
        groups = [('ball_r', [0, 1, 2, 3]), ('hand_r', [4, 5, 6, 7])]
    else:
        verts = [
            (0.05, -0.1, left_foot_z), (0.15, -0.1, left_foot_z),
            (0.15, 0.1, left_foot_z + 0.05), (0.05, 0.1, left_foot_z + 0.05),
            (-0.15, -0.1, right_foot_z), (-0.05, -0.1, right_foot_z),
            (-0.05, 0.1, right_foot_z + 0.05), (-0.15, 0.1, right_foot_z + 0.05),
            (-0.05, -0.12, wrist_z - 0.10), (0.05, -0.12, wrist_z - 0.10),
            (0.05, -0.08, wrist_z - 0.02), (-0.05, -0.08, wrist_z - 0.02),
        ]
        faces = [(0, 1, 2, 3), (4, 5, 6, 7), (8, 9, 10, 11)]
        groups = [('foot_l', [0, 1, 2, 3]), ('foot_r', [4, 5, 6, 7]), ('hand_r', [8, 9, 10, 11])]

    me = bpy.data.meshes.new('Body')
    me.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new('Body', me)
    bpy.context.collection.objects.link(obj)
    obj.parent = rig
    mod = obj.modifiers.new('Arm', 'ARMATURE')
    mod.object = rig
    for gname, idxs in groups:
        vg = obj.vertex_groups.new(name=gname)
        vg.add(idxs, 1.0, 'REPLACE')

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


def make_collision_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    arm_data = bpy.data.armatures.new('Rig')
    rig = bpy.data.objects.new('Rig', arm_data)
    bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    sp = arm_data.edit_bones.new('spine_03')
    sp.head, sp.tail = (0, 0, 1.3), (0, 0, 1.5)
    hd = arm_data.edit_bones.new('head')
    hd.head, hd.tail = (0, 0, 1.55), (0, 0, 1.75)
    hd.parent = sp
    ua = arm_data.edit_bones.new('upperarm_l')
    ua.head, ua.tail = (0.18, 0, 1.45), (0.20, -0.05, 1.25)
    ua.parent = sp
    la = arm_data.edit_bones.new('lowerarm_l')
    la.head, la.tail = (0.20, -0.05, 1.25), (0.06, 0.0, 1.60)
    la.parent = ua
    ha = arm_data.edit_bones.new('hand_l')
    ha.head, ha.tail = (0.06, 0.0, 1.60), (0.06, 0.0, 1.70)
    ha.parent = la
    bpy.ops.object.mode_set(mode='OBJECT')

    # Head box centered at (0,0,1.62) spanning X in [-0.09, 0.09], Y in [-0.09, 0.09], Z in [1.53, 1.71]
    def box_verts(cx, cy, cz, rx, ry, rz):
        return [
            (cx - rx, cy - ry, cz - rz), (cx + rx, cy - ry, cz - rz),
            (cx + rx, cy + ry, cz - rz), (cx - rx, cy + ry, cz - rz),
            (cx - rx, cy - ry, cz + rz), (cx + rx, cy - ry, cz + rz),
            (cx + rx, cy + ry, cz + rz), (cx - rx, cy + ry, cz + rz),
        ]

    def box_tris(offset):
        o = offset
        quads = [
            (0, 1, 2, 3), (4, 7, 6, 5), (0, 4, 5, 1),
            (2, 6, 7, 3), (1, 5, 6, 2), (0, 3, 7, 4),
        ]
        tris = []
        for a, b, c, d in quads:
            tris.append((o + a, o + b, o + c))
            tris.append((o + a, o + c, o + d))
        return tris

    verts = box_verts(0, 0, 1.62, 0.09, 0.09, 0.09) + box_verts(0.06, 0, 1.62, 0.05, 0.05, 0.05)
    tris = box_tris(0) + box_tris(8)
    me = bpy.data.meshes.new('Body')
    me.from_pydata(verts, [], tris)
    obj = bpy.data.objects.new('Body', me)
    bpy.context.collection.objects.link(obj)
    obj.parent = rig
    mod = obj.modifiers.new('Arm', 'ARMATURE')
    mod.object = rig
    vg_head = obj.vertex_groups.new(name='head')
    vg_head.add(list(range(8)), 1.0, 'REPLACE')
    vg_hand = obj.vertex_groups.new(name='hand_l')
    vg_hand.add(list(range(8, 16)), 1.0, 'REPLACE')

    rig.animation_data_create()
    act = bpy.data.actions.new('Test')
    rig.animation_data.action = act
    for b in rig.pose.bones:
        b.rotation_mode = 'QUATERNION'
        b.keyframe_insert('rotation_quaternion', frame=1)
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
        # Frame 2 is above ground; frame 1 dips by -2 cm (no leg bones -> pelvis lift fallback).
        bpy.context.scene.frame_set(2)
        rig.pose.bones['pelvis'].location = (0, 0.05, 0)
        rig.pose.bones['pelvis'].keyframe_insert('location', frame=2)
        res = ground_feet(rig, obj, 1, 2)
        self.assertEqual(len(res['pelvis']), 1)
        self.assertEqual(res['pelvis'][0][0], 1)
        self.assertAlmostEqual(res['pelvis'][0][1], 0.02, places=5)
        bpy.context.scene.frame_set(1)
        self.assertAlmostEqual(float(evaluated_world_verts(obj)[:4, 2].min()), 0.0, places=5)
        bpy.context.scene.frame_set(2)
        self.assertAlmostEqual(float(evaluated_world_verts(obj)[:4, 2].min()), 0.03, places=5)

    def test_ground_feet_per_foot_ik_keeps_planted_foot_down(self):
        rig, obj = make_arm_scene(wrist_z=0.30, left_foot_z=0.0, right_foot_z=-0.02)
        bpy.context.scene.frame_set(1)
        pelvis_before = (rig.matrix_world @ rig.pose.bones['pelvis'].head).z
        res = ground_feet(rig, obj, 1, 1)
        self.assertEqual(len(res['pelvis']), 0)
        self.assertEqual(len(res['l']), 0)
        self.assertEqual(len(res['r']), 1)
        bpy.context.scene.frame_set(1)
        verts = evaluated_world_verts(obj)
        pelvis_after = (rig.matrix_world @ rig.pose.bones['pelvis'].head).z
        self.assertAlmostEqual(pelvis_after, pelvis_before, places=4)
        self.assertAlmostEqual(float(verts[:4, 2].min()), 0.0, places=4)
        self.assertGreaterEqual(float(verts[4:8, 2].min()), -1e-4)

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

    def test_resolve_hand_collisions_swings_arm_out_of_head(self):
        rig, obj = make_collision_scene()
        body_f = region_faces(obj, ('head',))
        hand_f = {'l': region_faces(obj, ('hand',), suffix='_l'), 'r': []}
        res = resolve_hand_collisions(rig, obj, 1, 1, body_f, hand_f)
        self.assertEqual(len(res['l']), 1)
        self.assertTrue(res['l'][0][2])
        self.assertGreater(res['l'][0][1], 0.0)
        # Verify post-swing hand cleared the head box (X > 0.09).
        bpy.context.scene.frame_set(1)
        hand_min_x = float(evaluated_world_verts(obj)[8:, 0].min())
        self.assertGreater(hand_min_x, 0.09)


if __name__ == '__main__':
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(GroundingTest)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
