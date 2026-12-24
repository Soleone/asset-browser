"""Surface -> automatic joints -> Fox-family rig, cage weights, three clips. blender -b -P rig.py -- folder paws|hooves.
Writes rigged.npz."""
import sys, numpy as np
from pathlib import Path
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import barycentric_transform
folder, feet = sys.argv[sys.argv.index('--') + 1:]
folder = Path(folder)
sys.path.insert(0, str(Path(__file__).parent))
from fit import fit
from weights import along as bone_shares, muscle
F = np.load(Path(__file__).with_name('fox.npz'))
half_human = not (folder / 'mouth.npz').exists()
mesh = np.load(folder / ('shape.npz' if half_human else 'mouth.npz'))
v, f = (mesh['v'].astype(float), mesh['f'])
names = [str(n) for n in F['names']]
par = F['parents'].copy()
old = F['bind'].astype(float)
nf = len(names)
J, info = fit(v, f) if half_human else fit(mesh['closed_v'], mesh['closed_f'], np.load(folder / 'shape.npz')['tail'])
J['b_Jaw'] = J['b_Head_05'] if half_human else mesh['hinge']
if feet == 'hooves':
    # what looks like the front knee of a horse is its wrist, halfway up the leg
    for side, arm, hand in (('Right', '07', '08'), ('Left', '010', '011')):
        J[f'b_{side}Wrist'] = 0.45 * J[f'b_{side}Hand_{hand}'] + 0.55 * J[f'b_{side}ForeArm_{arm}']
# The Fox has no wrist. Add one per front leg, between forearm and hand: indices 24 and 25.
for side, arm, hand in (('Right', 8, 9), ('Left', 11, 12)):
    names.append(f'b_{side}Wrist')
    par = np.append(par, arm)
    par[hand] = len(names) - 1
    m = old[arm].copy()
    m[:3, 3] = 0.58 * old[hand, :3, 3] + 0.42 * old[arm, :3, 3]
    old = np.concatenate([old, m[None]])
# hinged on the head
names.append('b_Jaw')
par = np.append(par, 6)
old = np.concatenate([old, old[6:7]])
JAW = 26
order = [i for i in range(2, nf) if i not in (9, 12)] + [24, 25, 9, 12, JAW]
bind = old.copy()
for k, p in J.items():
    bind[names.index(k), :3, 3] = p
s = bind[2, 2, 3] / old[2, 2, 3]
wide = (info['back'] - info['belly']) / F['trunk']
print('hip scale', round(s, 3), 'trunk scale', round(wide, 3),
    {k: round(float(x), 3) if not isinstance(x, (list, tuple)) else x for k,
    x in info.items() if k not in ('widths', 'paws', 'limbs', 'tail', 'neck')})

def rot(x, y):
    c = x @ y
    w = np.cross(x, y)
    K = np.array([[0, -w[2], w[1]], [w[2], 0, -w[0]], [-w[1], w[0], 0]])
    return np.eye(3) + K + K @ K / (1 + c)
src = F['v'].astype(float)
W = np.c_[F['w'].astype(float), np.zeros((len(F['v']), 3))]
W /= W.sum(1, keepdims=True)
cage = np.zeros_like(src)
for i in range(len(names)):
    kids = [k for k in range(len(names)) if par[k] == i]
    R = np.eye(3)
    ax = np.zeros(3)
    st = wide
    if kids and i > 1:
        x, y = (old[kids[0], :3, 3] - old[i, :3, 3], bind[kids[0], :3, 3] - bind[i, :3, 3])
        lx, ly = (np.linalg.norm(x), np.linalg.norm(y))
        if lx > 1e-05 and ly > 1e-05:
            ax = x / lx
            st = ly / lx
            R = rot(ax, y / ly)
    q = src - old[i, :3, 3]
    al = q @ ax
    cage += W[:, i:i + 1] * ((q * wide + al[:, None] * ax * (st - wide)) @ R.T + bind[i, :3, 3])
