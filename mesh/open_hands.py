"""Opens the mannequin's hands. In its bind pose the fingers curl and hide each other from the front, so every character
drawn over it got mittens."""
import math

import bpy
from mathutils import Matrix, Quaternion

FINGERS = {"index": -14, "middle": -3, "ring": 8, "pinky": 20}  # degrees apart, seen from the back of the hand
ROLL = 55  # toward the back of the hand facing the viewer


def open_hands(armature):
    world = armature.matrix_world

    def head(name):
        return world @ armature.pose.bones[name].head

    def turn(name, rotation):
        bone, pivot = armature.pose.bones[name], head(name)
        bone.matrix = world.inverted() @ Matrix.Translation(pivot) @ rotation.to_matrix().to_4x4() @ Matrix.Translation(-pivot) @ world @ bone.matrix
        bpy.context.view_layer.update()

    for side, sign in (("l", 1), ("r", -1)):
        arm = (head(f"hand_{side}") - head(f"lowerarm_{side}")).normalized()
        # A forearm turns along its length, not at the wrist. Twist bone 1 is the one next to the hand.
        for bone, share in (("lowerarm_twist_02", 1 / 3), ("lowerarm_twist_01", 2 / 3), ("hand", 1)):
            turn(f"{bone}_{side}", Quaternion(arm, math.radians(ROLL * sign * share)))
        forward = (head(f"middle_01_{side}") - head(f"hand_{side}")).normalized()
        across = head(f"pinky_01_{side}") - head(f"index_01_{side}")
        across = (across - across.project(forward)).normalized()
        for finger, angle in FINGERS.items():
            aim = Quaternion(across.cross(forward), math.radians(-angle)) @ forward
            joints = [f"{finger}_0{i}_{side}" for i in (1, 2, 3)]
            for bone, tip in zip(joints, joints[1:]):
                turn(bone, (head(tip) - head(bone)).rotation_difference(aim))
            # The last bone has no joint after it; it goes on as straight as the one before.
            turn(joints[2], (armature.pose.bones[joints[2]].matrix.to_quaternion()).rotation_difference(armature.pose.bones[joints[1]].matrix.to_quaternion()))
