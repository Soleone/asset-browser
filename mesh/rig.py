"""Stage 4: put a generated character mesh on the UE mannequin skeleton by copying the mannequin's skin weights.

usage: blender -b --python rig.py -- SKM_Manny_Simple.fbx character.fbx out_dir
character.fbx is a cleanup.py result (meters, feet at the origin, facing -Y like the mannequin). It keeps its height. Writes
<out_dir>/<name>_rigged.fbx (armature + mesh, for import onto SK_Mannequin), <name>-poses.png (rest pose and a
test pose from the front and side) and <name>.json.
"""
import heapq, json, math, sys, time
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree
from mathutils.interpolate import poly_3d_calc
from mathutils.kdtree import KDTree

sys.path.insert(0, str(Path(__file__).parent))
from mitten import mitten
from open_hands import open_hands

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


def point_tree(points):
    tree = KDTree(len(points))
    for index, point in enumerate(points):
        tree.insert(point, index)
    tree.balance()
    return tree


def surface_links(points, mesh):
    """Each vertex's neighbours over the surface, with their distances. Generated meshes are broken into shells, so
    surfaces within 1 cm that face the same way count as joined."""
    tree = point_tree(points)
    normals = [v.normal.copy() for v in mesh.vertices]
    links = [[(other, apart) for _, other, apart in tree.find_range(point, 0.01) if normal.dot(normals[other]) > 0]
             for point, normal in zip(points, normals)]
    for edge in mesh.edges:
        a, b = edge.vertices
        apart = (points[a] - points[b]).length
        links[a].append((b, apart))
        links[b].append((a, apart))
    return links


def surface_distance(links, starts):
    """The shortest way over the surface from any start, per vertex."""
    travelled = [math.inf] * len(links)
    queue = [(0.0, int(index)) for index in starts]
    for _, index in queue:
        travelled[index] = 0.0
    while queue:
        so_far, index = heapq.heappop(queue)
        if so_far > travelled[index]:
            continue
        for other, apart in links[index]:
            if so_far + apart < travelled[other]:
                travelled[other] = so_far + apart
                heapq.heappush(queue, (so_far + apart, other))
    return np.array(travelled)


def detour(points, links, wrist):
    """How much longer the way over the surface from the wrist is than the straight line, per vertex."""
    away = np.linalg.norm(np.array(points) - np.array(wrist), axis=1)
    starts = np.flatnonzero(away <= max(0.06, away.min()))
    straight = point_tree([points[i] for i in starts])
    extra = surface_distance(links, starts) - [straight.find(point)[2] for point in points]
    return np.where(np.isfinite(extra), extra, 0)


def outside_of_arm(points, mesh, joints):
    """Vertices around the wrist and along the side of the arm that faces away from the body."""
    surface = BVHTree.FromPolygons(points, [p.vertices[:] for p in mesh.polygons])
    tree = point_tree(points)
    found = {index for _, index, _ in tree.find_range(joints[-1], 0.06)}
    for start, end in zip(joints, joints[1:]):
        bone = end - start
        outward = Vector((math.copysign(1, end.x), 0, 0))
        outward = (outward - outward.project(bone)).normalized()
        for step in np.linspace(0, 1, 20):
            hit = surface.ray_cast(start + bone * step + outward, -outward, 1)[0]
            if hit:
                found.add(tree.find(hit)[1])
    return found


