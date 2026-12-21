"""Blender: bind a baked, front-facing humanoid to the unchanged full Manny rest."""
import hashlib
import heapq
import json
import math
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.interpolate import poly_3d_calc
from mathutils.kdtree import KDTree

out = Path.cwd()
character_path = out / 'asset.glb'
armature = bpy.data.objects['SKM_Manny']
body = bpy.data.objects['SKM_Manny.001']
if len(armature.data.bones) != 161:
    raise ValueError('Expected full Manny')


def reset():
    armature.animation_data_clear()
    for bone in armature.pose.bones:
        bone.matrix_basis = Matrix.Identity(4)
    bpy.context.view_layer.update()


reset()
bpy.ops.object.select_all(action='DESELECT')
bpy.ops.import_scene.gltf(filepath=str(character_path), merge_vertices=True)
character, = [o for o in bpy.context.selected_objects if o.type == 'MESH']
bpy.context.view_layer.objects.active = character
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

# Only the pinned geometry/weight transfer portion. The production script loads
# Simple before it and collapses digit groups after it. Neither is valid here.
source = Path(__file__).resolve().parents[2] / 'mesh/rig.py'
code = source.read_bytes()
if hashlib.sha256(code).hexdigest() != '5a6ee1e5346d365f7bd2d48711cf73776a25081b673c4c813ca9ea436c332390':
    raise ValueError('Review changes to donor fitting before use')
text = code.decode()
exec(compile(text[text.index('def bounds'):text.index('# Generated hands')], str(source), 'exec'))


def detour(points, mesh, wrist):
    """How much longer the way over the surface from the wrist is than the straight line, per vertex. Generated
    meshes are broken into shells, so surfaces within 1 cm that face the same way count as joined."""
    tree = KDTree(len(points))
    for index, point in enumerate(points):
        tree.insert(point, index)
    tree.balance()
    joined = [[] for _ in points]
    for edge in mesh.edges:
        a, b = edge.vertices
        joined[a].append(b)
        joined[b].append(a)
    starts = KDTree(len(points))
    travelled = np.full(len(points), np.inf)
    queue = []
    for point, index, _ in tree.find_range(wrist, .06):
        starts.insert(point, index)
        travelled[index] = 0
        queue.append((0., index))
    if not queue:
        raise ValueError('No surface around the wrist')
    starts.balance()
    while queue:
        so_far, index = heapq.heappop(queue)
        if so_far > travelled[index]:
            continue
        normal = mesh.vertices[index].normal
        near = [i for _, i, _ in tree.find_range(points[index], .01) if normal.dot(mesh.vertices[i].normal) > 0]
        for other in joined[index] + near:
            distance = so_far + (points[index] - points[other]).length
            if distance < travelled[other]:
                travelled[other] = distance
                heapq.heappush(queue, (distance, other))
    extra = travelled - [starts.find(point)[2] for point in points]
    return np.where(np.isfinite(extra), extra, 0)


def keep_clothing_off_arms(slack=.08):
    """Beside a bulky jacket Manny's slim arm is nearer than Manny's side, so nearest-surface weights pin the jacket
    to the arm. The way from the hand to the jacket leads round the armpit: where that detour is much longer than at
    the matched donor point, copy from the nearest donor surface with a similar detour or without arm weight."""
    posed = body.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    donor_points = [body.matrix_world @ v.co for v in posed.vertices]
    faces = [p.vertices[:] for p in posed.polygons]
    tree = BVHTree.FromPolygons(donor_points, faces)
    moved = 0
    for side in ('l', 'r'):
        wrist = armature.matrix_world @ armature.pose.bones[f'hand_{side}'].head
        donor_arm = arm_weights(body, side)
        donor_detour = detour(donor_points, posed, wrist)
        arm = np.array([donor_arm[list(f)].max() for f in faces])
        limit = np.array([donor_detour[list(f)].mean() for f in faces]) + slack
        points = [v.co for v in character.data.vertices]
        extra = detour(points, character.data, wrist)
        for index in np.flatnonzero(arm_weights(character, side)):
            point, _, face, distance = tree.find_nearest(points[index])
            if extra[index] <= limit[face]:
                continue
            fitting = []
            while not fitting:
                distance = distance * 1.25 + .002
                fitting = [hit for hit in tree.find_nearest_range(points[index], distance)
                           if arm[hit[2]] == 0 or extra[index] <= limit[hit[2]]]
            point, _, face, _ = min(fitting, key=lambda hit: hit[3])
            for group in character.vertex_groups:
                group.remove([int(index)])
            for corner, share in zip(faces[face], poly_3d_calc([donor_points[i] for i in faces[face]], point)):
                for group in body.data.vertices[corner].groups:
                    character.vertex_groups[group.group].add([int(index)], share * group.weight, 'ADD')
            moved += 1
    stats['clothing_vertices'] = moved


keep_clothing_off_arms()

if not (.72 < stats['span_ratio'] < 1.32 and .5 < stats['depth_ratio'] < 1.8):
    raise ValueError('Expected upright humanoid proportions')
if not all(.7 < k < 1.35 for k in arm_scale.values()):
    raise ValueError('Could not align arms')
dominant = dominant_groups(character)
for side in ('l', 'r'):
    for limb in ('hand', 'foot'):
        if np.isin(dominant, segment(f'{limb}_{side}', None)).sum() < 20:
            raise ValueError(f'Missing {limb} on {side}')


