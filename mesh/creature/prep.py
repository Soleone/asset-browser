"""Turn a generated GLB to face -Y with soles at Z=0, at the length every later step is tuned for.
blender -b -P prep.py -- in.glb folder [wings]. Writes prep.blend and prep.npz, or reject.txt when the mesh is not worth rigging."""
import bpy, sys, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
import pluck
from body import load, save, without_scraps
from fit import surface_points, legs
from gate import fused, problem
# Meters. Distances in the later steps assume about this size; bake.py gives the creature its own back.
LENGTH = 1.5
src, out, *wings = sys.argv[sys.argv.index('--') + 1:]
body, v, f = without_scraps(load(src)[0])
if wings:
    # they come back when the rest can walk
    try:
        v, f = pluck.off(body, v, f)
    except pluck.Reject as reason:
        (Path(out) / 'reject.txt').write_text(str(reason))
        sys.exit()
as_loaded = v.copy()
p = surface_points(v, f, 20000)
xy = p[:, :2] - p[:, :2].mean(0)
w, e = np.linalg.eigh(xy.T @ xy)
a0 = np.arctan2(*e[:, 1][::-1])

def turned(a):
    c, s = (np.cos(-np.pi / 2 - a), np.sin(-np.pi / 2 - a))
    q = xy @ np.array([[c, s], [-s, c]])
    return q

# how well left matches right, best over small shifts of the midline
def mirror(a):
    q = np.c_[turned(a), p[:, 2]]
    h = np.ptp(p[:, 2]) / 28
    best = 0
    for m in np.linspace(-1.5, 1.5, 7) * h + np.median(q[:, 0]):
        k = {tuple(c) for c in np.floor((q - [m, 0, 0]) / h).astype(int)}
        best = max(best, len(k & {(-1 - x, y, z) for x, y, z in k}) / len(k))
    return best
tries = [a0 + np.radians(d) for d in np.arange(-20, 21, 2.5)]
score = [mirror(a) for a in tries]
a = tries[int(np.argmax(score))]
q = np.c_[turned(a), p[:, 2]]
q[:, 2] -= q[:, 2].min()
H = np.percentile(q[:, 2], 99.5)
try:
    T = legs(q, H, 0.018 * H)
except ValueError:
    (Path(out) / 'reject.txt').write_text('This mesh does not stand on four separate legs')
    sys.exit()
fy, hy = (np.mean([np.median(t[:, 2]) for t in T[i:i + 2]]) for i in (0, 2))
low = 0.8 * min((t[-1, 0] for t in T))

# how far the paw sticks out past the ankle along the body
def toes(t):
    near = np.hypot(q[:, 0] - t[0, 1], q[:, 1] - t[0, 2]) < 0.13 * H
    mid = lambda lo, hi: np.percentile(q[near & (q[:, 2] >= lo * H) & (q[:, 2] < hi * H), 1], [3, 97]).mean()
    return mid(0, 0.035) - mid(0.09, 0.14)
# toes point forward on every animal; a raised tail can pass for a head
try:
    toe = np.mean([toes(t) for t in T]) / H
except IndexError:
    (Path(out) / 'reject.txt').write_text('A leg of this mesh ends in the air')
    sys.exit()
turn = toe > 0
if 'Human' in bpy.data.objects:
    # what waist.py cut already faces -Y
    turn = np.cos(-np.pi / 2 - a) < 0
if turn:
    a += np.pi
    T = [np.c_[t[:, 0], -t[:, 1:3], t[:, 3:]] for t in (T[3], T[2], T[1], T[0])]
fy, hy = (np.mean([np.median(t[:, 2]) for t in T[i:i + 2]]) for i in (0, 2))
r = -1 if turn else 1
c = []
for y in np.linspace(fy + 0.15 * (hy - fy), hy - 0.15 * (hy - fy), 9):
    k = (abs(r * q[:, 1] - y) < 0.05 * (hy - fy)) & (q[:, 2] > 1.2 * low)
    c.append((y, np.percentile(r * q[k, 0], [4, 96]).mean()))
# the trunk's midline points forward
d = (-np.polyfit(*np.array(c).T, 1)[0], -1)
yaw = np.arctan2(d[0], -d[1])
a += np.clip(yaw, -0.4, 0.4)
c, s = (np.cos(-np.pi / 2 - a), np.sin(-np.pi / 2 - a))
v[:, :2] = v[:, :2] @ np.array([[c, s], [-s, c]])
mid = (v.min(0) + v.max(0)) / 2
v -= [np.median(v[:, 0]), mid[1], v[:, 2].min()]
v *= LENGTH / np.ptp(v, 0).max()
# without its wings it has holes, so pluck.py looked for those before
if reason := (fused if wings else problem)(v, f):
    (Path(out) / 'reject.txt').write_text(reason)
    sys.exit()
print('turned deg', round(float(np.degrees(-np.pi / 2 - a)), 1), 'mirror match', round(max(score), 2), 'toe offset',
    round(float(toe), 3), 'size', np.ptp(v, 0).round(3), len(v), len(f))
np.savez(out + '/prep.npz', v=v, f=f)
if wings:
    pluck.follow(as_loaded, v)
save(body, v, out + '/prep.blend')
