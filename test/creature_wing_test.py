"""Run with blender -b --python-exit-code 1 -P test/creature_wing_test.py."""
from pathlib import Path
import sys
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mesh/creature'))
from flyer import Flyer, REST
from graft import Winged
from wing import Wing

# A folded wing with a high sampled tip, an unsampled low tip, a shoulder
# shared with the body, and a planted point held only by the body.
wing = Wing([0, 0, 0.2], 1, 1, 'skin')
wing.folded, wing.tuck = (0, 0, 0), 0
wing.first = 2
wing.on = np.array([0, 1])
wing.sample = np.array([0])
v = np.array([[0.8, 0, 0.2], [0.7, 0, 0.09], [0.1, 0, 0.03], [0, 0, 0]])
w = np.zeros((len(v), 2 + len(wing.bones)))
w[:2, 3] = 1
w[2, [0, 2]] = 0.5
w[3, 0] = 1
wing.share = w[:, 2:].sum(1)
body = np.tile(np.eye(4), (2, 1, 1))
body[1, 2, 3] = -0.1

flyer = Flyer.__new__(Flyer)
flyer.v, flyer.w, flyer.lean = v, w, 0
flyer.wings, flyer.wing_bones = {'Left': wing}, {'Left': 2}

def pose(hang):
    A = np.tile(np.eye(4), (w.shape[1], 1, 1))
    A[:2] = body
    skin = flyer.finish_pose(A, dict(REST, beat=0, hang=hang))
    np.testing.assert_allclose(A[:2], body)
    np.testing.assert_allclose(skin, flyer.skin(A), atol=1e-12)
    return skin

# Hanging bats have no floor. The grounded pose must clear the seam without
# stretching the wing or moving the support point.
hanging = pose(True)
np.testing.assert_allclose(hanging[:, 2], [0.1, -0.01, -0.02, 0], atol=1e-12)
standing = pose(False)
assert 0 < standing[2, 2] < 0.001
assert standing[3, 2] == 0
np.testing.assert_allclose(standing[0] - standing[1], hanging[0] - hanging[1])

# The four-legged rig exports joint matrices in bind space.
rig = Winged.__new__(Winged)
rig.v, rig.w, rig.wings = v, w, [wing]
rig.count, rig.chest = 2, 1
rig.bind = np.array([np.eye(4), np.eye(4), *wing.bind()[0]])
M, P = rig.add(body[None], [[*REST['wing'], 0]])
np.testing.assert_allclose(P[0], standing, atol=1e-12)
np.testing.assert_allclose(flyer.skin(M[0] @ np.linalg.inv(rig.bind)), standing, atol=1e-12)

# A trace of wing weight on a buried body point cannot drive the whole wing.
w[3, 0], w[3, 1], w[3, 2] = 0, 0.9999, 0.0001
wing.share = w[:, 2:].sum(1)
np.testing.assert_allclose(pose(False)[:3], standing[:3])
