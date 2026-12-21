"""M15: gate a two-hand strike before testing arm reach and mesh collisions on Manny."""
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

out = Path(sys.argv[-1])
out.mkdir()
fps = 60
# Frame, rear grip forward and up (m), shaft angle above horizontal (degrees).
# Last downswing segment crosses a waist-high target with a nonzero velocity.
keys = [(0, .26, 1.18, 46), (15, .25, 1.12, 38), (51, .30, 1.82, 113),
        (58, .30, 1.82, 113), (76, .28, 1.14, 0), (81, .28, 1.14, 0),
        (96, .29, 1.21, 12), (132, .26, 1.18, 46)]
impact = 76


def strike(frame):
    for a, b in zip(keys, keys[1:]):
        if frame <= b[0]:
            t = (frame - a[0]) / (b[0] - a[0])
            u = t*t if b[0] == impact else t*t*(3 - 2*t)
            f, z, angle = [x + (y-x)*u for x, y in zip(a[1:], b[1:])]
            r = math.radians(angle)
            axis = Vector((0, -math.cos(r), math.sin(r)))
            rear = Vector((0, -f, z))
            return rear, rear + .18*axis, rear + .63*axis, rear - .04*axis


path = [strike(i) for i in range(keys[-1][0] + 1)]
target = Vector((0, -.91, 1.14))
metrics = dict(peak_grips_m=[max(p[j].z for p in path) for j in (0, 1)],
               grip_error_mm=max(abs((a-b).length - .18) for a, b, *_ in path)*1000,
               impact_error_mm=(path[impact][2] - target).length*1000,
               downward_m_s=(path[impact-1][2].z - path[impact][2].z)*fps)
assert min(metrics['peak_grips_m']) > 1.79 and metrics['grip_error_mm'] < .01
assert metrics['impact_error_mm'] < 1 and metrics['downward_m_s'] > 3
assert all(p[2].z > target.z for p in path[:impact])
(out / 'source.json').write_text(json.dumps(dict(metrics=metrics, path=[[v[:] for v in p] for p in path])))

# Fixed torso isolates reach. The middle knuckle is a grip proxy, not finger closure.
rig = bpy.data.objects['SKM_Manny']
mesh, = [o for o in bpy.context.scene.objects if o.type == 'MESH' and o.find_armature() == rig]
rig.animation_data_clear()
for bone in rig.pose.bones:
    bone.matrix_basis.identity()
bpy.context.view_layer.update()


def arm(side, grip):
    upper, lower, hand, finger = [rig.pose.bones[f'{part}_{side}'] for part in ('upperarm', 'lowerarm', 'hand', 'middle_01')]
    delta = grip - upper.head
    d = delta.length
    a = (lower.head - upper.head).length
    b = (hand.head - lower.head).length + (finger.head - hand.head).length
    assert abs(a-b) < d < a+b, (side, grip, d, a+b)
    forward = delta.normalized()
    pole = Vector((1 if side == 'l' else -1, .25, -.6))
    outward = (pole - forward * pole.dot(forward)).normalized()
    x = (a*a - b*b + d*d) / (2*d)
    elbow = upper.head + forward*x + outward*math.sqrt(a*a - x*x)
    for bone, child, goal in ((upper, lower, elbow), (lower, hand, grip), (hand, finger, grip)):
        basis = bone.bone.matrix_local
        rotation = (child.bone.head_local - bone.bone.head_local).rotation_difference(goal - bone.head)
        matrix = rotation.to_matrix().to_4x4() @ basis
        matrix.translation = bone.head
        bone.matrix = matrix
        bpy.context.view_layer.update()
    return (finger.head - grip).length * 1000


groups = [mesh.vertex_groups[max(v.groups, key=lambda g:g.weight).group].name for v in mesh.data.vertices]


def region(prefixes, suffix=''):
    ids = {i for i, g in enumerate(groups) if g.startswith(prefixes) and g.endswith(suffix)}
    faces = [p.vertices[:] for p in mesh.data.polygons if all(i in ids for i in p.vertices)]
    assert faces
    return faces


body = region(('head', 'neck', 'spine', 'pelvis', 'thigh', 'calf'))
arms = [region(('lowerarm', 'hand', 'index', 'middle', 'ring', 'thumb', 'pinky'), side) for side in ('_l', '_r')]
contacts = {'arm_body': [], 'arm_arm': [], 'weapon_body': []}
worst = 0
clearance = 10
previous = {}
peak_step = 0
for i, (rear, front, head, butt) in enumerate(path):
    worst = max(worst, arm('r', rear), arm('l', front))
    for part in ('upperarm', 'lowerarm', 'hand'):
        for side in ('l', 'r'):
            name = f'{part}_{side}'
            q = rig.pose.bones[name].matrix.to_quaternion()
            if name in previous:
                step = math.degrees(previous[name].rotation_difference(q).angle)
                peak_step = max(peak_step, min(step, 360-step))
            previous[name] = q
    obj = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
    vertices = [v.co[:] for v in obj.data.vertices]
    torso, left, right = [BVHTree.FromPolygons(vertices, faces, all_triangles=True) for faces in (body, *arms)]
    if left.overlap(torso) or right.overlap(torso):
        contacts['arm_body'].append(i)
    if left.overlap(right):
        contacts['arm_arm'].append(i)
    # Conservative handle sampling at <10 mm intervals and a 105 mm head sphere.
    gap = min(torso.find_nearest(butt.lerp(head, j/80))[3] - .025 for j in range(81))
    gap = min(gap, torso.find_nearest(head)[3] - .105)
    clearance = min(clearance, gap)
    if gap < 0:
        contacts['weapon_body'].append(i)
metrics.update(proxy_error_mm=worst, clearance_mm=clearance*1000, collisions=contacts, peak_arm_step_deg=peak_step)
print(metrics)
(out / 'metrics.json').write_text(json.dumps(metrics, indent=2))
assert worst < 1 and not any(contacts.values())
