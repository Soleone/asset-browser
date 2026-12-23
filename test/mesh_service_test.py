"""Drive make.py serve with stand-ins for TRELLIS and Blender: model reuse, early stop, crashes and shutdown."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

MESH = Path(__file__).resolve().parents[1] / 'mesh'
# Seed 1 crashes for the image "crash"; every other take answers.
TRELLIS = '''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
with open(os.environ['LOADS'], 'a') as loads: loads.write('x')
print(json.dumps({'ready': 'fake'}), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    out = Path(request['out'])
    out.parent.mkdir(parents=True, exist_ok=True)
    if 'cutout' not in request:
        if request['seed'] == 1 and 'crash' in out.name: os.abort()
        for suffix in ['.ply', '.material.npy', f"_{request['lows'][0]}.ply"]: out.with_name(out.name + suffix).write_text('x')
        out.with_name(out.name + '.json').write_text(json.dumps(dict(seed=request['seed'], pipeline_type=request['type'], model='fake')))
    else: out.write_text('x')
    print(json.dumps({'done': str(out)}), flush=True)
'''
# The second take waits until the first is on Manny, so it only gets there when takes don't wait for each other.
KIMODO = '''#!/usr/bin/env python3
import json, os, sys, time
from pathlib import Path
with open(os.environ['LOADS'], 'a') as loads: loads.write('k')
print(json.dumps({'gb': 6}), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    out = Path(request['out'])
    for take in range(request['takes']):
        (out / f'{take}.json').write_text(json.dumps({'seed': take, 'warnings': []}))
        print(f'take: {take}', flush=True)
        deadline = time.monotonic() + 10
        while not (out / f'{take}.glb').exists():
            if request['prompt'] == 'fail' or time.monotonic() > deadline: sys.exit(1)
            time.sleep(.01)
    print(json.dumps({'gb': 6}), flush=True)
'''
PAINTER = '''#!/usr/bin/env python3
import json, os, sys
with open(os.environ['LOADS'], 'a') as loads: loads.write('p')
print('{}', flush=True)
for line in sys.stdin:
    print('step: Drawing', flush=True)
    print('{}', flush=True)
'''
# The take from seed 2 comes out closed, the rest with three open edges.
BLENDER = '''#!/usr/bin/env python3
import json, sys
from pathlib import Path
args = sys.argv[sys.argv.index('--') + 1:]
if 'fit.py' in ' '.join(sys.argv):
    Path(args[0] + '.glb').write_text('x')
    sys.exit()
mesh, out = map(Path, args[:2])
tris = args[args.index('--tris') + 1]
out.mkdir(parents=True)
edges = 0 if mesh.stem.endswith('s2') or 'closed' in mesh.stem else 3
(out / f'{mesh.stem}.json').write_text(json.dumps({'input_tris': 9, f'lod{tris}_open_edges': edges, f'lod{tris}_tris': int(tris),
    f'lod{tris}_refit': True, f'lod{tris}_s': 1, 'height_m': .5, 'size_m': [1, .2, .5]}))
'''


class ServiceTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for path, text in [('trellis2/env/bin/python', TRELLIS), ('pixal3d/env/bin/python', TRELLIS), ('blender', BLENDER),
                           ('kimodo/.venv/bin/python', KIMODO), ('image/.venv/bin/python', PAINTER)]:
            (self.root / path).parent.mkdir(parents=True, exist_ok=True)
            (self.root / path).write_text(text)
            (self.root / path).chmod(0o700)
        self.service = subprocess.Popen(
            [sys.executable, MESH / 'make.py', 'serve'], text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, env={**os.environ, 'MESH_MODELS': str(self.root), 'HF_HOME': str(self.root),
                                            'LOADS': str(self.root / 'loads')})
        self.addCleanup(self.close)

    def close(self):
        self.service.stdin.close()
        self.service.wait(5)
        self.service.stdout.close()

    def ask(self, *args):
        print(json.dumps([str(a) for a in args]), file=self.service.stdin, flush=True)
        answers = []
        for line in self.service.stdout:
            if line.startswith('{'):
                answers.append(json.loads(line))
                if 'end' in answers[-1]:
                    return answers
        self.fail('The service stopped')

    def build(self, name, *options):
        image = self.root / f'{name}.png'
        image.write_text('x')
        return self.ask('build', 'prop', self.root / f'out-{name}', image, '--size', 1, *options)

    def loads(self):
        return (self.root / 'loads').read_text()

    def test_one_load_serves_every_job_and_a_closed_prop_stops_early(self):
        self.assertEqual(self.ask('load', 'trellis2'), [{'end': None}])
        result, end = self.build('urn')
        self.assertIsNone(end['end'])
        self.assertEqual((result['pick'], result['open_edges']), ('urn-s2', {'urn-s42': 3, 'urn-s1': 3, 'urn-s2': 0}))
        result, _ = self.build('closed', '--quality', 'standard', '--triangles', 20000, '--retain')
        self.assertEqual(result['open_edges'], {'closed-s42': 0})
        self.assertEqual(result['delivery']['requestedTriangles'], 20000)
        self.assertTrue(Path(result['master']).exists())
        self.assertEqual(self.build('sketch', '--quality', 'draft')[0]['delivery']['pipeline'], '512')
        self.assertEqual(self.loads(), 'x')

    def test_a_crashed_take_is_skipped_and_the_model_reloads(self):
        result, end = self.build('crash')
        self.assertIsNone(end['end'])
        self.assertEqual(list(result['open_edges']), ['crash-s42', 'crash-s2'])
        self.assertIn('1 of 3 takes failed', result['delivery']['warnings'][0])
        self.assertEqual(self.loads(), 'xx')

    def test_steps_run_one_at_a_time_and_only_one_model_stays_loaded(self):
        image = self.root / 'urn.png'
        image.write_text('x')
        stem = self.root / 'mesh/take'
        for model in ['trellis2', 'trellis2', 'pixal3d']:
            self.assertEqual(self.ask('mesh', 'prop', image, stem, '--seed', 42, '--triangles', 20000, '--model', model), [{'end': None}])
        self.assertEqual(self.loads(), 'xx')
        out = self.root / 'finish'
        result, end = self.ask('finish', 'prop', out, stem, image, image, '--size', 1, '--triangles', 20000)
        self.assertIsNone(end['end'])
        self.assertEqual((result['pick'], result['delivery']['triangles']), ('take', 20000))
        self.assertEqual(result['delivery']['sizeCm'], [100, 20, 50])
        self.assertTrue(Path(result['master']).exists())
        self.assertTrue(stem.with_suffix('.ply').exists())
        self.assertFalse((out / 'mesh').exists())

    def test_a_motion_take_does_not_wait_for_the_next(self):
        def motion(prompt):
            return self.ask('motion', self.root / prompt, 'manny.glb', f'--prompt={prompt}', '--takes', 2, '--seed', 0)
        *takes, end = motion('walk')
        self.assertIsNone(end['end'])
        self.assertEqual([Path(take['glb']).name for take in takes], ['0.glb', '1.glb'])
        first, end = motion('fail')
        self.assertEqual(Path(first['glb']).name, '0.glb')
        self.assertIn('The motion model stopped', end['end'])

    def test_motion_and_pictures_keep_their_model_and_klein_draws_beside_a_mesh_model(self):
        def motion(name):
            return self.ask('motion', self.root / name, 'manny.glb', '--prompt=walk', '--takes', 1, '--seed', 0)[-1]
        def draw(name):
            return self.ask('images', 'prop', self.root / name, 'an urn', '--takes', 1)[-1]
        for work in [motion, draw]:
            self.assertEqual([work(f'{work.__name__}{i}') for i in range(2)], [{'end': None}] * 2)
        self.assertEqual(self.loads(), 'kp')
        self.ask('load', 'trellis2')
        draw('beside')
        self.ask('load', 'trellis2')
        self.assertEqual(self.loads(), 'kpxp')

    def test_errors_leave_the_service_running(self):
        self.assertIn('5000 to 75000', self.build('urn', '--triangles', 10)[-1]['end'])
        image = self.root / 'urn.png'
        image.write_text('x')
        error = self.ask('mesh', 'prop', image, self.root / 'mesh/draft', '--seed', 42, '--model', 'pixal3d',
                         '--quality', 'draft')[-1]['end']
        self.assertIn('Pixal3D does not support draft', error)
        self.assertFalse((self.root / 'loads').exists())
        self.assertIsNone(self.ask('load', 'trellis2')[-1]['end'])

    def test_closing_stdin_ends_the_model_too(self):
        self.ask('load', 'trellis2')
        self.service.stdin.close()
        self.service.wait(5)
        self.assertEqual(self.service.stdout.read(), '')


if __name__ == '__main__':
    unittest.main()
