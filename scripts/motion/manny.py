"""Map Kimodo standard T-pose BVHs onto the full catalog Manny and sample the result."""
import json
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree

args = sys.argv[sys.argv.index('--') + 1:]
diagnose = args[0] == '--gesture'
stage = args[0][2:] if args[0] in ('--neutral', '--poses', '--targeted') else None
job = diagnose or stage is not None or args[0] == '--job'
if job:
    import hashlib
    sys.path.insert(0, str(Path(__file__).parent))
    from generate import ROOT, TARGET, validate

    legacy_job = False
    loop_job = False
    wrist_limit = 60.0
    wrist_explicit = False
    if '--legacy' in args:
        args.remove('--legacy')
        legacy_job = True
        wrist_limit = 18.0
        wrist_explicit = True
    if '--loop' in args:
        args.remove('--loop')
        loop_job = True
        if legacy_job:
            raise ValueError('--loop cannot be combined with --legacy')
    if '--wrist-limit' in args:
        idx = args.index('--wrist-limit')
        raw_limit = args[idx + 1]
        del args[idx:idx + 2]
        wrist_limit = None if raw_limit.lower() in ('none', 'off', '0') else float(raw_limit)
        wrist_explicit = True
        if wrist_limit is not None and wrist_limit <= 0:
            raise ValueError('Expected positive --wrist-limit in degrees, or none')
    if diagnose:
        review = Path(args.pop())
    if stage in ('poses', 'targeted'):
        from gesture_control import apply
        trial = args.pop()
        plan = json.loads(Path(args.pop()).read_text())
    _, source, out = args
    source, out = Path(source), Path(out)
    folder = ROOT / 'runs/M07'
    if hashlib.sha256((folder / 'walk.glb').read_bytes()).hexdigest() != '375409261c2c2429facce45ab0d78cc82ee765c5e1210a3efc033f5e4675c3c8':
        raise ValueError('Unexpected Manny bind fixture')
    recipe = json.loads((source / 'job.json').read_text())
    count = recipe['takes']
    stems = ['source'] if count == 1 else [f'source/source_{i:02}' for i in range(count)]
    if not (recipe['status'] == 'completed' and recipe['id'] == source.name and recipe['local_evaluation'] is True
            and recipe['target'] == 'SKM_Manny' and recipe['targetHashes'] == TARGET and recipe['fps'] == 30
            and 1 <= count <= 4 and recipe['sources'] == stems and recipe['duration'] in range(2, 7)):
        raise ValueError('Expected a completed full Manny job')
    for stem in stems:
        validate(source / stem, recipe['duration'] * 30)
else:
    folder, out = map(Path, args)
out.mkdir()
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 30
bpy.ops.import_scene.gltf(filepath=str(folder / 'walk.glb'))
rig, = [o for o in scene.objects if o.type == 'ARMATURE']
mesh, = [o for o in scene.objects if o.type == 'MESH' and o.find_armature() == rig]
assert len(rig.data.bones) == 161
mapping = {'pelvis': 'Hips', 'spine_01': 'Spine1', 'spine_02': 'Spine2', 'spine_03': 'Chest',
           'neck_01': 'Neck1', 'neck_02': 'Neck2', 'head': 'Head'}
children = {}
for side, prefix in [('l', 'Left'), ('r', 'Right')]:
    for chain in [(('clavicle', 'Shoulder'), ('upperarm', 'Arm'), ('lowerarm', 'ForeArm'), ('hand', 'Hand')),
                  (('thigh', 'Leg'), ('calf', 'Shin'), ('foot', 'Foot'), ('ball', 'ToeBase'))]:
        names = [f'{name}_{side}' for name, _ in chain]
        children.update(zip(names, names[1:]))
        for name, (_, joint) in zip(names, chain):
            mapping[name] = prefix + joint


def rest(armature, name):
    return armature.data.bones[name].head_local


def leg_length(armature, names):
    return sum((rest(armature, a) - rest(armature, b)).length for a, b in zip(names, names[1:]))


