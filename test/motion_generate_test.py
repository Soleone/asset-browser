import io
import json
import sys
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.motion import generate as motion


class MotionJob(unittest.TestCase):
    args = ['--target', 'SKM_Manny', '--seed', '83', '--local-evaluation', 'Walk slowly.']

    def test_request(self):
        self.assertEqual(motion.request(self.args)['prompt'], 'Walk slowly')
        for args in [self.args[:4] + ['Walk'], ['--target', 'SKM_Manny_Simple', *self.args[2:]],
                     self.args[:-1] + ['Walk. Run.'], self.args + ['--takes', '5'],
                     self.args + ['--duration', '7'], self.args + ['--seed', '-1']]:
            with self.subTest(args=args), self.assertRaises(SystemExit), redirect_stderr(io.StringIO()):
                motion.request(args)

    def test_timing_is_opt_in_and_preserves_the_words_and_total(self):
        from scripts.motion.gesture_timing import split_beats
        original = motion.request(self.args[:-1] + ['--duration', '3', 'Point, then stop.'])
        timed = split_beats(original)
        self.assertEqual(timed['prompt'], 'Point. then stop')
        self.assertEqual(timed['segments'], [1.5, 1.5])
        self.assertEqual(sum(timed['segments']), original['duration'])
        self.assertNotIn('segments', original)
        with self.assertRaises(ValueError):
            split_beats(motion.request(self.args))

    def test_gpu_requires_idle_compute_graphics_and_memory(self):
        desktop = ('brave VideoDecode 12\nbrave 3D 2\nmsedgewebview2 3D 1\nSystem Copy 6\n'
                   'wezterm-gui 3D 4\ndwm 3D 1\nUnrealEditor 3D 2\nPotPlayerMini64 3D 6\nPotPlayerMini64 VideoDecode 9\n')
        with patch.object(motion.subprocess, 'check_output', side_effect=[desktop, '', '6144']):
            motion.check_gpu()
        with patch.object(motion.subprocess, 'check_output', side_effect=[desktop, '', '18431']), \
                self.assertRaisesRegex(RuntimeError, '18432 MiB'):
            motion.check_gpu(18432)
        for responses in [['game 3D 4', '', '20000'], [desktop, '555', '20100'], ['', '', '6143'],
                          ['brave Compute 1', '', '19000'], ['UnrealEditor 3D 25', '', '19000'],
                          ['PotPlayerMini64 Compute 1', '', '19000']]:
            with self.subTest(responses=responses), self.assertRaises(RuntimeError), \
                    patch.object(motion.subprocess, 'check_output', side_effect=responses):
                motion.check_gpu()

    def test_only_validated_results_are_published(self):
        for error, expected in [(KeyboardInterrupt(), 'cancelled'), (ValueError('bad data'), 'failed'),
                                (None, 'completed')]:
            with self.subTest(expected=expected), TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()), \
                    patch.object(motion, 'check_files', return_value={}), patch.object(motion, 'check_gpu'), \
                    patch.object(motion, 'require_cuda'), \
                    patch.object(motion, 'generate', return_value=['source'], side_effect=error):
                code = motion.run(Path(tmp), motion.request(self.args))
                job = json.loads((Path(tmp) / 'job.json').read_text())
                self.assertEqual(job['status'], expected)
                self.assertEqual('sources' in job, error is None)
                self.assertEqual(code == 0, error is None)

    def test_missing_dependencies_stop_before_generation(self):
        with TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()), \
                patch.object(motion, 'check_files', side_effect=FileNotFoundError('missing weights')), \
                patch.object(motion, 'generate') as generate:
            self.assertEqual(motion.run(Path(tmp), motion.request(self.args)), 1)
            generate.assert_not_called()
            self.assertEqual(json.loads((Path(tmp) / 'job.json').read_text())['error'], 'missing weights')

    def test_quality_gate_auto_retries_and_keeps_better_seed(self):
        def fake_gen(folder, recipe):
            for ext in ('.npz', '.bvh'):
                (Path(folder) / f'source{ext}').write_text(f"seed={recipe['seed']}")
            return ['source']

        def fake_score(stem, prompt):
            ok = 'seed=84' in Path(stem).with_suffix('.bvh').read_text()
            return {'ok': ok, 'issues': [] if ok else ['chest_height: too low'], 'metrics': {}}

        # The real module needs numpy, which plain test runs don't have.
        take_gate = SimpleNamespace(score_take_file=fake_score)

        with TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()), \
                patch.object(motion, 'check_files', return_value={}), patch.object(motion, 'check_gpu'), \
                patch.object(motion, 'require_cuda'), patch.object(motion, 'generate', side_effect=fake_gen), \
                patch.dict(sys.modules, {'scripts.motion.take_gate': take_gate}):
            recipe = motion.request(self.args + ['--retries', '1'])
            code = motion.run(Path(tmp), recipe)
            job = json.loads((Path(tmp) / 'job.json').read_text())
            self.assertEqual(code, 0)
            self.assertTrue(job['quality_gate']['ok'])
            self.assertEqual(job['seed'], 84)
            self.assertEqual(job['original_seed'], 83)
            self.assertEqual(job['attempts'], [{'seed': 83, 'ok': False}, {'seed': 84, 'ok': True}])
            self.assertEqual((Path(tmp) / 'source.bvh').read_text(), 'seed=84')
            self.assertFalse((Path(tmp) / '_retry_1').exists())

        with TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()), \
                patch.object(motion, 'check_files', return_value={}), patch.object(motion, 'check_gpu'), \
                patch.object(motion, 'require_cuda'), patch.object(motion, 'generate', side_effect=fake_gen) as gen, \
                patch.dict(sys.modules, {'scripts.motion.take_gate': take_gate}):
            code = motion.run(Path(tmp), motion.request(self.args + ['--retries', '0']))
            job = json.loads((Path(tmp) / 'job.json').read_text())
            self.assertEqual(code, 0)
            self.assertEqual(gen.call_count, 1)
            self.assertFalse(job['quality_gate']['ok'])
            self.assertNotIn('attempts', job)
