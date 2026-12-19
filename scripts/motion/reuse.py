"""Compare nearest-triangle transfer and SkinTokens on a single animated Fox armature."""
import json
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector, geometry
from mathutils.bvhtree import BVHTree

folder, out = map(Path, sys.argv[sys.argv.index('--') + 1:][:2])
transfer_only = '--transfer-only' in sys.argv
out.mkdir()
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 24


def load(name):
    previous = set(scene.objects)
    bpy.ops.import_scene.gltf(filepath=str(folder / name))
    new = set(scene.objects) - previous
    rig, = [o for o in new if o.type == 'ARMATURE']
    body, = [o for o in new if o.type == 'MESH' and o.find_armature() == rig]
    for obj in new - {rig, body}:
        bpy.data.objects.remove(obj, do_unlink=True)
    return rig, body


def points(obj):
    return np.array([obj.matrix_world @ v.co for v in obj.data.vertices])


def faces(obj):
    return np.array([p.vertices[:] for p in obj.data.polygons])


rig, fox = load('clips.glb')
other, dog = load('blind.glb')
names = list(rig.data.bones.keys())
parents = [names.index(b.parent.name) if b.parent else -1 for b in rig.data.bones]
assert names == list(other.data.bones.keys()) and len(names) == 24
assert parents == [names.index(b.parent.name) if b.parent else -1 for b in other.data.bones]
bind = np.array([rig.matrix_world @ b.matrix_local for b in rig.data.bones])
np.testing.assert_allclose(bind, [other.matrix_world @ b.matrix_local for b in other.data.bones], atol=1e-5, rtol=0)
rest = points(dog)
dog.parent = rig
dog.modifiers['Armature'].object = rig
bpy.data.objects.remove(other, do_unlink=True)
np.testing.assert_allclose(points(dog), rest, atol=1e-6)

# Interpolate artist influences on the closest point of the Fox bind surface.
source = points(fox)
tri = faces(fox)
tree = BVHTree.FromPolygons(source, tri, all_triangles=True)
artist = np.zeros((len(source), len(names)))
for v in fox.data.vertices:
    for g in v.groups:
        artist[v.index, names.index(fox.vertex_groups[g.group].name)] = g.weight
transfer = []
for point in rest:
    hit, _, face, _ = tree.find_nearest(Vector(point))
    ids = tri[face]
    bary = geometry.barycentric_transform(hit, *map(Vector, source[ids]), *map(Vector, np.eye(3)))
    transfer.append(np.array(bary).clip(0, 1) @ artist[ids])

candidates = {'Transfer': np.array(transfer)}
if not transfer_only:
    prediction = np.load(folder / 'hound.npz')
    assert names == prediction['names'].tolist()
    for key in ('parents', 'original_parents'):
        np.testing.assert_array_equal(prediction[key], parents)
    center = (rest.min(0) + rest.max(0)) / 2
    scale = np.ptp(rest, axis=0).max() / 2
    for key, expected in [('vertices', rest), ('original_joints', bind[:, :3, 3])]:
        np.testing.assert_allclose(prediction[key] * scale + center, expected, atol=1e-5, rtol=0)
    candidates['SkinTokens'] = prediction['skin']

bodies = {'Fox': fox}
for label, rows in candidates.items():
    obj = dog.copy()
    obj.name = label
    obj.data = dog.data.copy()
    scene.collection.objects.link(obj)
    obj.vertex_groups.clear()
    groups = [obj.vertex_groups.new(name=name) for name in names]
    assert rows.shape == (len(rest), len(names)) and np.isfinite(rows).all() and rows.min() >= 0
    for i, row in enumerate(rows):
        idx = row.argsort()[-4:]
        total = row[idx].sum()
        assert total > 0
        for j in idx:
            if row[j] > 0:
                groups[j].add([i], float(row[j] / total), 'REPLACE')
    assert obj.find_armature() == rig
    bodies[label] = obj
bpy.data.objects.remove(dog, do_unlink=True)


def measure(obj, frames, transforms):
    base = points(obj)
    a, b = np.array([e.vertices[:] for e in obj.data.edges]).T
    lengths = np.linalg.norm(base[a] - base[b], axis=1)
    ratio = np.linalg.norm(frames[:, a] - frames[:, b], axis=2) / lengths
    errors, gaps = [], []
    for j in [9, 12, 19, 23]:
        x, y, _ = bind[j, :3, 3]
        sole = (base[:, 2] < .025) & (base[:, 0] * x > 0) & (abs(base[:, 1] - y) < .15)
        assert sole.any()
        rigid = np.c_[base[sole], np.ones(sole.sum())] @ transforms[:, j].transpose(0, 2, 1)
        height = rigid[:, :, 2].min(1)
        contact = height <= height.min() + .02
        actual = frames[contact][:, sole]
        errors.extend(np.linalg.norm((actual - rigid[contact, :, :3]).mean(1), axis=1))
        gaps.extend(actual[:, :, 2].min(1))
    return dict(edge_change_p95_pct=round(float(np.percentile(abs(ratio - 1), 95)) * 100, 2),
                stretched_edges=int(((ratio > 1.5) & ((ratio - 1) * lengths > .02)).any(0).sum()),
                paw_flex_max_mm=round(float(max(errors)) * 1000, 2),
                contact_z_mm=[round(float(f(gaps)) * 1000, 2) for f in (min, max)])


metrics = {}
for name in ('Survey', 'Walk', 'Run'):
    action = bpy.data.actions[name]
    rig.animation_data.action = action
    rig.animation_data.action_slot = action.slots[0]
    samples = {key: [] for key in bodies}
    transforms = []
    for frame in range(round(action.frame_range[1])):
        scene.frame_set(frame)
        transforms.append(np.array([rig.matrix_world @ b.matrix for b in rig.pose.bones]) @ np.linalg.inv(bind))
        graph = bpy.context.evaluated_depsgraph_get()
        for key, obj in bodies.items():
            samples[key].append(points(obj.evaluated_get(graph)))
    assert np.ptp(samples['Fox'], axis=0).max() > .05
    metrics[name] = {key: measure(obj, np.array(samples[key]), np.array(transforms)) for key, obj in bodies.items()}
    np.savez(out / f'{name}.npz', fox_faces=tri, dog_faces=faces(bodies['Transfer']), **samples)
(out / 'metrics.json').write_text(json.dumps(metrics, indent=2))
scene.frame_start = 0
scene.frame_end = len(transforms) - 1  # The active action is Run.
scene.frame_set(0)
for key in (('Fox',) if transfer_only else ('Fox', 'Transfer')):
    bodies[key].hide_set(True)
    bodies[key].hide_render = True
bpy.ops.wm.save_as_mainfile(filepath=str(out / 'shared.blend'))