def keep_clothing_off_arms(hand_offsets=None, slack=0.08):
    """Beside a bulky jacket the mannequin's slim arm is nearer than its side, so nearest-surface weights pin the
    jacket to the arm. The way from the hand to the jacket leads round the armpit: where that detour is much longer
    than at the matched mannequin point, copy from the nearest mannequin surface with a similar detour or without arm
    weight. Wide sleeves and shoulder plates hang free of the hand too, so only move what lies nearer to the body than
    to the outside of the arm, over the surface."""
    posed = body.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    donor_points = [body.matrix_world @ v.co for v in posed.vertices]
    faces = [p.vertices[:] for p in posed.polygons]
    tree = BVHTree.FromPolygons(donor_points, faces)
    donor_links = surface_links(donor_points, posed)
    points = [v.co.copy() for v in character.data.vertices]
    links = surface_links(points, character.data)
    moved = 0
    for side in ("l", "r"):
        shoulder, elbow, wrist = (armature.matrix_world @ armature.pose.bones[f"{bone}_{side}"].head
                                  for bone in ("upperarm", "lowerarm", "hand"))
        donor_arm = arm_weights(body, side)
        donor_detour = detour(donor_points, donor_links, wrist)
        arm = np.array([donor_arm[list(f)].max() for f in faces])
        limit = np.array([donor_detour[list(f)].mean() for f in faces]) + slack
        if hand_offsets:
            wrist = wrist + Vector(hand_offsets[side])
        extra = detour(points, links, wrist)
        weights = arm_weights(character, side)
        to_arm = surface_distance(links, outside_of_arm(points, character.data, (shoulder, elbow, wrist)))
        to_body = surface_distance(links, np.flatnonzero(weights == 0))
        for index in np.flatnonzero(weights):
            point, _, face, distance = tree.find_nearest(points[index])
            if extra[index] <= limit[face] or to_arm[index] <= to_body[index]:
                continue
            fitting = []
            while not fitting:
                distance = distance * 1.25 + 0.002
                fitting = [hit for hit in tree.find_nearest_range(points[index], distance)
                           if arm[hit[2]] == 0 or extra[index] <= limit[hit[2]]]
            point, _, face, _ = min(fitting, key=lambda hit: hit[3])
            for group in character.vertex_groups:
                group.remove([int(index)])
            for corner, share in zip(faces[face], poly_3d_calc([donor_points[i] for i in faces[face]], point)):
                for group in body.data.vertices[corner].groups:
                    character.vertex_groups[group.group].add([int(index)], share * group.weight, "ADD")
            moved += 1
    stats["clothing_vertices"] = moved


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


def posed_mannequin():
    posed = body.evaluated_get(bpy.context.evaluated_depsgraph_get())
    points = np.array([(body.matrix_world @ v.co)[:] for v in posed.to_mesh().vertices])
    posed.to_mesh_clear()
    return points


def roll(ours, theirs, turn, axis):
    """How far to turn the mannequin's hand around the way it points, so that its palm faces where the character's does."""
    axis = np.array(axis.normalized()[:])
    side = np.cross(axis, (0, 0, 1) if abs(axis[2]) < .9 else (1, 0, 0))
    side /= np.linalg.norm(side)
    across = np.stack([side, np.cross(axis, side)])
    angles = []
    for points in (ours @ np.array(turn.to_matrix()).T, theirs):
        flat = (points - points.mean(0)) @ across.T
        wide, narrow = np.linalg.eigh(np.cov(flat.T))[0][::-1]
        if wide < 1.5 * narrow:
            return Quaternion()  # a fist, which is as wide as it is thick
        widest = np.linalg.eigh(np.cov(flat.T))[1][:, 1]
        angles.append(math.atan2(widest[1], widest[0]))
    # A palm has no front here, so never turn it over.
    return Quaternion(axis, (angles[1] - angles[0] + math.pi / 2) % math.pi - math.pi / 2)


def fit_limbs():
    turns = {}
    for bone, stop in LIMBS:
        if bone.startswith("thigh"):
            # A coat counts as thigh here, so aiming at it folds the leg. Characters are drawn over the mannequin's stance,
            # and the calves still follow it.
            continue
        names = segment(bone, stop)
        posed_body = posed_mannequin()
        pose_bone = armature.pose.bones[bone]
        head = armature.matrix_world @ pose_bone.head
        current = direction(posed_body[np.isin(body_dominant, names)], head, stop is not None)
        target = direction(char_points[np.isin(char_dominant, names)], head, stop is not None)
        turn = current.rotation_difference(target)
        if bone.startswith("hand"):
            turn = roll(posed_body[np.isin(body_dominant, names)], char_points[np.isin(char_dominant, names)], turn, target) @ turn
        turns[bone] = round(math.degrees(turn.angle))
        world_turn = Matrix.Translation(head) @ turn.to_matrix().to_4x4() @ Matrix.Translation(-head)
        pose_bone.matrix = armature.matrix_world.inverted() @ world_turn @ armature.matrix_world @ pose_bone.matrix
        bpy.context.view_layer.update()
    return turns


stats["pose_fit_deg"] = fit_limbs()


def hand_frame(side):
    """The wrist, the way the fingers point and the way from the index finger to the little one."""
    wrist, middle, index, pinky = (np.array((armature.matrix_world @ armature.pose.bones[f"{bone}_{side}"].head)[:])
                                   for bone in ("hand", "middle_01", "index_01", "pinky_01"))
    forward = (middle - wrist) / np.linalg.norm(middle - wrist)
    across = pinky - index
    across -= (across @ forward) * forward
    return wrist, forward, across / np.linalg.norm(across)


