"""Run with $MESH_MODELS/blender -b --python-exit-code 1 --python test/mesh_spare_legs_test.py."""
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mesh/creature'))
from insect import spare_legs


def pair(y, height=0, long=.6):
    return [(np.array([x, y, height]), None, long) for x in (-.5, .5)]


def rows(parts, pairs=3):
    return sorted(tip[1] for tip, _, _ in spare_legs(parts, 0, 1, 0, pairs))


legs = [*pair(-.6), *pair(-.3), *pair(.2), *pair(.6)]
# What is short or ends in the air is no leg.
other = [*pair(-.7, height=.6), *pair(.4, height=.3), *pair(-.8, long=.2)]

# Six legs are left alone, also beside feelers, wings and jaws.
assert rows(legs[2:] + other) == []
# Of eight, the pair goes that leaves the others the most room.
assert rows(legs + other) == [-.3, -.3]
# A spider keeps its eight.
assert rows(legs, 4) == []
# Ten need two pairs less.
assert rows([*legs, *pair(0)]) in ([-.3, -.3, .2, .2], [-.3, -.3, 0, 0])
# With another number on each side it can't tell which ones to take.
assert rows([*legs, *pair(0)[:1]]) == []
print('ok')
