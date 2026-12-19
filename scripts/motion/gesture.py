"""Blender-only gesture ablations. Keep native joints and reimport both delivery formats."""
import hashlib
import json

import bpy
import numpy as np


def landmarks():
    names = {'pelvis': 'Hips', 'head': 'Head'}
    for side, prefix in [('l', 'Left'), ('r', 'Right')]:
        for part, joint in [('upperarm', 'Arm'), ('lowerarm', 'ForeArm'), ('hand', 'Hand'),
                            ('thigh', 'Leg'), ('calf', 'Shin'), ('foot', 'Foot'), ('ball', 'ToeBase')]:
            names[f'{part}_{side}'] = prefix + joint
        for finger in ['index', 'middle', 'ring', 'pinky']:
            for i in (1, 2, 3):
                names[f'{finger}_0{i}_{side}'] = f'{prefix}Hand{finger.title()}{i+1}'
    return names


def sample(rig, count, start=1):
    tracks = {key: [] for key in landmarks()}
    for frame in range(start, start + count):
        bpy.context.scene.frame_set(frame)
        for key, values in tracks.items():
            values.append(tuple(rig.matrix_world @ rig.pose.bones[key].head))
    return {key: np.array(values) for key, values in tracks.items()}


def native(stem):
    joints = [line.split()[1] for line in stem.with_suffix('.bvh').read_text().splitlines()
              if line.strip().startswith('JOINT ')]
    with np.load(stem.with_suffix('.npz')) as data:
        positions = data['posed_joints']
        rotations = data['local_rot_mats']
    assert len(joints) == positions.shape[1] == 77
    varying = [key for key, span in zip(joints, np.ptp(rotations, axis=0).max((1, 2))) if span > 1e-5]
    return {k: positions[:, joints.index(v)][:, [0, 2, 1]] * [1, -1, 1]
            for k, v in landmarks().items()}, varying


def reload_clip(path, expected):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = 30
    if path.suffix == '.glb':
        bpy.ops.import_scene.gltf(filepath=str(path))
    else:
        bpy.ops.import_scene.fbx(filepath=str(path), anim_offset=0)
    rig, = [o for o in bpy.context.scene.objects if o.type == 'ARMATURE']
    first, last = rig.animation_data.action.frame_range
    count = len(expected['head'])
    assert round(last - first) + 1 == count, (path, first, last)
    actual = sample(rig, count, round(first))
    error = max(np.linalg.norm(actual[k] - v, axis=1).max() for k, v in expected.items()) * 1000
    print(path, 'max mm', error, flush=True)
    assert error < 0.1, path
    return error


def compare(source, review, out, rig, retarget, bake, evaluate):
    manifest = json.loads((review / 'review.json').read_text())
    recipe = json.loads((source / 'job.json').read_text())
    assert manifest['source'] == source.name and manifest['id'] == review.name
    hashes, reports, reloads = {}, {}, []

    def fingerprint(path):
        hashes[str(path)] = hashlib.sha256(path.read_bytes()).hexdigest()
        return hashes[str(path)]

    fingerprint(review / 'review.json')
    fingerprint(source / 'job.json')
    for clip, stem in zip(manifest['clips'], recipe['sources'], strict=True):
        stats = clip['stats']
        name = clip['name']
        assert stats['source'] == stem and stats['job'] == source.name and stats['wrist_limit_deg'] == 18
        base = review / 'clips' / name
        file = source / stem
        for ext in ['.npz', '.bvh']:
            fingerprint(file.with_suffix(ext))
        for ext in ['glb', 'fbx']:
            assert fingerprint(base.with_suffix('.' + ext)) == clip[ext]
        fingerprint(base.with_suffix('.json'))
        original, varying = native(file)
        np.savez(out / f'{name}-native.npz', **original)
        reports[name] = {'varying': varying}
        for stage, arms, wrist in [('neutral', False, False), ('wrist', False, True),
                                   ('arms', True, False), ('published', True, True)]:
            poses, contacts, _ = retarget(file.with_suffix('.bvh'), stats['clearance_deg'] if arms else 0,
                                          stats['forward_deg'] if arms else 0, limit_wrist=wrist)
            bake(name + stage, poses)
            reports[name][stage] = evaluate(name + stage, len(poses), contacts)
            tracks = sample(rig, len(poses))
            np.savez(out / f'{name}-{stage}.npz', **tracks)
        assert reports[name]['published']['hand_overlap_frames'] == stats['hand_overlap_frames']
        oracle = json.loads(base.with_suffix('.json').read_text())
        for key in oracle[0].keys() & tracks.keys():
            np.testing.assert_allclose(tracks[key], [row[key] for row in oracle], atol=1e-5)
        reloads.append((name, base, tracks))
    for name, base, tracks in reloads:
        for ext in ['.glb', '.fbx']:
            reports[name][ext + '_max_mm'] = reload_clip(base.with_suffix(ext), tracks)
    (out / 'evidence.json').write_text(json.dumps({'hashes': hashes, 'reports': reports}, indent=2, allow_nan=False))
