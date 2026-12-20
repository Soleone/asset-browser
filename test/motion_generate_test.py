import io
import json
import sys
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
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