def palm_frame(armature, wrist, middle, index, pinky):
    forward = (rest(armature, middle) - rest(armature, wrist)).normalized()
    normal = forward.cross(rest(armature, index) - rest(armature, pinky)).normalized()
    return Matrix((forward, normal.cross(forward), normal)).transposed().to_quaternion()


def retarget(file, clearance, forward=0, *, limit_wrist=job):
    bpy.ops.import_anim.bvh(filepath=str(file), axis_forward='-Z', axis_up='Y', global_scale=.01)
    src = bpy.context.object
    data = np.load(file.with_suffix('.npz'))
    scale = leg_length(rig, ['thigh_l', 'calf_l', 'foot_l']) / leg_length(src, ['LeftLeg', 'LeftShin', 'LeftFoot'])
    # Align each limb's rest direction before applying source world rotations.
    correction = {}
    for name, child in children.items():
        a = rest(rig, child) - rest(rig, name)
        b = rest(src, mapping[child]) - rest(src, mapping[name])
        correction[name] = a.rotation_difference(b)
    # The hand has no mapped child. Use knuckles to recover palm direction and roll.
    for side, prefix in [('l', 'LeftHand'), ('r', 'RightHand')]:
        target = palm_frame(rig, f'hand_{side}', f'middle_01_{side}', f'index_01_{side}', f'pinky_01_{side}')
        source = palm_frame(src, prefix, prefix + 'Middle2', prefix + 'Index2', prefix + 'Pinky2')
        correction[f'hand_{side}'] = source @ target.inverted()
    travel = data['smooth_root_pos'][:, [0, 2]] * [scale, -scale]
    travel -= travel[0].copy()
    poses = []
    for i, xy in enumerate(travel):
        scene.frame_set(i + 1)
        delta = {'root': Quaternion()}
        local = {}
        for bone in rig.data.bones:
            if bone.name == 'root':
                continue
            parent = delta[bone.parent.name]
            if bone.name not in mapping:
                delta[bone.name] = parent
                continue
            joint = src.pose.bones[mapping[bone.name]]
            rotation = joint.matrix.to_quaternion() @ joint.bone.matrix_local.to_quaternion().inverted()
            delta[bone.name] = rotation @ correction.get(bone.name, Quaternion())
            if clearance and bone.name.startswith(('upperarm_', 'lowerarm_', 'hand_')):
                axis = delta['spine_03'] @ Vector((0, 1, 0))
                angle = np.radians(-clearance if bone.name.endswith('_l') else clearance)
                delta[bone.name] = Quaternion(axis, angle) @ delta[bone.name]
                if forward:
                    lift = delta['spine_03'] @ Vector((1, 0, 0))
                    delta[bone.name] = Quaternion(lift, np.radians(-forward)) @ delta[bone.name]
            # Limit wrist flexion without discarding palm roll.
            # Boolean True keeps the legacy 18 deg clamp used by M12-M19 replays.
            max_wrist = 18.0 if limit_wrist is True else (limit_wrist or None)
            if max_wrist is not None and bone.name.startswith('hand_'):
                wrist = rest(rig, bone.name)
                forearm = parent @ (wrist - rest(rig, bone.parent.name))
                palm = delta[bone.name] @ (rest(rig, 'middle_01_' + bone.name[-1]) - wrist)
                align = palm.rotation_difference(forearm)
                if align.angle > np.radians(max_wrist):
                    delta[bone.name] = Quaternion(align.axis, align.angle - np.radians(max_wrist)) @ delta[bone.name]
            bind = bone.matrix_local.to_quaternion()
            local[bone.name] = bind.inverted() @ parent.inverted() @ delta[bone.name] @ bind
        root = Vector((*xy, 0))
        pelvis = src.pose.bones['Hips'].head * scale - root - rest(rig, 'pelvis')
        # Transfer vertical displacement, not the source hip socket height.
        pelvis.z = (src.pose.bones['Hips'].head.z - rest(src, 'Hips').z) * scale
        poses.append((root, pelvis, local))
    source_action = src.animation_data.action
    bpy.data.objects.remove(src, do_unlink=True)
    bpy.data.actions.remove(source_action)
    return poses, data['foot_contacts'][:, [1, 4]], scale


