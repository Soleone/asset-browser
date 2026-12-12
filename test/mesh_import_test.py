"""Check which editor log warnings can be attributed to an individual import."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


class ImportTest(unittest.TestCase):
    def test_bind_pose_warning_is_scoped_to_the_current_fbx_and_import(self):
        path = Path(__file__).resolve().parents[1] / 'unreal/import_generated.py'
        spec = importlib.util.spec_from_file_location('import_generated', path)
        importer = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, unreal=object()):
            spec.loader.exec_module(importer)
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


if __name__ == '__main__':
    unittest.main()
