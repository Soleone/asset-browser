"""Bake an original eight-leg proxy, then measure the reimported clips in metres."""
import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector

out = Path(sys.argv[-1])
out.mkdir()
fps = 96
legs = [(side, row) for side in (-1, 1) for row in range(4)]
upper, lower = .46, .65


def phase(i, t):
    side, row = legs[i]
    # Put the seam halfway through double support, away from touchdown.
    return (t + .03 + .5 * ((row + (side > 0)) % 2)) % 1


def solve(t, stride):
    root = Vector((stride * t, 0, .34 + .012 * math.cos(4 * math.pi * t)))
    chains = []
    for i, (side, row) in enumerate(legs):
        # Ground-relative velocity is zero in stance. Quintic swing has
        # zero velocity and acceleration at both ends in world space.
        p = phase(i, t)
        u = max(0, (p - .56) / .44)
        swing = u ** 3 * (10 - 15 * u + 6 * u ** 2)
        lift = .12 * (4 * u * (1 - u)) ** 3 if stride else 0
        hip = root + Vector(((row - 1.5) * .115, side * .12, 0))
        tip = Vector(((row - 1.5) * .39 + stride * (t + .28 - p + swing),
                      side * (.79 if row in (1, 2) else .68), lift))
        direction = tip - hip
        d = direction.length
        angle = math.degrees(math.acos((upper ** 2 + lower ** 2 - d ** 2) / (2 * upper * lower)))
        assert 55 < angle < 135, angle
        axis = direction.normalized()
        pole = Vector((0, 0, 1))
        up = (pole - axis * axis.z).normalized()
        along = (upper ** 2 - lower ** 2 + d ** 2) / (2 * d)
        knee = hip + axis * along + up * math.sqrt(upper ** 2 - along ** 2)
        chains.append((hip, knee, tip))
    return root, chains


def create():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = fps
    bpy.context.scene.frame_start = 1
    bpy.context.scene.frame_end = fps + 1
    bpy.ops.object.armature_add(enter_editmode=True)
    rig = bpy.context.object
    bones = rig.data.edit_bones
    root, chains = solve(0, 0)
    base = bones[0]
    base.name = 'body'
    base.head, base.tail = root, root + Vector((.2, 0, 0))
    for i, (hip, knee, tip) in enumerate(chains):
        parent = base
        for part, a, b in [('upper', hip, knee), ('lower', knee, tip), ('tip', tip, tip + Vector((0, 0, .025)))]:
            bone = bones.new(f'{part}{i}')
            bone.head, bone.tail, bone.parent = a, b, parent
            parent = bone
    bpy.ops.object.mode_set(mode='OBJECT')
    # Rigid sections make the animated asset usable without live IK constraints.
    pieces = []
    for b in rig.data.bones:
        if b.name.startswith('tip'):
            continue
        bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8)
        part = bpy.context.object
        scale = (.16, .29, .125) if b.name == 'body' else (.023, b.length / 2 + .006, .023)
        part.data.transform(b.matrix_local @ Matrix.Translation((0, 0 if b.name == 'body' else b.length / 2, 0))
                            @ Matrix.Diagonal((*scale, 1)))
        part.vertex_groups.new(name=b.name).add(list(range(len(part.data.vertices))), 1, 'REPLACE')
        pieces.append(part)
    for part in pieces:
        part.select_set(True)
    bpy.ops.object.join()
    mesh = bpy.context.object
    mesh.parent = rig
    mesh.modifiers.new('Skin', 'ARMATURE').object = rig
    return rig


def bake(rig, stride):
    previous = {}
    for frame in range(fps + 1):
        root, chains = solve(frame / fps, stride)
        base = rig.pose.bones['body']
        base.location = base.bone.matrix_local.to_3x3().inverted() @ (root - base.bone.head_local)
        base.keyframe_insert('location', frame=frame + 1)
        for i, (hip, knee, tip) in enumerate(chains):
            parent_rotation = Matrix.Identity(3)
            for name, delta in [(f'upper{i}', knee - hip), (f'lower{i}', tip - knee)]:
                bone = rig.pose.bones[name]
                rest = bone.bone.matrix_local.to_3x3()
                rest_link = bone.bone.tail_local - bone.bone.head_local
                rotation = rest_link.rotation_difference(delta).to_matrix()
                local = (rest.inverted() @ parent_rotation.inverted() @ rotation @ rest).to_quaternion()
                if name in previous and local.dot(previous[name]) < 0:
                    local.negate()
                previous[name] = local
                bone.rotation_quaternion = local
                bone.keyframe_insert('rotation_quaternion', frame=frame + 1)
                parent_rotation = rotation
    bpy.context.scene.frame_set(1)


