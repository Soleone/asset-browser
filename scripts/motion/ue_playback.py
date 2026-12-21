"""Run only inside the disposable MotionProof UE project. Import once, then reload to sample."""
import json
import math
from pathlib import Path

import unreal as ue

def stock_checks(clip, component, take, frames):
    # Keep stored clips travelling. Test extraction on the reloaded object in memory only.
    assert not clip.get_editor_property('enable_root_motion') and not clip.get_editor_property('force_root_lock')
    drift = None
    if take in ('Take17', 'Take41'):
        foot = 'ball_l' if take == 'Take17' else 'ball_r'
        drift = max(10 * math.dist(f[foot][:2], frames[30][foot][:2]) for f in frames[30:40])
        assert drift < 1, drift
    # Manny faces +Y. A -90 degree mesh yaw maps that travel to actor +X.
    component.set_world_rotation(ue.Rotator(roll=0, pitch=0, yaw=-90), False, False)
    end = component.get_socket_location('root')
    component.set_world_rotation(ue.Rotator(), False, False)
    x, y, z = frames[-1]['root']
    if drift is not None:
        assert end.x > 0
    assert math.dist([end.x, end.y, end.z], [y, -x, z]) < .1
    clip.set_editor_property('enable_root_motion', True)
    options = ue.AnimPoseEvaluationOptions()
    options.set_editor_property('evaluation_type', ue.AnimDataEvalType.COMPRESSED)
    options.extract_root_motion = True
    options.incorporate_root_motion_into_pose = False
    worst = 0
    for i, frame in enumerate(frames):
        pose = ue.AnimPoseExtensions.get_anim_pose_at_time(clip, i / 30, options)
        for name, point in frame.items():
            v = pose.get_bone_pose(name, ue.AnimPoseSpaces.WORLD).translation
            expected = [a - b for a, b in zip(point, frame['root'])]
            worst = max(worst, 10 * math.dist([v.x, v.y, v.z], expected))
    assert worst < 1, worst
    return dict(blend_drift_mm=drift, actor_end_cm=[end.x, end.y, end.z], extracted_pose_error_mm=worst)


project = Path(ue.Paths.convert_relative_path_to_full(ue.Paths.get_project_file_path()))
assert project.name == 'MotionProof.uproject' and (project.parent / 'disposable.txt').is_file()
folder = project.parent.parent
manifest = project.parent / 'imports.json'
stock = (project.parent / 'stock.txt').is_file()
target = '/Game/Characters/Mannequins/Meshes/SKM_Manny'
takes = sorted(path.stem for path in folder.glob('Motion*.fbx'))
if takes:
    assert stock and len(takes) <= 4 and takes == [f'Motion{i+1:02}' for i in range(len(takes))]
else:
    takes = ['Take17', 'Take41']
if not manifest.exists():
    imports = {}
    skeleton = None
    if stock:
        mesh = ue.load_asset(target)
        skeleton = mesh.get_editor_property('skeleton')
        assert skeleton.get_path_name() == '/Game/Characters/Mannequins/Meshes/SK_Mannequin.SK_Mannequin'
    for take in takes:
        task = ue.AssetImportTask()
        task.filename = str(folder / f'{take}.fbx')
        task.destination_path = f'/Game/{take}'
        task.automated = True
        task.save = False
        options = ue.FbxImportUI()
        options.import_as_skeletal = True
        options.import_mesh = True
        options.mesh_type_to_import = ue.FBXImportType.FBXIT_SKELETAL_MESH
        options.import_animations = True
        options.import_materials = False
        options.import_textures = False
        options.create_physics_asset = False
        if skeleton:
            options.skeleton = skeleton
        if stock:
            options.set_editor_property('automated_import_should_detect_type', False)
            options.import_mesh = False
            options.mesh_type_to_import = ue.FBXImportType.FBXIT_ANIMATION
        task.options = options
        ue.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
        assets = [ue.load_asset(str(path)) for path in task.imported_object_paths]
        ue.log(f'MotionProof imported: {assets}')
        if stock:
            clip, = assets
        else:
            # The legacy factory reports only the mesh, not the secondary assets.
            mesh, = [obj for obj in assets if isinstance(obj, ue.SkeletalMesh)]
            clip = ue.load_asset(f'/Game/{take}/{take}_Anim')
            skeleton = mesh.get_editor_property('skeleton')
        assert isinstance(clip, ue.AnimSequence) and clip.get_editor_property('skeleton') == skeleton
        for asset in ((clip,) if stock else (skeleton, mesh, clip)):
            assert ue.EditorAssetLibrary.save_loaded_asset(asset, only_if_is_dirty=False)
        imports[take] = [mesh.get_path_name(), clip.get_path_name()]
    manifest.write_text(json.dumps(imports))
else:
    actors = ue.get_editor_subsystem(ue.EditorActorSubsystem)
    actor = actors.spawn_actor_from_class(ue.SkeletalMeshActor, ue.Vector(0, 0, 0), transient=True)
    component = actor.skeletal_mesh_component
    results = {}
    for take, (mesh_path, clip_path) in json.loads(manifest.read_text()).items():
        mesh = ue.load_asset(mesh_path)
        clip = ue.load_asset(clip_path)
        assert mesh.get_editor_property('skeleton') == clip.get_editor_property('skeleton')
        oracle = json.loads((folder / f'{take}.json').read_text())
        options = ue.AnimPoseEvaluationOptions()
        options.set_editor_property('evaluation_type', ue.AnimDataEvalType.COMPRESSED)
        component.set_skeletal_mesh_asset(mesh)
        component.play_animation(clip, False)
        samples = []
        playback = []
        for i in range(len(oracle)):
            # No world tick in a commandlet. Rebind the same mesh to refresh cached sockets.
            component.set_position(i / 30, False)
            component.set_skeletal_mesh_asset(None)
            component.set_skeletal_mesh_asset(mesh)
            locations = {}
            for name in oracle[0]:
                v = component.get_socket_location(name)
                locations[name] = [v.x, v.y, v.z]
            playback.append(locations)
            pose = ue.AnimPoseExtensions.get_anim_pose_at_time(clip, i / 30, options)
            sample = {}
            for name in oracle[0]:
                v = pose.get_bone_pose(name, ue.AnimPoseSpaces.WORLD).translation
                sample[name] = [v.x, v.y, v.z]
            samples.append(sample)
        assert len(pose.get_bone_names()) == 161
        assert abs(clip.get_play_length() - (len(oracle) - 1) / 30) < 1e-5
        # Blender metres to left-handed Unreal centimetres. Fail above 1 mm.
        errors = {}
        for label, frames in [('compressed', samples), ('component', playback)]:
            errors[label] = max(10 * math.dist(frame[name], [100*x, -100*y, 100*z])
                                for frame, expected in zip(frames, oracle, strict=True)
                                for name, (x, y, z) in expected.items())
            assert errors[label] < 1, (take, label, errors)
        results[take] = dict(duration=clip.get_play_length(), skeleton=clip.get_editor_property('skeleton').get_path_name(),
                             bones=len(pose.get_bone_names()), max_mm=errors, samples=samples, playback=playback)
        if stock:
            assert mesh_path == target + '.SKM_Manny'
            results[take]['stock'] = stock_checks(clip, component, take, playback)
    actors.destroy_actor(actor)
    assert sorted(results) == takes and len({r['skeleton'] for r in results.values()}) == 1
    (project.parent / 'poses.json').write_text(json.dumps(results))
