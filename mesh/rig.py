"""Stage 4: put a generated character mesh on the UE mannequin skeleton by copying the mannequin's skin weights.

usage: blender -b --python rig.py -- SKM_Manny_Simple.fbx character.fbx out_dir
character.fbx is a cleanup.py result (meters, feet at the origin, facing -Y like the mannequin). Writes
<out_dir>/<name>_rigged.fbx (armature + mesh, for import onto SK_Mannequin), <name>-poses.png (rest pose and a
test pose from the front and side) and <name>.json.
"""
import json, math, sys, time
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector
from mathutils.kdtree import KDTree

mannequin_path, character_path, out = (Path(a) for a in sys.argv[sys.argv.index("--") + 1:])
out.mkdir(parents=True, exist_ok=True)
name = character_path.stem.rsplit("_", 1)[0]
started = time.perf_counter()

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=str(mannequin_path))
armature = next(o for o in bpy.context.scene.objects if o.type == "ARMATURE")
body = next(o for o in bpy.context.scene.objects if o.type == "MESH")
before = set(bpy.context.scene.objects)
bpy.ops.import_scene.fbx(filepath=str(character_path))
for o in set(bpy.context.scene.objects) - before:
    if o.name.startswith("UCX_"):
        bpy.data.objects.remove(o)
character = next(o for o in set(bpy.context.scene.objects) - before if o.type == "MESH")
bpy.context.view_layer.objects.active = character
character.select_set(True)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def bounds(obj):
    points = np.array([(obj.matrix_world @ v.co)[:] for v in obj.data.vertices])
    return points.min(0), points.max(0)


# Fit the character to the mannequin: same height, same footprint center.
body_low, body_high = bounds(body)
char_low, char_high = bounds(character)
scale = (body_high[2] - body_low[2]) / (char_high[2] - char_low[2])
body_center = (body_low + body_high) / 2
char_center = (char_low + char_high) / 2
character.data.transform(
    Matrix.Translation(Vector((body_center[0], body_center[1], body_low[2])))
    @ Matrix.Diagonal((scale, scale, scale, 1))
    @ Matrix.Translation(Vector((-char_center[0], -char_center[1], -char_low[2])))
)
character.data.update()
char_low, char_high = bounds(character)
stats = {
    "character": str(character_path), "tris": sum(len(p.vertices) - 2 for p in character.data.polygons),
    # How well the pose image held the mannequin's proportions: 1.0 is a perfect match.
    "span_ratio": round(float((char_high[0] - char_low[0]) / (body_high[0] - body_low[0])), 3),
    "depth_ratio": round(float((char_high[1] - char_low[1]) / (body_high[1] - body_low[1])), 3),
}

# Generated arms are often longer or shorter than the mannequin's, which puts the wrist joint mid forearm. Stretch the
# mannequin's arms to the character's reach and copy the weights from that body, so they land on the character's real
# joints. A plain nearest-surface fit doesn't work: the torso's many points outvote the hands.
def arm_weights(obj, side):
    upperarm = armature.data.bones[f"upperarm_{side}"]
    chain = {upperarm.name} | {b.name for b in upperarm.children_recursive}
    groups = {g.index for g in obj.vertex_groups if g.name in chain}
    return np.array([sum(g.weight for g in v.groups if g.group in groups) for v in obj.data.vertices])


def arm_line(side):
    shoulder = np.array((armature.matrix_world @ armature.data.bones[f"upperarm_{side}"].head_local)[:])
    wrist = np.array((armature.matrix_world @ armature.data.bones[f"hand_{side}"].head_local)[:])
    return shoulder, (wrist - shoulder) / np.linalg.norm(wrist - shoulder)


def stretch_arm(points, weights, side, k):
    """Scales points by k along the shoulder-to-wrist line, as far as they follow the arm."""
    shoulder, axis = arm_line(side)
    return points + ((k - 1) * weights * ((points - shoulder) @ axis))[:, None] * axis


def reach(points, side):
    """How far points extend along the shoulder-to-wrist line, counting only points near that line."""
    shoulder, axis = arm_line(side)
    along = (points - shoulder) @ axis
    off_line = np.linalg.norm(points - shoulder - along[:, None] * axis, axis=1)
    near = along[off_line < 0.15]
    if not len(near) or near.max() <= 0:
        raise ValueError(f"No arm near the mannequin's {side} shoulder-to-wrist line")
    return near.max()


