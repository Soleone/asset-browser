"""Generated import receipts and editor log attribution."""
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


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


if __name__ == '__main__':
    unittest.main()