def transition(idle, walk, contacts):
    # A mid-air crossfade can drive the support foot through the floor.
    start = next(i for i in range(len(walk) - 9) if contacts[i:i + 10].all(axis=0).any())
    walk = walk[start:]
    result = idle[:30]
    position = result[-1][0].copy()
    for i, (root, hips, rotations) in enumerate(walk):
        u = min(i / 9, 1)
        weight = u ** 2 * (3 - 2 * u)
        if i:
            position = position + (root - walk[i - 1][0]) * weight
        if i < 10:
            _, old_hips, old = idle[30 + i]
            hips = old_hips.lerp(hips, weight)
            rotations = {k: old[k].slerp(q, weight) for k, q in rotations.items()}
        result.append((position, hips, rotations))
    return result, start


def bake(name, poses):
    action = bpy.data.actions.new(name)
    rig.animation_data.action = action
    previous = {}
    for frame, (root, pelvis, rotations) in enumerate(poses, 1):
        for key, shift in [('root', root), ('pelvis', pelvis)]:
            bone = rig.pose.bones[key]
            bone.location = bone.bone.matrix_local.to_quaternion().inverted() @ shift
            bone.keyframe_insert('location', frame=frame)
        for key, q in rotations.items():
            bone = rig.pose.bones[key]
            if key in previous and previous[key].dot(q) < 0:
                q = -q
            previous[key] = q
            bone.rotation_quaternion = q
            bone.keyframe_insert('rotation_quaternion', frame=frame)
    action.use_fake_user = True


def support_blend(side):
    # Translate the character to pin the supporting toe during the crossfade.
    # Carry the resulting horizontal offset through the rest of the take.
    root = rig.pose.bones['root']
    inverse = root.bone.matrix_local.to_quaternion().inverted()
    hips = rig.pose.bones['pelvis']
    local_up = hips.bone.matrix_local.to_quaternion().inverted() @ Vector((0, 0, 1))
    frames = []
    for frame in range(31, scene.frame_end + 1):
        scene.frame_set(frame)
        toe = rig.pose.bones[f'ball_{side}'].head.copy()
        if frame == 31:
            anchor = toe
        if frame <= 40:
            correction = anchor - toe
            obj = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
            correction.z = 0
            lift = max(0, -min(v.co.z for v in obj.data.vertices))
        else:
            lift = 0
        frames.append((frame, root.location + inverse @ correction, hips.location + local_up * lift))
    for frame, location, pelvis in frames:
        if frame <= 40:
            hips.location = pelvis
            hips.keyframe_insert('location', frame=frame)
        root.location = location
        root.keyframe_insert('location', frame=frame)


def region_faces(prefixes):
    # Only triangles fully assigned by dominant weight to the region.
    groups = [mesh.vertex_groups[max(v.groups, key=lambda g: g.weight).group].name for v in mesh.data.vertices]
    selected = [g.startswith(prefixes) for g in groups]
    return [p.vertices[:] for p in mesh.data.polygons if all(selected[i] for i in p.vertices)]


hand_faces = region_faces(('hand', 'index', 'middle', 'ring', 'thumb', 'pinky'))
body_faces = region_faces(('pelvis', 'spine', 'thigh', 'calf'))
head_faces = region_faces(('neck', 'head'))
assert hand_faces and body_faces and head_faces