rest_body = [v.co.copy() for v in body.data.vertices]
body_points = np.array([(body.matrix_world @ v.co)[:] for v in body.data.vertices])
char_points = np.array([v.co[:] for v in character.data.vertices])
arm_scale = {}
for side in ("l", "r"):
    weights = arm_weights(body, side)
    arm_scale[side] = float(reach(char_points, side) / reach(body_points[weights > 0.5], side))
    body_points = stretch_arm(body_points, weights, side, arm_scale[side])
to_body = body.matrix_world.inverted()
for v, p in zip(body.data.vertices, body_points):
    v.co = to_body @ Vector(p)
body.data.update()
stats["arm_scale"] = {side: round(k, 2) for side, k in arm_scale.items()}


def transfer_weights():
    """Copies weights from the nearest point on the mannequin's surface, as the mannequin is currently posed."""
    character.vertex_groups.clear()
    for group in body.vertex_groups:
        character.vertex_groups.new(name=group.name)
    transfer = character.modifiers.new("weights", "DATA_TRANSFER")
    transfer.object = body
    transfer.use_vert_data = True
    transfer.data_types_verts = {"VGROUP_WEIGHTS"}
    transfer.vert_mapping = "POLYINTERP_NEAREST"
    transfer.layers_vgroup_select_src = "ALL"
    transfer.layers_vgroup_select_dst = "NAME"
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = character
    character.select_set(True)
    bpy.ops.object.modifier_apply(modifier=transfer.name)


def smooth_weights(repeat):
    """Import keeps vertices split along hard edges. Smoothing each side alone tears the surface open in motion, so
    smooth a welded copy and give every split vertex the same weights."""
    welded = character.copy()
    welded.data = character.data.copy()
    bpy.context.collection.objects.link(welded)
    shape = bmesh.new()
    shape.from_mesh(welded.data)
    bmesh.ops.remove_doubles(shape, verts=shape.verts, dist=1e-5)
    shape.to_mesh(welded.data)
    shape.free()
    bpy.context.view_layer.objects.active = welded
    bpy.ops.object.mode_set(mode="WEIGHT_PAINT")
    bpy.ops.object.vertex_group_smooth(group_select_mode="ALL", factor=0.8, repeat=repeat)
    bpy.ops.object.vertex_group_clean(group_select_mode="ALL", limit=0.01, keep_single=True)
    bpy.ops.object.mode_set(mode="OBJECT")
    tree = KDTree(len(welded.data.vertices))
    for vertex in welded.data.vertices:
        tree.insert(vertex.co, vertex.index)
    tree.balance()
    for group in character.vertex_groups:
        group.remove(range(len(character.data.vertices)))
    for vertex in character.data.vertices:
        for group in welded.data.vertices[tree.find(vertex.co)[1]].groups:
            character.vertex_groups[group.group].add([vertex.index], group.weight, "REPLACE")
    bpy.data.objects.remove(welded)
    bpy.context.view_layer.objects.active = character


# First pass: weights from the arm-stretched mannequin, enough to tell which part of the character is which limb.
transfer_weights()

# Shrink the arms back to the mannequin's length: animations on the shared skeleton set its bone lengths anyway.
points = np.array([v.co[:] for v in character.data.vertices])
for side, k in arm_scale.items():
    points = stretch_arm(points, arm_weights(character, side), side, 1 / k)
for v, p in zip(character.data.vertices, points):
    v.co = p
character.data.update()
for v, co in zip(body.data.vertices, rest_body):
    v.co = co
body.data.update()

# Generated limbs never hang at exactly the mannequin's angles: forearms come out 10-25 degrees off and claws hang
# down from the wrist. Bones that don't run through the limb spin it around the wrong axis, so a wrist roll sweeps
# the forearm into a thin twisted band. Turn each limb bone until the mannequin's limb segment points where the
# character's does, copy the weights again from that posed mannequin, and bind the character in that pose.
# Animations set bone rotations outright, so the different bind pose doesn't change how they play.
LIMBS = [(f"{a}_{side}", f"{b}_{side}" if b else None)
         for side in ("l", "r")
         for a, b in (("upperarm", "lowerarm"), ("lowerarm", "hand"), ("hand", None),
                      ("thigh", "calf"), ("calf", "foot"), ("foot", None))]


def segment(bone, stop):
    """The bone and its descendants, without the next limb segment."""
    b = armature.data.bones[bone]
    names = {b.name} | {c.name for c in b.children_recursive}
    if stop:
        names -= {stop} | {c.name for c in armature.data.bones[stop].children_recursive}
    return list(names)