def read_clip(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = fps
    if path.suffix == '.glb':
        bpy.ops.import_scene.gltf(filepath=str(path))
    else:
        bpy.ops.import_scene.fbx(filepath=str(path), anim_offset=0)
    rig, = [o for o in scene.objects if o.type == 'ARMATURE']
    mesh, = [o for o in scene.objects if o.type == 'MESH' and o.find_armature() == rig]
    assert all(v.groups for v in mesh.data.vertices)
    start, end = rig.animation_data.action.frame_range
    assert abs(end - start - fps) < .01, (start, end)
    samples = []
    for frame in range(fps + 1):
        scene.frame_set(round(start) + frame)
        samples.append([[(rig.matrix_world @ rig.pose.bones[f'{part}{i}'].head)[:]
                         for part in ('upper', 'lower', 'tip')] for i in range(8)])
    return np.array(samples)


def measure(points, stride):
    expected = np.array([[list(chain) for chain in solve(f / fps, stride)[1]] for f in range(fps + 1)])
    error = np.linalg.norm(points - expected, axis=-1).max()
    cycle = points.copy()
    cycle[..., 0] -= np.linspace(0, stride, fps + 1)[:, None, None]
    seam = np.linalg.norm(cycle[-1] - cycle[0], axis=-1).max()
    # Second-order one-sided velocity at the same phase on either side.
    velocity = (-3 * cycle[0] + 4 * cycle[1] - cycle[2] - 3 * cycle[-1] + 4 * cycle[-2] - cycle[-3]) * fps / 2
    slip = 0
    assert points[:, :, 2, 2].min() > -.001
    for i in range(8):
        for f in range(fps):
            if not stride or phase(i, f / fps) <= .56 - 1 / fps:
                slip = max(slip, np.linalg.norm(points[f + 1, i, 2] - points[f, i, 2]))
    links = np.diff(points, axis=2)
    axes = links / np.linalg.norm(links, axis=-1, keepdims=True)
    turn = np.degrees(np.arccos(np.clip((axes[1:] * axes[:-1]).sum(-1), -1, 1))).max()
    # Segment samples every <= 7 mm, with a full step margin on capsule clearance.
    samples = points[:, :, :2, None, :] + links[:, :, :, None, :] * np.linspace(0, 1, 101)[None, :, None]
    samples = samples.reshape(fps + 1, 8, -1, 3)
    # Opposite sides stay in separate half-spaces.
    assert np.all(samples[:, :4, :, 1] < -.10) and np.all(samples[:, 4:, :, 1] > .10)
    # Exclude the first 10 cm of each upper link inside its body socket.
    center = points[:, :, 0].mean(1)[:, None, None, :]
    assert np.all(np.linalg.norm((samples[:, :, 22:] - center) / [.34, .21, .175], axis=-1) > 1)
    clearance = min(np.linalg.norm(samples[:, i, :, None] - samples[:, j, None], axis=-1).min()
                    for i in range(8) for j in range(i) if legs[i][0] == legs[j][0])
    stats = dict(target_mm=error * 1000, seam_mm=seam * 1000, velocity_m_s=np.linalg.norm(velocity, axis=-1).max(),
                 stance_step_mm=slip * 1000, turn_deg=turn, min_gap_mm=1000 * (clearance - .046 - .007))
    print(stats, flush=True)
    assert error < .001 and seam < .001 and slip < .001 and turn < 15 and clearance > .053
    assert stats['velocity_m_s'] < .01
    return stats


results = {}
for name, stride in [('idle', 0), ('short', .24), ('long', .40)]:
    rig = create()
    bake(rig, stride)
    bpy.ops.export_scene.gltf(filepath=str(out / f'{name}.glb'), export_format='GLB', export_frame_range=True,
                              export_def_bones=False, export_animation_mode='SCENE')
    bpy.ops.export_scene.fbx(filepath=str(out / f'{name}.fbx'), add_leaf_bones=False, bake_anim_simplify_factor=0,
                             bake_anim_use_all_actions=False, bake_anim_use_nla_strips=False)
    for ext in ('glb', 'fbx'):
        path = out / f'{name}.{ext}'
        points = read_clip(path)
        results[path.name] = measure(points, stride)
        if ext == 'glb':
            np.save(out / f'{name}.npy', points)
(out / 'metrics.json').write_text(json.dumps(results, indent=2) + '\n')