tri = F['f']
tree = BVHTree.FromPolygons(cage.tolist(), tri.tolist(), all_triangles=True)
w = np.zeros((len(v), len(names)))
for i, p in enumerate(v):
    h, _, t, _ = tree.find_nearest(Vector(p))
    ids = tri[t]
    b = np.array(barycentric_transform(h, *map(Vector, cage[ids].tolist()),
        *map(Vector, np.eye(3).tolist()))).clip(0, 1)
    w[i] = b @ W[ids]
top = np.argsort(w, 1)[:, :-4]
np.put_along_axis(w, top, 0, 1)
w /= w.sum(1, keepdims=True)
# Smooth along edges, split seams welded by position, to hide the coarse cage.
_, weld = np.unique(np.round(v, 5), axis=0, return_inverse=True)
weld = weld.ravel()
n = weld.max() + 1
E = np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
E = np.unique(np.sort(weld[E], 1), axis=0)
E = E[E[:, 0] != E[:, 1]]
q = np.zeros((n, len(names)))
q[weld] = w
deg = np.bincount(E.ravel(), minlength=n)[:, None]
for _ in range(int(np.clip(len(v) / 900, 2, 14))):
    z = np.zeros_like(q)
    np.add.at(z, E[:, 0], q[E[:, 1]])
    np.add.at(z, E[:, 1], q[E[:, 0]])
    q = 0.5 * q + 0.5 * z / np.maximum(deg, 1)
# Ownership along the skin: a tail hanging beside a thigh, or two close legs, must not share weights.
import heapq
pos = np.zeros((n, 3))
pos[weld] = v
near = [[] for _ in range(n)]
for i, j in E:
    l = float(np.linalg.norm(pos[i] - pos[j]))
    near[i].append((j, l))
    near[j].append((i, l))

def walk(seeds):
    dist = np.full(n, np.inf)
    dist[seeds] = 0
    heap = [(0.0, int(i)) for i in seeds]
    while heap:
        c, i = heapq.heappop(heap)
        if c > dist[i]:
            continue
        for j, l in near[i]:
            if c + l < dist[j]:
                dist[j] = c + l
                heapq.heappush(heap, (c + l, j))
    return dist
H = info['height']
z0 = pos[:, 2].min()
legs = [(7, 8, 24, 9), (10, 11, 25, 12), (20, 21, 22, 23), (16, 17, 18, 19)]
tail = (13, 14, 15)
owner = np.full(n, -1)
reach = np.full(n, np.inf)
for k, (x, y, top) in enumerate(info['limbs']):
    r = walk(np.flatnonzero((pos[:, 2] - z0 < 0.03 * H) & (np.hypot(pos[:, 0] - x, pos[:, 1] - y) < 0.09 * H)))
    m = (pos[:, 2] - z0 < top) & (r < 1.5 * top) & (r < reach)
    owner[m] = k
    reach[m] = r[m]
r = walk([int(np.linalg.norm(pos - info['tail'], axis=1).argmin())])
root = pos[:, 1] >= np.quantile(pos[:, 1], 0)
b1, b2, b3 = (bind[i, :3, 3] for i in tail)
at = lambda p: r[np.argsort(np.linalg.norm(pos - p, axis=1))[:12]].min()
d1, d2, d3 = (at(b1), at(b2), at(b3))
print('tail skin distance root/mid/end', round(d1, 3), round(d2, 3), round(d3, 3))

# distance to a centreline, and how far along it (joint index units)
def line(pts):
    best = np.full(n, np.inf)
    u = np.zeros(n)
    for k, (a_, b_) in enumerate(zip(pts, pts[1:])):
        c = b_ - a_
        h = np.clip((pos - a_) @ c / max(c @ c, 1e-09), 0, 1)
        e = np.linalg.norm(pos - a_ - h[:, None] * c, axis=1)
        m = e < best
        best[m] = e[m]
        u[m] = k + h[m]
    return (best, u)
far, along = line([b1, b2, b3, np.array(info['tail'])])
limb = np.array([line([bind[i, :3, 3] for i in ch] + [np.array([x, y, z0])])[0] for ch,
    (x, y, _) in zip(legs, info['limbs'])])