def direction(points, head, long_bone):
    """Where a limb segment points from its joint: at its far end (the next joint) for long bones, at its centre for
    hands and feet. A centre near the joint (an elbow guard) would make the direction to it meaningless."""
    if not len(points):
        raise ValueError("No vertices for a mannequin limb segment")
    center = points.mean(0)
    toward = center - np.array(head[:])
    if not long_bone:
        return Vector(toward)
    axis = np.linalg.svd(points - center, full_matrices=False)[2][0]
    axis = axis if axis @ toward > 0 else -axis
    far_end = center + axis * np.percentile((points - center) @ axis, 95)
    return Vector(far_end - np.array(head[:]))


def dominant_groups(obj):
    names = [g.name for g in obj.vertex_groups]
    return np.array([names[max(v.groups, key=lambda g: g.weight).group] if v.groups else "" for v in obj.data.vertices])


body_dominant, char_dominant = dominant_groups(body), dominant_groups(character)
char_points = np.array([v.co[:] for v in character.data.vertices])
stats["pose_fit_deg"] = {}
for bone, stop in LIMBS:
    if bone.startswith("thigh"):
        # A coat counts as thigh here, so aiming at it folds the leg. Characters are drawn over the mannequin's stance,
        # and the calves still follow it.
        continue
    names = segment(bone, stop)
    mesh = body.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    posed_body = np.array([(body.matrix_world @ v.co)[:] for v in mesh.vertices])
    body.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh_clear()
    pose_bone = armature.pose.bones[bone]
    head = armature.matrix_world @ pose_bone.head
    current = direction(posed_body[np.isin(body_dominant, names)], head, stop is not None)
    target = direction(char_points[np.isin(char_dominant, names)], head, stop is not None)
    turn = current.rotation_difference(target)
    stats["pose_fit_deg"][bone] = round(math.degrees(turn.angle))
    world_turn = Matrix.Translation(head) @ turn.to_matrix().to_4x4() @ Matrix.Translation(-head)
    pose_bone.matrix = armature.matrix_world.inverted() @ world_turn @ armature.matrix_world @ pose_bone.matrix
    bpy.context.view_layer.update()

transfer_weights()

# Generated hands are mitts without separate fingers, so the mannequin's finger weights tear them apart when an
# animation curls the fingers around a grip. The whole hand follows the hand bone instead.
for side in ("l", "r"):
    hand = character.vertex_groups[f"hand_{side}"]
    fingers = {character.vertex_groups[b.name].index for b in armature.data.bones[f"hand_{side}"].children_recursive
               if b.name in character.vertex_groups}
    for v in character.data.vertices:
        moved = sum(g.weight for g in v.groups if g.group in fingers)
        if moved:
            hand.add([v.index], moved, "ADD")
    for index in sorted(fingers, reverse=True):
        character.vertex_groups.remove(character.vertex_groups[index])

# Adjacent vertices on loose clothing can pick opposite legs from the nearest surface. Blend along
# mesh edges, never across the gap between two limbs. Limit influences before measuring and exporting.
smooth_weights(repeat=8)
bpy.ops.object.mode_set(mode="WEIGHT_PAINT")
bpy.ops.object.vertex_group_limit_total(group_select_mode="ALL", limit=8)
bpy.ops.object.vertex_group_normalize_all(lock_active=False)
bpy.ops.object.mode_set(mode="OBJECT")

bpy.ops.object.select_all(action="DESELECT")
bpy.context.view_layer.objects.active = armature
armature.select_set(True)
bpy.ops.object.mode_set(mode="POSE")
bpy.ops.pose.armature_apply()
bpy.ops.object.mode_set(mode="OBJECT")

# QA: how far each limb segment's centre sits beside its bone line, in cm. Pictures only hinted at the twisted
# forearms; this number showed them (4 to 6 cm before the pose fit, 0.5 to 1 after). Over about 2 cm on a forearm, a
# wrist roll spins it around the wrong axis. Armored or robed segments sit higher by shape.
char_dominant = dominant_groups(character)
stats["limb_offset_cm"] = {}
for bone, stop in (limb for limb in LIMBS if limb[1]):
    # Bone tails from the FBX don't point at the next joint, so the line runs joint to joint.
    head, axis = (np.array((armature.matrix_world @ armature.data.bones[b].head_local)[:]) for b in (bone, stop))
    axis = axis - head
    axis /= np.linalg.norm(axis)
    offsets = char_points[np.isin(char_dominant, segment(bone, stop))] - head
    if not len(offsets):
        raise ValueError(f"No vertices follow {bone} after weight transfer")
    beside = offsets.mean(0) - (offsets.mean(0) @ axis) * axis
    stats["limb_offset_cm"][bone] = round(float(np.linalg.norm(beside)) * 100, 1)
