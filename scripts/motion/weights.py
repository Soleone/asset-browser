"""Compare skin weights on one indexed quadruped and one fixed walk in Blender."""
import json
import sys
from pathlib import Path

import bpy
import numpy as np

source, out, *blind = map(Path, sys.argv[sys.argv.index('--') + 1:])
out.mkdir()
frames = range(18 if blind else 31)


def objects():
    rig, = [o for o in bpy.context.scene.objects if o.type == 'ARMATURE']
    body, = [o for o in bpy.context.scene.objects if o.type == 'MESH' and o.find_armature() == rig]
    return rig, body


def points(obj):
    return np.array([(obj.matrix_world @ v.co)[:] for v in obj.data.vertices])


def check_rest(rig, body):
    assert [(b.name, b.parent and b.parent.name) for b in rig.data.bones] == hierarchy
    np.testing.assert_allclose([rig.matrix_world @ b.matrix_local for b in rig.data.bones], binds, atol=1e-5, rtol=0)
    np.testing.assert_allclose(points(body), rest, atol=1e-5, rtol=0)
    np.testing.assert_array_equal([p.vertices[:] for p in body.data.polygons], faces)


def sample():
    rig, body = objects()
    assert tuple(rig.animation_data.action.frame_range) == (0, frames[-1])
    check_rest(rig, body)
    poses, surface = [], []
    for frame in frames:
        bpy.context.scene.frame_set(frame)
        poses.append(np.array([rig.matrix_world @ b.matrix for b in rig.pose.bones]))
        surface.append(points(body.evaluated_get(bpy.context.evaluated_depsgraph_get())))
    return np.array(poses), np.array(surface)


def lengths(surface):
    return np.linalg.norm(surface[:, edges[:, 0]] - surface[:, edges[:, 1]], axis=2)


def score(surface):
    delta = surface - reference
    errors = np.linalg.norm(delta, axis=2) / size
    drift = []
    for paw in paws:
        height = reference[:, paw, 2].mean(axis=1)
        contact = height <= height.min() + .02
        drift.extend(np.linalg.norm(delta[:, paw, :2].mean(axis=1)[contact], axis=1))
    stretch = lengths(surface) > np.maximum(base_lengths + .02, base_lengths * 1.5)
    deform = {g.index for g in body.vertex_groups if g.name in rig.data.bones}
    missing = sum(not any(g.group in deform and g.weight > 0 for g in v.groups) for v in body.data.vertices)
    return dict(median=float(np.median(errors)), p95=float(np.percentile(errors, 95)), maximum=float(errors.max()),
                stretched_edges=int(stretch.any(axis=0).sum()), unweighted=missing, paw_max_m=float(max(drift)))


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = 24 if blind else 30
bpy.ops.import_scene.gltf(filepath=str(source))
rig, body = objects()
hierarchy = [(b.name, b.parent and b.parent.name) for b in rig.data.bones]
binds = np.array([rig.matrix_world @ b.matrix_local for b in rig.data.bones])
rest = points(body)
size = float(np.linalg.norm(np.ptp(rest, axis=0)))
faces = np.array([p.vertices[:] for p in body.data.polygons])
edges = np.array([e.vertices[:] for e in body.data.edges])
paws = []
paw_names = ('b_LeftHand_011', 'b_RightHand_08', 'b_LeftFoot02_018', 'b_RightFoot02_022') if blind else (
    'fingers_l', 'fingers_r', 'ball_l', 'ball_r')
for name in paw_names:
    index = body.vertex_groups[name].index
    paw = [v.index for v in body.data.vertices if any(g.group == index and g.weight > .5 for g in v.groups)]
    assert paw, name
    paws.append(paw)

motion, reference = sample()
assert np.max(np.abs(reference - reference[0])) > .05
base_lengths = lengths(reference)
bpy.ops.wm.save_as_mainfile(filepath=str(out / 'original.blend'))
if blind:
    fox_input, = blind
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(fox_input))
    rig, body = objects()
    check_rest(rig, body)
    assert not bpy.data.actions
    root = body.vertex_groups['_rootJoint'].index
    for vertex in body.data.vertices:
        assert [(g.group, g.weight) for g in vertex.groups if g.weight] == [(root, 1.0)]
results = {'diagonal_m': size, 'vertices': len(rest)}
surfaces = {'reference': reference}
for variant in ('clean', 'damaged', 'automatic'):
    bpy.ops.wm.open_mainfile(filepath=str(out / 'original.blend'), load_ui=False)
    rig, body = objects()
    if variant != 'clean':
        body.vertex_groups.clear()
        assert not any(v.groups for v in body.data.vertices)
        if variant == 'damaged':
            body.vertex_groups.new(name='b_Hip_01' if blind else 'pelvis').add(list(range(len(rest))), 1, 'REPLACE')
        else:
            bpy.context.scene.frame_set(0)
            bpy.ops.object.select_all(action='DESELECT')
            body.select_set(True)
            rig.select_set(True)
            bpy.context.view_layer.objects.active = rig
            bpy.ops.object.parent_set(type='ARMATURE_AUTO')
    poses, surfaces[variant] = sample()
    np.testing.assert_allclose(poses, motion, atol=1e-5, rtol=0)
    results[variant] = score(surfaces[variant])

assert results['clean']['maximum'] < 1e-5 and not results['clean']['unweighted']
assert results['damaged']['p95'] > .01
samples = np.linspace(0, frames[-1], 6).round().astype(int)
np.savez(out / 'views.npz', faces=faces, times=samples / bpy.context.scene.render.fps,
         **{k: v[samples] for k, v in surfaces.items()})
(out / 'metrics.json').write_text(json.dumps(results, indent=2, allow_nan=False) + '\n')
print(results)