def smooth_weights():
    """Import keeps vertices split along hard edges. Smoothing each side alone tears the surface open in motion, so
    smooth a welded copy and give every split vertex the same weights."""
    welded = character.copy()
    welded.data = character.data.copy()
    bpy.context.collection.objects.link(welded)
    shape = bmesh.new()
    shape.from_mesh(welded.data)
    bmesh.ops.remove_doubles(shape, verts=shape.verts, dist=.00001)
    shape.to_mesh(welded.data)
    shape.free()
    bpy.context.view_layer.objects.active = welded
    bpy.ops.object.mode_set(mode='WEIGHT_PAINT')
    bpy.ops.object.vertex_group_smooth(group_select_mode='ALL', factor=.8, repeat=6)
    bpy.ops.object.vertex_group_clean(group_select_mode='ALL', limit=.01, keep_single=True)
    bpy.ops.object.mode_set(mode='OBJECT')
    tree = KDTree(len(welded.data.vertices))
    for vertex in welded.data.vertices:
        tree.insert(vertex.co, vertex.index)
    tree.balance()
    for group in character.vertex_groups:
        group.remove(range(len(character.data.vertices)))
    for vertex in character.data.vertices:
        for group in welded.data.vertices[tree.find(vertex.co)[1]].groups:
            character.vertex_groups[group.group].add([vertex.index], group.weight, 'REPLACE')
    bpy.data.objects.remove(welded)
    bpy.context.view_layer.objects.active = character


def normalize():
    bpy.ops.object.mode_set(mode='WEIGHT_PAINT')
    bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
    bpy.ops.object.vertex_group_normalize_all(lock_active=False)
    bpy.ops.object.mode_set(mode='OBJECT')


world = armature.matrix_world


def inverse_skin(ids, points):
    # Solve positions, not a new skeleton rest: every take retains its original keys.
    matrices = np.array([world @ armature.pose.bones[g.name].matrix @
                         armature.data.bones[g.name].matrix_local.inverted() @ world.inverted()
                         for g in character.vertex_groups])
    blend = np.zeros((len(ids), 4, 4))
    for row, index in enumerate(ids):
        for group in character.data.vertices[index].groups:
            blend[row] += group.weight * matrices[group.group]
    if not np.allclose(blend[:, 3, 3], 1, atol=.00001):
        raise ValueError('Missing skin weights')
    rest = (np.linalg.inv(blend) @ np.column_stack([points, np.ones(len(ids))])[:, :, None])[:, :3, 0]
    if not np.isfinite(rest).all() or np.abs(rest).max() > 2.5:
        raise ValueError('Unstable bind')
    return rest


def apply_rest():
    character.data.vertices.foreach_set('co', rest.astype(np.float32).ravel())
    character.data.update()


smooth_weights()
normalize()
rest = inverse_skin(range(len(char_points)), char_points)
apply_rest()
character.modifiers.new('Full Manny', 'ARMATURE').object = armature
character.parent = armature
character.matrix_parent_inverse = world.inverted()
bpy.context.view_layer.update()
evaluated = character.evaluated_get(bpy.context.evaluated_depsgraph_get())
recovered = np.array([(evaluated.matrix_world @ v.co)[:] for v in evaluated.data.vertices])
stats['fit_error_mm'] = float(1000 * np.linalg.norm(recovered - char_points, axis=1).max())
if not stats['fit_error_mm'] < .01:
    raise ValueError('Could not recover fitted pose')

# Stationary clips only. Bring each boot to the planted ankle, tapering through
# the leg. Use the actual footprint for heel and forefoot on shorter shoes.
armature.animation_data_create().action = bpy.data.actions['Motion01']
bpy.context.scene.frame_set(1)


def plant(side, sign):
    foot = 'foot_' + side
    x, _, height = char_points.T
    hands = np.isin(dominant, segment('hand_' + side, None))
    ids = np.where((x * sign > 0) & (np.abs(x) < .37) & (height < 1.02) & ~hands)[0]
    points = char_points[ids].copy()
    z = points[:, 2].copy()
    ankle = np.array((world @ armature.pose.bones[foot].head)[:])
    shin = points[(z > .13) & (z < .21), :2]
    y = char_points[ids, 1]
    sole = z < .08
    if len(shin) < 5 or sole.sum() < 12 or np.ptp(y[sole]) < .12:
        raise ValueError('No distinct boot or ankle')

    def fade(a, b):
        t = np.clip((z - a) / (b - a), 0, 1)
        return t * t * (3 - 2 * t)

    points[:, :2] += (ankle[:2] - np.median(shin, axis=0)) * (1 - fade(.22, .82))[:, None]
    back = min(.035, np.quantile(y[sole], .85))
    toe = max(-.09, np.quantile(y[sole], .15))
    if back - toe < .04:
        raise ValueError('Foot orientation not supported')
    heel = z[sole & (y > back)].min()
    front = z[sole & (y < toe)].min()
    points[:, 2] -= heel + (front - heel) * np.clip((back - y) / (back - toe), 0, 1)
    points[:, 2] += .001 - points[:, 2].min()
    for index, weight in zip(ids, fade(.12, .29)):
        if weight < 1:
            for group in character.data.vertices[index].groups:
                group.weight *= weight
            character.vertex_groups[foot].add([int(index)], float(1 - weight), 'ADD')
    normalize()
    target = inverse_skin(ids, points)
    rest[ids] += (target - rest[ids]) * (1 - fade(.83, 1.02))[:, None]


plant('r', -1)
plant('l', 1)
apply_rest()
reset()
bpy.ops.object.select_all(action='DESELECT')
armature.select_set(True)
character.select_set(True)
armature.name = 'Armature'
character.name = 'Character'
bpy.ops.export_scene.gltf(filepath=str(out / 'bind.glb'), use_selection=True, export_animations=False,
                          export_materials='PLACEHOLDER', export_texcoords=True, export_normals=True)
(out / 'fit.json').write_text(json.dumps(stats, indent=2))
