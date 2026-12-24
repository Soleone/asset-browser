"""Run with $MESH_MODELS/trellis2/env/bin/python test/audio_finish_test.py. Needs only numpy."""
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "audio"))
from finish import finish

RATE = 44100


def tone(level, seconds=1.0):
    wave = level * np.sin(2 * np.pi * 440 * np.arange(int(RATE * seconds)) / RATE)
    return np.stack([wave, wave], 1)


def loudness(audio):
    return np.sqrt((audio ** 2).mean())


class FinishTest(unittest.TestCase):
    """generate.finish"""
    def test_silence_around_the_sound_is_cut(self):
        silence = np.zeros((RATE // 2, 2))
        sound = finish(np.concatenate([silence, tone(.3), silence]), RATE, mono=False)
        self.assertEqual(sound.shape[1], 2)
        self.assertAlmostEqual(len(sound) / RATE, 1.05, delta=.01)

    def test_quiet_and_loud_takes_end_up_alike(self):
        quiet, loud = (finish(tone(level), RATE, mono=True) for level in (.01, .9))
        self.assertEqual(quiet.shape[1], 1)
        self.assertAlmostEqual(loudness(quiet), loudness(loud), places=3)

    def test_a_short_click_does_not_clip(self):
        click = np.zeros((RATE, 2))
        click[1000:1010] = .2
        self.assertLess(np.abs(finish(click, RATE, mono=True)).max(), .9)

    def test_an_empty_take_fails(self):
        with self.assertRaises(RuntimeError):
            finish(np.zeros((RATE, 2)), RATE, mono=True)


if __name__ == "__main__":
    unittest.main()
