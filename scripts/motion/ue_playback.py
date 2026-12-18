"""Run only inside the disposable MotionProof UE project. Import once, then reload to sample."""
import json
import math
from pathlib import Path

import unreal as ue

project = Path(ue.Paths.convert_relative_path_to_full(ue.Paths.get_project_file_path()))
assert project.name == 'MotionProof.uproject' and (project.parent / 'disposable.txt').is_file()
folder = project.parent.parent
manifest = project.parent / 'imports.json'
if not manifest.exists():
    imports = {}
    skeleton = None
    for take in ('Take17', 'Take41'):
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
        task.options = options
        ue.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
        assets = [ue.load_asset(str(path)) for path in task.imported_object_paths]
        ue.log(f'MotionProof imported: {assets}')
        # The legacy factory reports only the mesh, not the secondary assets.
        mesh, = [obj for obj in assets if isinstance(obj, ue.SkeletalMesh)]
        clip = ue.load_asset(f'/Game/{take}/{take}_Anim')
        assert isinstance(clip, ue.AnimSequence)
        skeleton = mesh.get_editor_property('skeleton')
        for asset in (skeleton, mesh, clip):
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
    actors.destroy_actor(actor)
    assert len(results) == 2 and len({r['skeleton'] for r in results.values()}) == 1
    (project.parent / 'poses.json').write_text(json.dumps(results))