def evaluate(name, count, contacts=None, side=None):
    bones = rig.pose.bones
    tracks, shoulders, surfaces = [], [], []
    bends, intersections, head_intersections = [], [], []
    check_head = job and not legacy_job
    for frame in range(count):
        scene.frame_set(frame + (name != 'reference'))
        tracks.append([bones[k].head[:] for k in ['root', 'ball_l', 'ball_r', 'hand_l', 'hand_r', 'head']])
        shoulders.append([bones[k].matrix.to_quaternion()[:] for k in ['upperarm_l', 'upperarm_r']])
        for suffix in ('l', 'r'):
            elbow, wrist, knuckle = [bones[f'{part}_{suffix}'].head for part in ('lowerarm', 'hand', 'middle_01')]
            bends.append(np.degrees((wrist - elbow).angle(knuckle - wrist)))
        obj = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
        verts = np.empty(len(obj.data.vertices) * 3, dtype=np.float32)
        obj.data.vertices.foreach_get('co', verts)
        verts = verts.reshape(-1, 3)
        coords = verts.tolist()
        hands = BVHTree.FromPolygons(coords, hand_faces, all_triangles=True)
        body = BVHTree.FromPolygons(coords, body_faces, all_triangles=True)
        if hands.overlap(body):
            intersections.append(frame)
        if check_head and hands.overlap(BVHTree.FromPolygons(coords, head_faces, all_triangles=True)):
            head_intersections.append(frame)
        if job:
            surfaces.append(verts[:, 2].min())
        elif frame % 2 == 0:
            surfaces.append(verts - np.array(bones['root'].head, dtype=np.float32))
    surfaces = np.array(surfaces)
    if not job:
        np.save(out / f'{name}.npy', surfaces)
    x, q = np.array(tracks), np.array(shoulders)
    steps = abs((q[1:] * q[:-1]).sum(2))
    relative = x - x[:, :1]
    result = dict(surface_min_m=float(surfaces.min() if job else surfaces[:, :, 2].min()), travel_m=np.linalg.norm(x[-1, 0] - x[0, 0]),
                  shoulder_step_deg=np.degrees(2 * np.arccos(np.clip(steps, 0, 1))).max(),
                  seam_m=np.linalg.norm(relative[-1] - relative[0], axis=1).max(),
                  hand_peak_m=x[:, 3:5, 2].max(), toe_min_m=x[:, 1:3, 2].min())
    result.update(wrist_median_deg=np.median(bends), hand_overlap_frames=intersections)
    if check_head:
        result['head_overlap_frames'] = head_intersections
    if side:
        support = x[30:40, 1 if side == 'l' else 2, :2]
        result['blend_drift_mm'] = np.linalg.norm(support - support[0], axis=1).max() * 1000
    if contacts is not None:
        moving = np.linalg.norm(np.diff(x[:, 1:3, :2], axis=0), axis=2)
        drift = moving[contacts[1:] & contacts[:-1]]
        if drift.size:
            result.update(contact_p95_mm=np.percentile(drift, 95) * 1000, contact_max_mm=drift.max() * 1000)
        else:
            result.update(contact_p95_mm=None, contact_max_mm=None)
    return result


metrics = {}
if not job:
    np.save(out / 'faces.npy', np.array([p.vertices[:] for p in mesh.data.polygons], dtype=np.int32))
    metrics['reference'] = evaluate('reference', 83)
rig.animation_data_clear()
rig.animation_data_create()
for bone in rig.pose.bones:
    bone.rotation_mode = 'QUATERNION'
    bone.location = (0, 0, 0)
    bone.rotation_quaternion = Quaternion()
    bone.scale = (1, 1, 1)
if diagnose:
    from gesture import compare
    compare(source, review, out, rig, retarget, bake, evaluate)
elif stage:
    from gesture import native, sample
    for index, stem in enumerate(stems, 1):
        name = f'Motion{index:02}'
        original, varying = native(source / stem)
        np.savez(out / f'{name}-native.npz', **original)
        poses, contacts, scale = retarget((source / stem).with_suffix('.bvh'), 0, limit_wrist=False)
        if stage != 'neutral':
            apply(rig, poses, plan, trial, stage == 'targeted')
        bake(name, poses)
        metrics[name] = evaluate(name, len(poses), contacts) | {'source': stem, 'job': source.name, 'scale': scale}
        np.savez(out / f'{name}-{stage}.npz', **sample(rig, len(poses)))
        metrics[name]['varying'] = varying
    evidence = {'reports': metrics, 'stages': ['native', stage]}
    if stage != 'neutral':
        evidence.update(plan=plan, trial=trial)
    (out / 'evidence.json').write_text(json.dumps(evidence, allow_nan=False))
