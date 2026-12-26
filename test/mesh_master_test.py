"""Exercise the real archive and CLI entry point without model dependencies."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

MESH = Path(__file__).resolve().parents[1] / 'mesh'
sys.path.insert(0, str(MESH))
from master import recompress, retain, restore


class MasterTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.settings = dict(tris=5000, texture=2048, low_resolution=192)
        for name in ['take.ply', 'take_5000.ply', 'take.material.npy', 'image.png', 'cutout.png', 'loser.ply']:
            (self.root / name).write_bytes(name.encode())
        self.archive = self.root / 'winner.master'
        retain(self.archive, self.root / 'take.ply', self.root / 'image.png', self.root / 'cutout.png',
               'prop', self.settings, .7, dict(seed=42, pipeline_type='512', model='test', image='/tmp/original'))

    def test_exact_winner_only(self):
        out = self.root / 'restored'
        recipe = restore(self.archive, out)
        self.assertNotIn('/tmp/', json.dumps(recipe))
        self.assertEqual(recipe['height'], .7)
        self.assertEqual((out / 'mesh/winner.material.npy').read_bytes(), b'take.material.npy')
        self.assertEqual((out / 'mesh/winner_5000.ply').read_bytes(), b'take_5000.ply')
        self.assertEqual((out / 'reference.png').read_bytes(), b'image.png')
        with ZipFile(self.archive) as z:
            self.assertNotIn('loser.ply', z.namelist())
            with ZipFile(self.root / 'bad', 'w') as bad:
                for name in z.namelist():
                    bad.writestr(name, b'wrong order' if name == 'high.material.npy' else z.read(name))
        with self.assertRaisesRegex(ValueError, 'checksum'):
            restore(self.root / 'bad', self.root / 'failed')

    def test_reject_changed_material_order_before_retention(self):
        with self.assertRaisesRegex(ValueError, 'after reconstruction'):
            retain(self.root / 'changed', self.root / 'take.ply', self.root / 'image.png', self.root / 'cutout.png',
                   'prop', self.settings, .7, dict(material_sha256='wrong'))

    def test_replay_uses_saved_low_and_blender_only(self):
        # No image, TRELLIS or cutout environment exists. Stand in only for Blender.
        blender = self.root / 'blender'
        blender.write_text('''#!/usr/bin/env python3
import sys, json
from pathlib import Path
assert Path(sys.argv[sys.argv.index('--python') + 1]).name == 'cleanup.py'
mesh, out = map(Path, sys.argv[sys.argv.index('--') + 1:][:2])
assert mesh.with_name('winner_5000.ply').read_bytes() == b'take_5000.ply'
out.mkdir(parents=True)
(out / 'winner.json').write_text(json.dumps(dict(input_tris=10000, lod5000_open_edges=0,
    lod5000_tris=4900, lod5000_refit=True, lod5000_s=2, height_m=.7, size_m=[1, 1, .7])))
''')
        blender.chmod(0o700)
        output = subprocess.check_output([sys.executable, MESH / 'make.py', 'export', 'prop', self.root / 'out',
                                          self.archive, '5000', 'grid'], text=True,
                                         env={**os.environ, 'MESH_MODELS': str(self.root), 'HF_HOME': str(self.root)})
        delivery = json.loads(output.splitlines()[-1])['delivery']
        self.assertEqual((delivery['triangles'], delivery['seed'], delivery['route']), (4900, 42, 'grid'))

    def test_replay_preserves_metahuman_assembly(self):
        (self.root / 'take_30000.ply').write_bytes(b'take_30000.ply')
        archive = self.root / 'hero.master'
        retain(archive, self.root / 'take.ply', self.root / 'image.png', self.root / 'cutout.png',
               'character', {**self.settings, 'tris': 30000, 'assembly': 'metahuman-garment'}, 1.8,
               dict(seed=7, pipeline_type='1024_cascade', model='trellis2'))
        mh = self.root / 'metahuman'
        mh.mkdir()
        (mh / 'head.fbx').write_bytes(b'head')
        (mh / 'body.fbx').write_bytes(b'body')
        blender = self.root / 'blender'
        blender.write_text('''#!/usr/bin/env python3
import sys, json
from pathlib import Path
script = Path(sys.argv[sys.argv.index('--python') + 1]).name
args = sys.argv[sys.argv.index('--') + 1:]
if script == 'cleanup.py':
    out = Path(args[1])
    out.mkdir(parents=True)
    (out / 'winner.json').write_text(json.dumps(dict(input_tris=60000, lod30000_open_edges=0,
        lod30000_tris=29500, lod30000_refit=True, lod30000_s=2, height_m=1.8, size_m=[1, 1, 1.8], reference_detail=True)))
else:
    assert script == 'human_assemble.py'
    assert args[0] == 'metahuman-garment'
    out = Path(args[4])
    out.mkdir(parents=True, exist_ok=True)
    (out / 'winner.json').write_text(json.dumps(dict(
        limb_offset_cm=dict(lowerarm_l=0.0, lowerarm_r=0.0), max_stretch_mm=45.0, stretched_edges=0)))
    (out / 'winner_rigged.fbx').write_bytes(b'fbx')
    (out / 'winner_assembled.glb').write_bytes(b'glb')
''')
        blender.chmod(0o700)
        output = subprocess.check_output([sys.executable, MESH / 'make.py', 'export', 'character', self.root / 'out-char',
                                          archive, '30000', 'grid'], text=True,
                                         env={**os.environ, 'MESH_MODELS': str(self.root), 'HF_HOME': str(self.root)})
        result = json.loads(output.splitlines()[-1])
        self.assertEqual(result['delivery']['assembly'], 'metahuman-garment')
        self.assertTrue(result['glb'].endswith('winner_assembled.glb'))

    def test_retain_uses_deflate_and_recompress_migrates_stored_archives(self):
        with ZipFile(self.archive) as z:
            self.assertTrue(all(info.compress_type == ZIP_DEFLATED for info in z.infolist()))
        # Build a legacy ZIP_STORED master with compressible payloads.
        big = b'vertex 0.123456 0.654321 0.999999\n' * 2000
        (self.root / 'big.ply').write_bytes(big)
        (self.root / 'big_5000.ply').write_bytes(big[:4000])
        stored = self.root / 'legacy.master'
        with ZipFile(self.archive) as z:
            recipe = json.loads(z.read('recipe.json'))
        import hashlib
        recipe['sha256']['high.ply'] = hashlib.sha256(big).hexdigest()
        recipe['sha256']['low.ply'] = hashlib.sha256(big[:4000]).hexdigest()
        with ZipFile(stored, 'w', compression=ZIP_STORED) as z:
            z.writestr('high.ply', big)
            z.writestr('low.ply', big[:4000])
            z.writestr('reference.png', b'image.png')
            z.writestr('cutout.png', b'cutout.png')
            z.writestr('high.material.npy', b'take.material.npy')
            z.writestr('recipe.json', json.dumps(recipe))
        out = self.root / 'recompressed.master'
        self.assertTrue(recompress(stored, out))
        self.assertLess(out.stat().st_size, stored.stat().st_size // 4)
        # Already compressed -> idempotent no-op.
        self.assertFalse(recompress(out, self.root / 'again.master'))
        restored = restore(out, self.root / 'restored-recompressed')
        self.assertEqual(restored['height'], .7)
        self.assertEqual((self.root / 'restored-recompressed/mesh/winner.ply').read_bytes(), big)


if __name__ == '__main__':
    unittest.main()
