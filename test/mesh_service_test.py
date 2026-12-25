"""Drive make.py serve with stand-ins for TRELLIS and Blender: model reuse, early stop, crashes and shutdown."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

MESH = Path(__file__).resolve().parents[1] / 'mesh'
# Seed 1 crashes, and seed 2 the first time; every other take answers.
TRELLIS = '''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
with open(os.environ['LOADS'], 'a') as loads: loads.write('x')
print(json.dumps({'ready': 'fake'}), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    out = Path(request['out'])
    out.parent.mkdir(parents=True, exist_ok=True)
    if request['seed'] == 1: os.abort()
    if request['seed'] == 2 and Path(os.environ['LOADS']).read_text() == 'x': os.abort()
    for suffix in ['.ply', '.material.npy', f"_{request['lows'][0]}.ply"]: out.with_name(out.name + suffix).write_text('x')
    out.with_name(out.name + '.json').write_text(json.dumps(dict(seed=request['seed'], pipeline_type=request['type'], model='fake',
                                                                open_edges={request['lows'][0]: 3},
                                                                grids={request['lows'][0]: request['low_resolution']})))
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
    request = json.loads(line)
    print('step: Drawing', flush=True)
    for name in request['prompts']:
        for seed in request['seeds']:
            if seed == 1 and open(os.environ['LOADS']).read() == 'p': sys.exit(1)
            print(f"drawn: {request['out']}/{name}-{seed}.png", flush=True)
    print('{}', flush=True)
'''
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
(out / f'{mesh.stem}.json').write_text(json.dumps({'input_tris': 9, f'lod{tris}_open_edges': 3, f'lod{tris}_tris': int(tris),
    f'lod{tris}_refit': True, f'lod{tris}_s': 1, 'height_m': .5, 'size_m': [1, .2, .5]}))
'''


class ServiceTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for path, text in [('trellis2/env/bin/python', TRELLIS), ('pixal3d/env/bin/python', TRELLIS), ('blender', BLENDER),
                           ('kimodo/.venv/bin/python', KIMODO), ('image/.venv/bin/python', PAINTER),
                           ('bin/nvidia-smi', '#!/bin/sh\necho 15500\n')]:
            (self.root / path).parent.mkdir(parents=True, exist_ok=True)
            (self.root / path).write_text(text)
            (self.root / path).chmod(0o700)
        self.service = subprocess.Popen(
            [sys.executable, MESH / 'make.py', 'serve'], text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, env={**os.environ, 'PATH': f"{self.root / 'bin'}:{os.environ['PATH']}", 'MESH_MODELS': str(self.root), 'HF_HOME': str(self.root),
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

    def mesh(self, *options, seed=42):
        image = self.root / 'urn.png'
        image.write_text('x')
        return self.ask('mesh', 'prop', image, self.root / 'mesh/take', '--seed', seed, *options)

    def loads(self):
        return (self.root / 'loads').read_text()

    def test_a_model_that_stops_gets_one_more_try(self):
        self.assertEqual(self.mesh(seed=2), [{'open_edges': 3}, {'end': None}])
        self.assertEqual(self.loads(), 'xx')

    def test_each_picture_is_told_once_as_soon_as_it_is_drawn(self):
        *pictures, end = self.ask('images', 'prop', self.root / 'drawn', 'an urn', '--takes', 2)
        self.assertIsNone(end['end'])
        self.assertEqual([Path(picture['image']).name for picture in pictures], ['an-urn-0.png', 'an-urn-1.png'])
        self.assertEqual(self.loads(), 'pp', 'it stopped before the second picture')

    def test_a_crash_fails_only_its_step_and_the_model_reloads(self):
        self.assertEqual(self.ask('load', 'trellis2'), [{'end': None}])
        self.assertRegex(self.mesh(seed=1)[-1]['end'], r'GPU ran out of memory\. 15 GB of video memory were free')
        self.assertEqual(self.loads(), 'xx')
        self.assertEqual(self.mesh(), [{'open_edges': 3}, {'end': None}])
        self.assertEqual(self.loads(), 'xxx')

    def test_steps_run_one_at_a_time_and_only_one_model_stays_loaded(self):
        for model in ['trellis2', 'trellis2', 'pixal3d']:
            self.assertEqual(self.mesh('--triangles', 20000, '--model', model), [{'open_edges': 3}, {'end': None}])
        image, stem = self.root / 'urn.png', self.root / 'mesh/take'
        self.assertEqual(self.loads(), 'xx')
        out = self.root / 'finish'
        result, end = self.ask('finish', 'prop', out, stem, image, image, '--size', 1, '--triangles', 20000)
        self.assertIsNone(end['end'])
        self.assertEqual((result['open_edges'], result['delivery']['triangles']), (3, 20000))
        self.assertEqual(result['delivery']['sizeCm'], [100, 20, 50])
        self.assertTrue(Path(result['master']).exists())
        # A take's id in these names makes paths too long for Windows.
        self.assertNotIn(stem.name, str(Path(result['fbx']).relative_to(out)))
        self.assertTrue(stem.with_suffix('.ply').exists())
        self.assertFalse((out / 'mesh').exists())

    def test_a_dense_prop_is_rebuilt_on_a_finer_grid_that_its_game_mesh_knows(self):
        image, stem = self.root / 'urn.png', self.root / 'mesh/take'
        finish = lambda name, tris: self.ask('finish', 'prop', self.root / name, stem, image, image, '--size', 1, '--triangles', tris)[0]['delivery']['grid']
        self.mesh('--triangles', 20000)
        self.assertEqual(finish('fine', 20000), 384)
        # Built before there was a finer grid.
        stem.with_suffix('.json').write_text(json.dumps(dict(seed=1, pipeline_type='x', model='fake')))
        self.assertEqual(finish('old', 20000), 192)

    def test_a_motion_take_does_not_wait_for_the_next(self):
        def motion(prompt):
            return self.ask('motion', self.root / prompt, 'manny.glb', f'--prompt={prompt}', '--takes', 2, '--seed', 0)
        *takes, end = motion('walk')
        self.assertIsNone(end['end'])
        self.assertEqual([Path(take['glb']).name for take in takes], ['0.glb', '1.glb'])
        first, *_, end = motion('fail')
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
        self.mesh()
        draw('still beside')
        self.assertEqual(self.loads(), 'kpxp')

    def test_errors_leave_the_service_running(self):
        self.assertIn('5000 to 75000', self.mesh('--triangles', 10)[-1]['end'])
        error = self.mesh('--model', 'pixal3d', '--quality', 'draft')[-1]['end']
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
