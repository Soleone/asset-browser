"""Give a creature its own proportions: every mesh comes out with the pose guide's long legs and raised tail.
blender -b -P shape.py -- folder legs tail droop: shares of the length it has, and degrees the tail hangs.
Writes shape.blend and shape.npz."""
import bpy, bmesh, sys, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from fit import fit, pieces
from weights import step
out, *look = sys.argv[sys.argv.index('--') + 1:]
look_legs, look_tail, look_droop = map(float, look)
bpy.ops.wm.open_mainfile(filepath=out + '/prep.blend')
body = bpy.data.objects['Creature']
m = np.load(out + '/prep.npz')
v, f = (m['v'].astype(float), m['f'])
H = np.ptp(v[:, 2])
l = pieces(v, f)
n = np.bincount(l)
crumbs = np.isin(l, np.flatnonzero((n > 0) & (n < 0.01 * len(f))))
lost = set(np.unique(f[crumbs]).tolist()) - set(np.unique(f[~crumbs]).tolist())
# floating whisker ends and fur tufts
if lost:
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bmesh.ops.delete(bm, geom=[w for w in bm.verts if w.index in lost], context='VERTS')
    bm.to_mesh(body.data)
    bm.free()
body.data.calc_loop_triangles()
v = np.array([w.co for w in body.data.vertices])
f = np.array([t.vertices[:] for t in body.data.loop_triangles])
J, info = fit(v, f)
z0 = v[:, 2].min()
line = [J['b_Tail01_012'], J['b_Tail02_013'], J['b_Tail03_014'], np.array(info['tail'])]
far = np.full(len(v), np.inf)
along = np.zeros(len(v))
s = 0
for a, b in zip(line, line[1:]):
    c = b - a
    h = np.clip((v - a) @ c / (c @ c), 0, 1)
    d = np.linalg.norm(v - a - h[:, None] * c, axis=1)
    k = d < far
    far[k] = d[k]
    along[k] = s + h[k] * np.linalg.norm(c)
    s += np.linalg.norm(c)
limb = np.min([np.hypot(v[:, 0] - x, v[:, 1] - y) + 9 * (v[:, 2] - z0 > top) for x, y, top in info['limbs'][2:]], 0)
root = line[0]
reach = ((far < 0.13 * H) | (v[:, 1] > root[1] + 0.08 * H) & (far < 0.35 * H)) & (limb > 0.05 * H) & (v[:, 1] >
    root[1] - 0.02 * H)
k = look_tail
# Shorten along the tail so that it never folds back: full length at the root, easing to k; then thin it a little and let it hang.
r = np.linspace(0, s, 200)
short = np.interp(along, r, np.r_[0, np.cumsum((1 + (k - 1) * step(r / (0.3 * s)))[1:]) * r[1]])
spine_ = lambda x: np.c_[[np.interp(x, np.r_[0, np.cumsum([np.linalg.norm(b - a) for a, b in zip(line, line[1:])])],
    np.array(line)[:, c]) for c in range(3)]].T
off_ = v - spine_(along)
c = spine_(along) - root
c *= (short / np.maximum(along, 1e-09))[:, None]
thin = 1 + (min(1, max(k, 0.45)) - 1) * step(along / (0.5 * s))
tail = np.where(reach[:, None], root + c + off_ * thin[:, None], v)
# some meshes come with a tail that hangs already
fall = line[1] - root
hangs = np.degrees(np.arctan2(-fall[2], np.hypot(*fall[:2])))
t = np.radians(min(max(hangs, 0) - look_droop, 0)) * step(along / (0.45 * s)) * reach
q = tail - root
tail = root + np.c_[q[:, 0], np.cos(t) * q[:, 1] - np.sin(t) * q[:, 2], np.sin(t) * q[:, 1] + np.cos(t) * q[:, 2]]
k = look_legs
foot, knee = (0.07 * H, 0.9 * info['belly'])
z = tail[:, 2] - z0
tail[:, 2] = z0 + np.minimum(z, foot) + k * np.clip(z - foot, 0, knee - foot) + np.maximum(z - knee, 0)
body.data.vertices.foreach_set('co', tail.astype(np.float32).ravel())
body.data.update()
tail = np.array([w.co for w in body.data.vertices])
if wings := bpy.data.objects.get('Wings'):
    # they come down with the back
    for w in wings.data.vertices:
        w.co.z += (k - 1) * (knee - foot)
np.savez(out + '/shape.npz', v=tail, f=f, tail=tail[np.argmin(np.linalg.norm(v - info['tail'], axis=1))])
bpy.ops.wm.save_as_mainfile(filepath=out + '/shape.blend')
print('shape crumbs removed', len(lost), 'height', round(H, 2), 'to', round(float(np.ptp(tail[:, 2])), 2))