def hand_misfit():
    """How far the character's hands lie from the mannequin's, as it is posed now, wherever they are and however large."""
    posed = posed_mannequin()
    apart = []
    for side in ("l", "r"):
        names = segment(f"hand_{side}", None)
        ours, theirs = (points[np.isin(groups, names)] for points, groups in ((char_points, char_dominant), (posed, body_dominant)))
        ours, theirs = ((points - points.mean(0)) / points.std() for points in (ours, theirs))
        for some, others in ((ours, theirs), (theirs, ours)):
            tree = point_tree([Vector(p) for p in others])
            apart += [tree.find(Vector(p))[2] for p in some[::max(1, len(some) // 500)]]
    return float(np.mean(apart))


FINGERS = ("thumb", "index", "middle", "ring", "pinky")


def cut_hand(points, triangles, wrist, forward, across):
    """The pieces a hand falls into at growing distances from the wrist, so it doesn't matter how many shells it is made
    of: where each starts and ends, as an angle, and its middle."""
    away = np.linalg.norm(points - wrist, axis=1)
    angle = np.arctan2((points - wrist) @ across, (points - wrist) @ forward)
    cuts = []
    for level in np.arange(.04, away[triangles].max(), .002):
        pieces = []
        for face in triangles[(away[triangles].min(1) < level) & (away[triangles].max(1) > level)]:
            ends = [(a, b, (level - away[a]) / (away[b] - away[a]))
                    for a, b in zip(face, np.roll(face, 1)) if (away[a] < level) != (away[b] < level)]
            turns = [angle[a] + t * (angle[b] - angle[a]) for a, b, t in ends]
            pieces.append((min(turns), max(turns), np.mean([points[a] + t * (points[b] - points[a]) for a, b, t in ends], 0)))
        fingers = []
        for low, high, middle in sorted(pieces, key=lambda piece: piece[0]):
            if fingers and low < fingers[-1][1] + .001 / level:
                fingers[-1][1] = max(fingers[-1][1], high)
                fingers[-1][2].append(middle)
            else:
                fingers.append([low, high, [middle]])
        cuts.append([(low, high, np.mean(middles, 0)) for low, high, middles in fingers if (high - low) * level > .004])
    return cuts


def find_fingers(points, triangles, side):
    """Where each finger of an open hand parts from its neighbours and where it ends, by name. With four, the thumb is
    missing or fused with the index finger; with fewer there are none."""
    cuts = cut_hand(points, triangles, *hand_frame(side))
    # The outermost cuts with that many, away from straps and cuffs around the wrist.
    last = next((i for count in (5, 4) for i in reversed(range(len(cuts))) if len(cuts[i]) == count), None)
    if last is None:
        return {}
    first = last
    while len(cuts[first - 1]) == len(cuts[last]):
        first -= 1
    # Curled fingers and those of a hand with six only happen to come out as five for a few cuts.
    if last - first < 7:
        return {}
    middle = (first + last) // 2

    def follow(finger, order):
        """The same finger in the cuts further in or out, until it ends or joins another."""
        for i in order:
            touching = [cut for cut in cuts[i] if cut[0] < finger[1] and cut[1] > finger[0]]
            if len(touching) != 1 or (touching[0][1] - touching[0][0]) > 1.6 * (finger[1] - finger[0]):
                break
            finger = touching[0]
        return finger[2]

    def ends(finger, cut):
        return follow(finger, range(cut - 1, -1, -1)), follow(finger, range(cut + 1, len(cuts)))

    fingers = [ends(finger, middle) for finger in cuts[middle]]
    if len(fingers) == 4:
        # A short thumb ends before the others part from each other.
        beside = [i for i in range(first) if len(cuts[i]) > 1 and cuts[i][0][1] < cuts[middle][0][0]
                  and cuts[i][0][1] - cuts[i][0][0] < .5 * (cuts[i][1][1] - cuts[i][1][0])]
        if len(beside) > 4:
            thumb = beside[len(beside) // 2]
            fingers.insert(0, ends(cuts[thumb][0], thumb))
    # A fist around a handle also comes apart into pieces for a cut or two.
    if min(np.linalg.norm(tip - gap) for gap, tip in fingers) < .01:
        return {}
    return dict(zip(FINGERS[-len(fingers):], fingers))


def hand_triangles(obj, groups, side):
    obj.data.calc_loop_triangles()
    triangles = np.array([t.vertices[:] for t in obj.data.loop_triangles])
    return triangles[np.isin(groups, segment(f"hand_{side}", None))[triangles].all(1)]


def character_fingers(side):
    return find_fingers(char_points, hand_triangles(character, char_dominant, side), side)


def face_palm(side):
    """Turns the mannequin's hand around the way it points until its fingers lie side by side where the character's do.
    fit_limbs can't tell which way a palm faces."""
    wrist, forward, across = hand_frame(side)
    triangles = hand_triangles(character, char_dominant, side)

    def apart(angle):
        """At how many distances from the wrist all fingers are apart, seen from there."""
        turned = np.array((Quaternion(forward, math.radians(angle)) @ Vector(across))[:])
        counts = [len(cut) for cut in cut_hand(char_points, triangles, wrist, forward, turned)]
        return counts.count(5) + counts.count(4) / 2

    angles = np.arange(-75, 76, 15)
    scores = np.array([apart(angle) for angle in angles])
    first = last = scores.argmax()
    if scores[first] < 4:
        return
    # Seen from straight above, as far from where they start to overlap on either side.
    while first > 0 and scores[first - 1] > .8 * scores.max():
        first -= 1
    while last < len(scores) - 1 and scores[last + 1] > .8 * scores.max():
        last += 1
    turn = Quaternion(forward, math.radians((angles[first] + angles[last]) / 2))
    bone = armature.pose.bones[f"hand_{side}"]
    pivot = Matrix.Translation(Vector(wrist))
    bone.matrix = armature.matrix_world.inverted() @ pivot @ turn.to_matrix().to_4x4() @ pivot.inverted() @ armature.matrix_world @ bone.matrix
    bpy.context.view_layer.update()


# Characters are drawn with the open hands of open_hands.py, older ones with the mannequin's own. Hands that aren't quite
# like either still have fingers to find.
closed = hand_misfit()
closed_pose = {bone: bone.matrix_basis.copy() for bone in armature.pose.bones}
for bone in armature.pose.bones:
    bone.matrix_basis = Matrix.Identity(4)
bpy.context.view_layer.update()
open_hands(armature)
turns = fit_limbs()
for side in ("l", "r"):
    face_palm(side)
open_handed = hand_misfit() < closed or any(character_fingers(side) for side in ("l", "r"))
if open_handed:
    stats["pose_fit_deg"] = turns
else:
    for bone, pose in closed_pose.items():
        bone.matrix_basis = pose
    bpy.context.view_layer.update()


def fit_fingers(side):
    """Turns the mannequin's fingers the way the character's point and moves the character's hand onto them, so every
    joint bends where the shared skeleton has it. Returns how many it found."""
    theirs = character_fingers(side)
    if not theirs:
        return 0
    ours = find_fingers(posed_mannequin(), hand_triangles(body, body_dominant, side), side)
    wrist, forward, _ = hand_frame(side)
    moves = []
    for finger, (char_gap, char_tip) in theirs.items():
        gap, tip = ours[finger]
        # The thumb's first bone lies inside the palm.
        bone = armature.pose.bones[f"{finger}_0{2 if finger == 'thumb' else 1}_{side}"]
        knuckle = np.array((armature.matrix_world @ bone.head)[:])
        # The knuckle hides in the palm, as far behind the gap between the fingers as on the mannequin.
        char_knuckle = char_tip + (char_gap - char_tip) * np.linalg.norm(knuckle - tip) / np.linalg.norm(gap - tip)
        turn = Vector(tip - knuckle).rotation_difference(Vector(char_tip - char_knuckle))
        pivot = Matrix.Translation(Vector(knuckle))
        bone.matrix = armature.matrix_world.inverted() @ pivot @ turn.to_matrix().to_4x4() @ pivot.inverted() @ armature.matrix_world @ bone.matrix
        tip = knuckle + np.array((turn @ Vector(tip - knuckle))[:])
        moves.append((char_knuckle, char_tip, knuckle - char_knuckle, tip - char_tip))
    bpy.context.view_layer.update()

    # Each point moves with the fingers nearest to it, fading out over the palm and the last 12 cm of the forearm. Over the
    # palm alone, short hands get stretched into paddles.
    chosen = np.flatnonzero(np.isin(char_dominant, segment(f"lowerarm_{side}", None)))
    points = char_points[chosen]
    total, shares = np.zeros_like(points), np.zeros(len(points))
    for start, end, first, last in moves:
        t = np.clip((points - start) @ (end - start) / ((end - start) @ (end - start)), 0, 1)[:, None]
        share = 1 / (np.linalg.norm(points - start - t * (end - start), axis=1) + .002) ** 4
        total += share[:, None] * (first + t * (last - first))
        shares += share
    palm = np.mean([(start - wrist) @ forward for start, *_ in moves[-4:]])
    fade = np.clip(((points - wrist) @ forward + .12) / (palm + .12), 0, 1)
    char_points[chosen] += (fade * fade * (3 - 2 * fade) / shares)[:, None] * total
    for index in chosen:
        character.data.vertices[index].co = char_points[index]
    character.data.update()
    return len(theirs)


def fit_mitten(side):
    """Lays the mannequin's middle finger through all of the character's fingers together. Returns which points follow which
    of its bones, or None if there are no fingers at all."""
    triangles = hand_triangles(character, char_dominant, side)
    points = np.unique(triangles)
    if not len(points):
        return None
    found = mitten(char_points[points], np.searchsorted(points, triangles), hand_frame(side)[0])
    if found is None:
        return None
    joints, shares = found
    for i, (joint, end) in enumerate(zip(joints, joints[1:]), 1):
        bone = armature.pose.bones[f"middle_0{i}_{side}"]
        head = armature.matrix_world @ bone.head
        # The last bone has no joint after it; it goes on as straight as the one before.
        way = armature.matrix_world @ armature.pose.bones[f"middle_0{i + 1}_{side}"].head - head if i < 3 else way
        turn = way.rotation_difference(Vector(end - joint))
        bone.matrix = (armature.matrix_world.inverted() @ Matrix.Translation(Vector(joint)) @ turn.to_matrix().to_4x4()
                       @ Matrix.Translation(-head) @ armature.matrix_world @ bone.matrix)
        way = turn @ way
        bpy.context.view_layer.update()
    return points, shares


stats["fingers"] = {side: fit_fingers(side) if open_handed else 0 for side in ("l", "r")}
mittens = {side: fit_mitten(side) for side in ("l", "r") if not stats["fingers"][side]}
transfer_weights()
keep_clothing_off_arms()

# On a hand without five separate fingers, the mannequin's finger weights tear it apart when an animation curls the fingers
# around a grip. All of its fingers follow the middle one instead, or without any the whole hand follows the hand bone.
for side, found in mittens.items():
    hand = character.vertex_groups[f"hand_{side}"]
    fingers = {character.vertex_groups[b.name].index for b in armature.data.bones[f"hand_{side}"].children_recursive
               if b.name in character.vertex_groups}
    for v in character.data.vertices:
        moved = sum(g.weight for g in v.groups if g.group in fingers)
        if moved:
            hand.add([v.index], moved, "ADD")
    for index in sorted(fingers, reverse=True):
        character.vertex_groups.remove(character.vertex_groups[index])
    if found:
        bones = [character.vertex_groups.new(name=f"middle_0{i}_{side}") for i in (1, 2, 3)]
        for index, shares in zip(found[0].tolist(), found[1]):
            whole = next((g.weight for g in character.data.vertices[index].groups if g.group == hand.index), 0)
            for bone, share in zip(bones, shares * whole):
                bone.add([index], share, "REPLACE")
            hand.add([index], whole * (1 - shares.sum()), "REPLACE")

# Adjacent vertices on loose clothing can pick opposite legs from the nearest surface. Blend along
# mesh edges, never across the gap between two limbs. Limit influences before measuring and exporting.
smooth_weights(repeat=2)
digits = {character.vertex_groups[b.name].index for side in ("l", "r") for b in armature.data.bones[f"hand_{side}"].children_recursive
          if b.name in character.vertex_groups}
lightly = [{g.group: g.weight for g in v.groups} for v in character.data.vertices]
smooth_weights(repeat=6)
# That much would spread every finger joint over its neighbours, and the fingers couldn't close anymore.
for v, light in zip(character.data.vertices, lightly):
    share = min(sum(weight for group, weight in light.items() if group in digits), 1)
    if share:
        heavy = {g.group: g.weight for g in v.groups}
        for group in light.keys() | heavy.keys():
            character.vertex_groups[group].add([v.index], share * light.get(group, 0) + (1 - share) * heavy.get(group, 0), "REPLACE")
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


def resize(factor):
    # The bones themselves, not a scale on the root: animations set that one back to 1.
    for data in (armature.data, character.data):
        data.transform(Matrix.Scale(factor, 4))


# Delivered at its own height. The checks after it look at every character at the mannequin's.
resize(1 / scale)
bpy.ops.export_scene.fbx(
    filepath=str(out / f"{name}_rigged.fbx"), use_selection=True, object_types={"ARMATURE", "MESH"},
    add_leaf_bones=False, bake_anim=False, mesh_smooth_type="FACE", path_mode="COPY", embed_textures=True,
    armature_nodetype="NULL", primary_bone_axis="Y", secondary_bone_axis="X",
)
resize(scale)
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