mine = (r < 1.1 * d1) & (far < limb.min(0)) & (far < 0.09 * H) & (along > 0.12)
owner[mine] = 4
print('owned per limb scale', np.bincount(owner + 1, minlength=6).tolist(), 'of', n, 'tail d', round(d1, 3),
    round(d2, 3), round(d3, 3), 'unreached', int(np.isinf(r).sum()))
q[:, [i for ch in legs for i in ch]] = 0
q /= np.maximum(q.sum(1, keepdims=True), 1e-09)
q[q.sum(1) < 1e-06, 2] = 1
x0 = np.median(bind[2:6, 0, 3])
print('leg radii', end=' ')
for k, (ch, t) in enumerate(zip(legs, info['widths'])):
    J_ = [bind[i, :3, 3] for i in ch]
    J_.append(np.array([J_[-1][0], J_[-1][1] - 0.03 * H, z0]))
    rad = [np.interp(j[2] - z0, t[:, 0], t[:, 3:5].mean(1) / 2) for j in J_]
    print(np.round(rad[:-1], 3).tolist(), end=' ')
    side = np.sign(J_[0][0] - x0)
    g = muscle(pos, J_[0], J_[1], (0.27 if k > 1 else 0.2) * abs(info['hind_y'] - info['front_y']), side, x0)
    g[owner == k] = np.maximum(g[owner == k], np.clip((bind[ch[1], 2, 3] + 0.6 * rad[1] - pos[owner == k][:, 2]) /
        (1.2 * rad[1]), 0, 1))
    g[(owner >= 0) & (owner != k)] = 0
    share = bone_shares(pos, J_, rad, 0.38)
    # trunk skin never follows the shin
    free = owner != k
    share[free] = np.c_[share[free][:, :1] + share[free][:, 2:].sum(1, keepdims=True), share[free][:, 1:2],
        0 * share[free][:, 2:]]
    q *= 1 - g[:, None]
    q[:, ch] += g[:, None] * share
print()
q[owner != 4] *= np.isin(np.arange(len(names)), (14, 15), invert=True)
i = np.flatnonzero(owner == 4)
e = along[i]
t = np.zeros((len(i), len(names)))
t[:, 15] = np.clip(e - 1.5, 0, 1)
t[:, 13] = np.clip(1.5 - e, 0, 1)
t[:, 14] = 1 - t[:, 15] - t[:, 13]
q[i] = t
q[q.sum(1) < 1e-06, 2] = 1
q /= q.sum(1, keepdims=True)
if info['neck'] is not None:
    # the Fox's neck is too short to say which skin is whose here
    skin, u = line(info['neck'])
    ends = np.r_[0, np.cumsum(np.linalg.norm(np.diff(info['neck'], axis=0), axis=1))]
    u = np.interp(u, np.arange(len(ends)), ends)
    face = ends[-1] - np.linalg.norm(info['neck'][-1] - bind[6, :3, 3])
    at_chest = pos[:, 1] < bind[5, 1, 3] + 0.1 * H
    share = np.clip(u / (0.12 * ends[-1]), 0, 1) * at_chest * (owner < 0)
    beyond = np.clip((u - face) / (0.05 * ends[-1]) + 0.5, 0, 1)
    q *= 1 - share[:, None]
    q[:, 4] += q[:, [5, 6]].sum(1)
    q[:, [5, 6]] = np.c_[share * (1 - beyond), share * beyond]
# fused limbs stay apart
cross = (owner[E[:, 0]] != owner[E[:, 1]]) & (owner[E] >= 0).all(1)
E = E[~cross]
fused = np.flatnonzero([len({owner[k] for k in weld[t]} - {-1}) > 1 for t in f])
print('faces fused between limbs, ', len(fused))
# soften where legs meet the trunk; keep the joints further down crisp
soft = np.ones(n) * 0.5
for k, ch in enumerate(legs):
    m = owner == k
    soft[m] = 0.5 * np.clip((pos[m, 2] - bind[ch[1], 2, 3]) / (0.12 * H) + 0.2, 0.12, 1)