elif job:
    from grounding import (
        clamp_hands_to_floor,
        dominant_group_names,
        ground_feet,
        hand_vertex_indices,
        region_faces as dom_region_faces,
        region_vertex_indices,
        resolve_hand_collisions,
    )
    dom_names = None if legacy_job else dominant_group_names(mesh)
    foot_idx = None if legacy_job else {
        sd: region_vertex_indices(mesh, (f'foot_{sd}', f'ball_{sd}'), dom_names=dom_names) for sd in ('l', 'r')
    }
    hand_idx = None if legacy_job else {sd: hand_vertex_indices(mesh, sd, dom_names=dom_names) for sd in ('l', 'r')}
    hand_side_faces = None if legacy_job else {
        sd: dom_region_faces(mesh, ('hand', 'index', 'middle', 'ring', 'thumb', 'pinky'), suffix=f'_{sd}', dom_names=dom_names)
        for sd in ('l', 'r')
    }
    collision_faces = None if legacy_job else (body_faces + head_faces)
    for index, stem in enumerate(stems, 1):
        name = f'Motion{index:02}'
        loop_meta = None
        if loop_job:
            from looping import bvh_joint_names, close_loop, find_loop_window
            src_npz = np.load((source / stem).with_suffix('.npz'), allow_pickle=False)
            loop_meta = find_loop_window(
                src_npz['posed_joints'], src_npz['smooth_root_pos'], bvh_joint_names((source / stem).with_suffix('.bvh'))
            )
            src_npz.close()
        # Keep the least altered collision-free action. Non-legacy mode starts from minimal
        # clearance=5, resolves torso/head/neck overlaps per frame via outward shoulder swing,
        # and falls back to 18 deg wrist clamp only if overlaps remain.
        limits = [wrist_limit] if wrist_explicit else [wrist_limit, 18.0]
        ladder = [(5, 0), (14, 0), (5, 24), (5, 36)] if legacy_job else [(5, 0)]
        best = None
        best_coll_res = None
        for current_limit in limits:
            for clearance, forward in ladder:
                poses, contacts, scale = retarget((source / stem).with_suffix('.bvh'), clearance, forward, limit_wrist=current_limit)
                if loop_meta is not None:
                    poses, contacts, blend_f = close_loop(poses, contacts, loop_meta['start'], loop_meta['end'])
                    loop_meta['blend_frames'] = blend_f
                bake(name, poses)
                action = rig.animation_data.action
                lifted_feet = None
                lifted_hands = None
                coll_res = None
                if not legacy_job:
                    # Ground feet first so leg IK never pushes a thigh into a swinging hand,
                    # then lock stance foot horizontally during loop blend,
                    # then resolve hand-body/head overlaps, then clamp hands above the floor.
                    lifted_feet = ground_feet(rig, mesh, 1, len(poses), foot_indices=foot_idx)
                    if loop_meta is not None:
                        from looping import lock_blend_stance
                        loop_meta['blend_root_shift_mm'] = round(
                            lock_blend_stance(rig, contacts, loop_meta['blend_frames']) * 1000, 3
                        )
                    coll_res = resolve_hand_collisions(
                        rig, mesh, 1, len(poses), collision_faces, hand_side_faces
                    )
                    if any(not cleared for side_v in coll_res.values() for _, _, cleared in side_v):
                        coll_res2 = resolve_hand_collisions(
                            rig, mesh, 1, len(poses), collision_faces, hand_side_faces, max_deg=16.0
                        )
                        for sd in ('l', 'r'):
                            merged = {f: [deg, cl] for f, deg, cl in coll_res[sd]}
                            for f, deg, cl in coll_res2[sd]:
                                if f in merged:
                                    merged[f] = [round(merged[f][0] + deg, 2), cl]
                                else:
                                    merged[f] = [deg, cl]
                            coll_res[sd] = [(f, d, c) for f, (d, c) in sorted(merged.items())]
                    lifted_hands = clamp_hands_to_floor(rig, mesh, 1, len(poses), hand_indices=hand_idx)
                report = evaluate(name, len(poses), contacts)
                ov_count = len(report['hand_overlap_frames']) + len(report.get('head_overlap_frames', []))
                best_ov_count = (
                    len(metrics[name]['hand_overlap_frames']) + len(metrics[name].get('head_overlap_frames', []))
                    if best else None
                )
                if best and ov_count >= best_ov_count:
                    bpy.data.actions.remove(action)
                    continue
                if best:
                    bpy.data.actions.remove(best)
                best = action
                best.name = name
                best_coll_res = (coll_res, lifted_feet, lifted_hands)
                metrics[name] = report | {
                    'source': stem, 'job': source.name, 'scale': scale, 'clearance_deg': clearance,
                    'forward_deg': forward, 'wrist_limit_deg': current_limit,
                    'loop_verified': loop_meta is not None and report['seam_m'] < 0.02,
                }
                if loop_meta is not None:
                    metrics[name]['loop'] = loop_meta
                if ov_count == 0:
                    break
            if (len(metrics[name]['hand_overlap_frames']) + len(metrics[name].get('head_overlap_frames', []))) == 0:
                break
        rig.animation_data.action = best
        rig.animation_data.action_slot = best.slots[0]
        if not legacy_job:
            coll_res, lifted_feet, lifted_hands = best_coll_res
            if loop_meta is not None:
                metrics[name]['loop_verified'] = bool(metrics[name]['seam_m'] < 0.02)
            metrics[name]['floor_lifted_frames'] = len(lifted_feet['pelvis'])
            metrics[name]['floor_max_lift_mm'] = round(max((dz for _, dz in lifted_feet['pelvis']), default=0.0) * 1000, 3)
            metrics[name]['leg_floor_lifted_frames'] = {sd: len(lifted_feet[sd]) for sd in ('l', 'r')}
            metrics[name]['leg_floor_max_lift_mm'] = {
                sd: round(max((dz for _, dz, _ in lifted_feet[sd]), default=0.0) * 1000, 3) for sd in ('l', 'r')
            }
            metrics[name]['hand_floor_lifted_frames'] = {sd: len(v) for sd, v in lifted_hands.items()}
            metrics[name]['hand_floor_max_lift_mm'] = {
                sd: round(max((dz for _, dz, _ in v), default=0.0) * 1000, 3) for sd, v in lifted_hands.items()
            }
            metrics[name]['collision_swing_frames'] = {sd: len(v) for sd, v in (coll_res or {'l': [], 'r': []}).items()}
            metrics[name]['collision_max_swing_deg'] = {
                sd: round(max((deg for _, deg, _ in v), default=0.0), 2) for sd, v in (coll_res or {'l': [], 'r': []}).items()
            }

for seed in (() if job else (17, 41)):
    takes = {}
    for kind in ('idle', 'walk', 'swing'):
        name = f'{kind}-{seed}'
        poses, contacts, scale = retarget(folder / f'{name}.bvh', {'idle': 14, 'walk': 5, 'swing': 0}[kind])
        takes[kind] = poses, contacts
        bake(name, poses)
        metrics[name] = evaluate(name, len(poses), contacts) | {'scale': scale}
    name = f'transition-{seed}'
    poses, start = transition(takes['idle'][0], *takes['walk'])
    bake(name, poses)
    scene.frame_end = len(poses)
    side = 'l' if takes['walk'][1][start:start + 10, 0].all() else 'r'
    support_blend(side)
    metrics[name] = evaluate(name, len(poses), side=side) | {'walk_start': start, 'support': side}
if not diagnose:
    scene.frame_start, scene.frame_end = 1, len(poses)
    scene.frame_set(1)
    bpy.ops.wm.save_as_mainfile(filepath=str(out / 'manny.blend'))
    (out / 'metrics.json').write_text(json.dumps(metrics, indent=2, allow_nan=False) + '\n')
