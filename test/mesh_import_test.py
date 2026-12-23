"""Generated import receipts and editor log attribution."""
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch


class ImportTest(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).resolve().parents[1] / 'unreal/import_generated.py'
        spec = importlib.util.spec_from_file_location('import_generated', path)
        importer = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, unreal=object()):
            spec.loader.exec_module(importer)
        self.importer = importer

    def test_baseline_covers_only_one_complete_generated_import(self):
        with tempfile.TemporaryDirectory() as root:
            saved = Path(root) / 'Saved'
            folder = Path(root) / 'chest'
            folder.mkdir()
            names = ['chest', 'M_GeneratedPBR', 'M_winner_5000']
            names.extend('T_winner_5000_' + name for name in ['BaseColor', 'Normal', 'Metallic', 'Roughness', 'Emissive'])
            for name in names:
                (folder / (name + '.uasset')).write_bytes(name.encode())
            item = dict(masterId='id', sha256='fbx', to='/Game/Generated/Test/chest', kind='static-mesh')
            args = saved, folder, item, 'chest', 'M_winner_5000', False
            self.importer.record_import(*args)
            receipt, = saved.rglob('*.json')
            original = receipt.read_bytes()
            data = json.loads(original)
            self.assertEqual(data['masterId'], 'id')
            self.assertEqual(data['packages'], {n + '.uasset': sha256(n.encode()).hexdigest() for n in names})
            for extra in (True, False):
                path = folder / 'artist.uasset'
                if extra:
                    path.touch()
                else:
                    path.unlink()
                    (folder / 'chest.uasset').unlink()
                with self.assertRaisesRegex(ValueError, 'package set'):
                    self.importer.record_import(*args)
                self.assertEqual(receipt.read_bytes(), original)

    def test_bind_pose_warning_is_scoped_to_the_current_fbx_and_import(self):
        importer = self.importer
        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder) / 'Example.log'
            fbx = r'D:\QA\Goblin.fbx'
            line = 'LogInterchangeEngine: Warning: [D:/QA/Goblin.fbx : Skeleton] Imported skeleton has some invalid bind poses.\n'
            log.write_text(line)
            start = log.stat().st_size
            with log.open('a') as stream:
                stream.write(line.replace('Goblin', 'Other'))
            self.assertIsNone(importer.bind_pose_warning(log, start, fbx))
            with log.open('a') as stream:
                stream.write(line)
            self.assertIn('time zero', importer.bind_pose_warning(log, start, fbx))

    def test_metahuman_garment_dispatches_to_metahuman_importer(self):
        importer = self.importer
        with tempfile.TemporaryDirectory() as root:
            root_path = Path(root)
            content = root_path / 'Content'
            saved = root_path / 'Saved'
            content.mkdir()
            saved.mkdir()
            fbx = root_path / 'garment.fbx'
            fbx.write_bytes(b'fbx')

            class FakePaths:
                @staticmethod
                def project_content_dir():
                    return str(content)

                @staticmethod
                def project_saved_dir():
                    return str(saved)

                @staticmethod
                def convert_relative_path_to_full(p):
                    return p

            class FakeEAL:
                @staticmethod
                def list_assets(path, recursive=True):
                    return []

            fake_unreal = type('FakeUnreal', (), {'Paths': FakePaths, 'EditorAssetLibrary': FakeEAL})
            item = {
                'fbx': str(fbx),
                'to': '/Game/Generated/Test/garment_1',
                'kind': 'skeletal-mesh',
                'assembly': 'metahuman-garment',
                'metahuman': {'preset': 'Celeste', 'hair': 'WI_Hair_L_Straight', 'hairColor': 'blonde'},
            }
            with patch.object(importer, 'unreal', fake_unreal), \
                 patch.object(importer, 'import_metahuman_garment', return_value={'to': item['to'], 'assets': [], 'nanite': False, 'warnings': []}) as mock_mh:
                result = importer.import_one(item)
            mock_mh.assert_called_once_with(item)
            self.assertEqual(result['to'], item['to'])

    def test_motion_that_does_not_fit_leaves_nothing_and_restores_the_importer(self):
        """One bone out of place, as with another skeleton, scale or bone axis."""
        for offset, fits in ((0, True), (1, False)):
            with self.subTest(offset=offset), tempfile.TemporaryDirectory() as root:
                poses = Path(root) / 'walk.json'
                poses.write_text(json.dumps({'fps': 30, 'rest': {'root': [0, 0, 0, 0, 0, 0, 1]},
                                             'frames': [{'root': [0, 0, 0, 0, 0, 0, 1]}, {'root': [offset, 0, 0, 0, 0, 0, 1]}]}))
                unreal = MagicMock()
                unreal.AnimSequence = type('AnimSequence', (), {'get_play_length': lambda self: 1 / 30, 'set_editor_property': lambda self, name, value: setattr(self, name, value)})
                clip = unreal.AnimSequence()
                unreal.load_asset.side_effect = lambda path: clip if path == '/Game/Walk/walk' else object()
                unreal.AssetImportTask.return_value.imported_object_paths = ['/Game/Walk/walk']
                unreal.SystemLibrary.get_console_variable_bool_value.return_value = True
                pose = MagicMock()
                pose.get_bone_names.return_value = ['root']
                pose.get_bone_pose.return_value = SimpleNamespace(translation=SimpleNamespace(x=0, y=0, z=0),
                                                                  rotation=SimpleNamespace(x=0, y=0, z=0, w=1))
                unreal.AnimPoseExtensions.get_reference_pose.return_value = pose
                unreal.AnimPoseExtensions.get_anim_pose_at_time.return_value = pose
                item = {'fbx': 'walk.fbx', 'poses': str(poses), 'to': '/Game/Walk', 'skeleton': '/Game/SK'}
                with patch.object(self.importer, 'unreal', unreal, create=True):
                    if fits:
                        self.assertEqual(self.importer.import_motion(item)['assets'], ['/Game/Walk/walk'])
                        self.assertTrue(clip.force_root_lock)
                        self.assertFalse(clip.enable_root_motion)
                    else:
                        with self.assertRaisesRegex(RuntimeError, 'root is 1.0 cm'):
                            self.importer.import_motion(item)
                library = unreal.EditorAssetLibrary
                self.assertEqual(library.save_loaded_asset.called, fits)
                self.assertEqual(library.delete_directory.called, not fits)
                self.assertTrue(unreal.SystemLibrary.execute_console_command.call_args.args[1].endswith(' 1'))

    def test_only_a_motion_that_goes_somewhere_moves_the_character(self):
        at = lambda *xs: [{'root': [x, 0, 0, 0, 0, 0, 1]} for x in xs]
        self.assertTrue(self.importer.travels(at(0, 50, 100)))
        self.assertTrue(self.importer.travels(at(0, 50, 0)))
        self.assertFalse(self.importer.travels(at(0, 5, 2)))

    def test_clips_of_another_skeleton_are_linked_only_when_it_rests_alike(self):
        path = Path(__file__).resolve().parents[1] / 'unreal/link_skeletons.py'
        spec = importlib.util.spec_from_file_location('link_skeletons', path)
        module = importlib.util.module_from_spec(spec)
        unreal = MagicMock()
        with patch.dict(sys.modules, unreal=unreal):
            spec.loader.exec_module(module)
        turned = (0, 0, 0.3, 0.954)
        straight = (0, 0, 0, 1)
        rests = {'/Game/Hero': {'arm': straight}, '/Game/Copy': {'arm': straight, 'tail': turned},
                 '/Game/UE4': {'arm': turned}, '/Game/Bat': {'wing': straight}}
        unreal.Skeleton = type('Skeleton', (MagicMock,), {})
        skeletons = {}
        for name in rests:
            skeletons[name] = unreal.Skeleton()
            skeletons[name].get_package.return_value.get_name.return_value = name
        hero = skeletons['/Game/Hero']
        hero.get_editor_property.return_value = ['before']
        unreal.load_asset.side_effect = skeletons.get

        def pose(skeleton):
            rest = next(rests[name] for name in rests if skeletons[name] is skeleton)
            result = MagicMock()
            result.get_bone_names.return_value = list(rest)
            result.get_bone_pose.side_effect = lambda bone, space: SimpleNamespace(rotation=SimpleNamespace(**dict(zip('xyzw', rest[bone]))))
            return result
        unreal.AnimPoseExtensions.get_reference_pose.side_effect = pose
        save = unreal.EditorAssetLibrary.save_loaded_asset

        result = module.link_skeletons('/Game/Hero', ['/Game/UE4', '/Game/Bat', '/Game/Gone'])
        self.assertEqual((result['linked'], len(result['warnings'])), ([], 3))
        hero.set_editor_property.assert_not_called()
        save.assert_not_called()

        self.assertEqual(module.link_skeletons('/Game/Hero', ['/Game/Copy']), {'linked': ['/Game/Copy'], 'warnings': []})
        hero.set_editor_property.assert_called_once_with('compatible_skeletons', ['before', skeletons['/Game/Copy']])
        save.assert_called_once_with(hero)

        # Somebody's own unsaved change to the skeleton isn't saved along.
        save.reset_mock()
        unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages.return_value = [hero.get_package()]
        self.assertIn('Save /Game/Hero', module.link_skeletons('/Game/Hero', ['/Game/Copy'])['warnings'][0])
        save.assert_not_called()


if __name__ == '__main__':
    unittest.main()