character.parent = armature
character.matrix_parent_inverse = armature.matrix_world.inverted()
character.modifiers.new("armature", "ARMATURE").object = armature
stats["rig_s"] = round(time.perf_counter() - started, 2)

# Blender imports Manny's root as the armature object. Unreal strips an object named Armature,
# losing the root and the IK branches unless the FBX already has an explicit root bone.
body.hide_set(True)
body.hide_render = True
armature.name = "Armature" if "root" in armature.data.bones else "root"
bpy.ops.object.select_all(action="DESELECT")
armature.select_set(True)
character.select_set(True)
bpy.ops.export_scene.fbx(
    filepath=str(out / f"{name}_rigged.fbx"), use_selection=True, object_types={"ARMATURE", "MESH"},
    add_leaf_bones=False, bake_anim=False, mesh_smooth_type="FACE", path_mode="COPY", embed_textures=True,
    armature_nodetype="NULL", primary_bone_axis="Y", secondary_bone_axis="X",
)
stats["armature_scale"] = [round(s, 4) for s in armature.scale]

# Preview: rest pose, then a test pose that bends arms, legs and spine, each from the front and the side.
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 16
scene.render.resolution_x, scene.render.resolution_y = 384, 512
world = bpy.data.worlds.new("grey")
world.node_tree.nodes["Background"].inputs[0].default_value = (0.5, 0.5, 0.52, 1)
scene.world = world
sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
sun.data.energy = 3
sun.rotation_euler = (math.radians(55), 0, math.radians(-30))
scene.collection.objects.link(sun)
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
cam.data.type = "ORTHO"
cam.data.ortho_scale = 2.4
scene.collection.objects.link(cam)
scene.camera = cam
TEST_POSE = {
    "upperarm_l": (0, 0, 50), "upperarm_r": (0, 0, -50), "lowerarm_l": (0, 0, 60), "lowerarm_r": (0, 0, -60),
    "thigh_l": (0, 0, 45), "calf_l": (0, 0, -70), "spine_03": (0, 25, 0), "head": (20, 0, 0),
}


def set_pose(pose):
    for bone in armature.pose.bones:
        bone.rotation_mode = "XYZ"
        bone.rotation_euler = Euler([math.radians(a) for a in pose.get(bone.name, (0, 0, 0))])
    bpy.context.view_layer.update()


# Measure actual deformation after skinning. A few badly weighted edges can stretch across an entire leg.
a, b = np.array([e.vertices[:] for e in character.data.edges]).T
rest = np.linalg.norm(char_points[a] - char_points[b], axis=1)
growth = np.zeros_like(rest)
for pose in (TEST_POSE, {"thigh_r": (0, 0, 45), "calf_r": (0, 0, -70)}):
    set_pose(pose)
    posed = character.evaluated_get(bpy.context.evaluated_depsgraph_get())
    points = np.array([(posed.matrix_world @ v.co)[:] for v in posed.data.vertices])
    growth = np.maximum(growth, np.linalg.norm(points[a] - points[b], axis=1) - rest)
stats["max_stretch_mm"] = round(float(growth.max()) * 1000, 1)
stats["stretched_edges"] = int((growth > 0.02).sum())

tiles = []
for pose in ({}, TEST_POSE):
    set_pose(pose)
    for yaw in (0, 90):
        direction = Vector((math.sin(math.radians(yaw)), -math.cos(math.radians(yaw)), 0))
        cam.location = Vector((0, 0, 0.95)) + direction * 5
        cam.rotation_euler = (math.radians(90), 0, math.radians(yaw))
        tile = out / f"_{name}_tile{len(tiles)}.png"
        scene.render.filepath = str(tile)
        bpy.ops.render.render(write_still=True)
        image = bpy.data.images.load(str(tile))
        tiles.append(np.array(image.pixels[:]).reshape(512, 384, 4))
        bpy.data.images.remove(image)
        tile.unlink()
sheet = bpy.data.images.new("sheet", 384 * 4, 512)
sheet.pixels = np.concatenate(tiles, 1).ravel()
sheet.filepath_raw = str(out / f"{name}-poses.png")
sheet.file_format = "PNG"
sheet.save()

(out / f"{name}.json").write_text(json.dumps(stats, indent=2))
print(json.dumps(stats))