for i in range(int(np.clip(len(v) / 900, 4, 16))):
    z = np.zeros_like(q)
    np.add.at(z, E[:, 0], q[E[:, 1]])
    np.add.at(z, E[:, 1], q[E[:, 0]])
    a_ = soft[:, None] * (1 if i < 3 else soft[:, None] > 0.12)
    q = (1 - a_) * q + a_ * z / np.maximum(deg, 1)
# spread the pull of a swinging leg over the whole flank, without softening the leg itself
trunk = (owner < 0) * 1.0
for _ in range(3):
    z = np.zeros(n)
    np.add.at(z, E[:, 0], trunk[E[:, 1]])
    np.add.at(z, E[:, 1], trunk[E[:, 0]])
    trunk = 0.5 * trunk + 0.5 * z / np.maximum(deg[:, 0], 1)
for _ in range(60):
    z = np.zeros_like(q)
    np.add.at(z, E[:, 0], q[E[:, 1]])
    np.add.at(z, E[:, 1], q[E[:, 0]])
    a_ = 0.6 * trunk[:, None]
    q = (1 - a_) * q + a_ * z / np.maximum(deg, 1)
# the part of a paw that stands on the ground is solid, or it smears as the ankle turns
for k, ch in enumerate(legs):
    tall = bind[ch[3], 2, 3] - z0
    i = np.flatnonzero((owner == k) & (pos[:, 2] - z0 < 1.1 * tall))
    b = np.clip((1.1 * tall - (pos[i, 2] - z0)) / (0.35 * tall), 0, 1)[:, None]
    q[i] *= 1 - b
    q[i, ch[3]] += b[:, 0]
w = q[weld]
if not half_human:
    w[:, JAW] = w[:, 5:7].sum(1) * mesh['jaw']
    w[:, 5:7] *= 1 - mesh['jaw'][:, None]
top = np.argsort(w, 1)[:, :-4]
np.put_along_axis(w, top, 0, 1)
w /= w.sum(1, keepdims=True)
# Legs take the Fox's stance: undo splay and different rest angles; paws only turn to face forward.
C = [np.eye(3) for _ in names]
for ch in ((7, 8, 24, 9), (10, 11, 25, 12), (16, 17, 18, 19), (20, 21, 22, 23)):
    for i, k in zip(ch, ch[1:]):
        x, y = (bind[k, :3, 3] - bind[i, :3, 3], old[k, :3, 3] - old[i, :3, 3])
        C[i] = rot(x / np.linalg.norm(x), y / np.linalg.norm(y))
for i, e in zip((9, 12, 23, 19), info['paws']):
    C[i] = rot(np.array([*e / np.linalg.norm(e), 0]), np.array([0, -1.0, 0]))
# the idle starts where the head looks straight ahead
still = F['Idle'].shape[0] * 52 // 82
out = dict({} if info['neck'] is None else {'neck': info['neck']}, fused=f[fused], names=np.array(names), parents=par, bind=bind, skin_v=v, skin_f=f,
    skin_w=w)
for c in ('Idle', 'Walk', 'Run'):
    P = F[c].astype(float)
    P = np.roll(P, -still, 0) if c == 'Idle' else P
    P = np.concatenate([P, P[:, [8, 11, 6]]], 1)
    P[:, 24:26, :3, 3] = np.stack([P[:, a, :3, 3] + P[:, a, :3, :3] @ old[a, :3, :3].T @
        (old[k, :3, 3] - old[a, :3, 3]) for a, k in ((8, 24), (11, 25))], 1)
    M = P.copy()
    for i in order:
        M[:, i, :3, :3] = P[:, i, :3, :3] @ old[i, :3, :3].T @ C[i] @ bind[i, :3, :3]
    for i in order:
        p = par[i]
        M[:, i, :3, 3] = bind[i, :3, 3] + s * (P[:, i, :3, 3] - old[i, :3, 3]) if i == 2 else M[:, p, :3,
            3] + np.einsum('fab,b->fa', M[:, p, :3, :3] @ bind[p, :3, :3].T, bind[i, :3, 3] - bind[p, :3, 3])
    out[c] = M
np.savez(folder / 'rigged.npz', **out)
