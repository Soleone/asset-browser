"""Idle, Walk, Trot and Run with paws that stay where they stand. blender -b -P plant.py -- folder paws|hooves
Writes one file per clip (M: joint matrices, P: skin, per frame) and clips.json."""
import sys, json, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
import walk
F = np.load(Path(__file__).with_name('fox.npz'))
FPS = 24
LEGS = {'FL': (10, 11, 12, 12), 'FR': (7, 8, 9, 9), 'HL': (16, 17, 18, 19), 'HR': (20, 21, 22, 23)}
# forearm -> wrist
WRIST = {8: 24, 11: 25}
unit = lambda v: v / np.linalg.norm(v, axis=-1, keepdims=True)

# every vertex the paw bone owns
def paw(d, k, j):
    W = d[k + 'w']
    return np.flatnonzero(W[:, j] > 0.5 * W.sum(1))

def rigid(d, k, j, M, ids):
    v = d[k + 'v'][ids]
    return np.einsum('fab,vb->fva', M[:, j] @ np.linalg.inv(d['bind'][j]), np.c_[v, np.ones(len(v))])[..., :3]

def sole(d, k, j):
    v = d[k + 'v']
    x, y, _ = d['bind'][j][:3, 3]
    return np.flatnonzero((v[:, 2] < 0.025) & (v[:, 0] * x > 0) & (abs(v[:, 1] - y) < 0.15))

def frame(u, n):
    return np.stack([u, np.cross(n, u), n], -1)

def hinge(M, l):
    """The joint's one bending axis, fixed to the upper bone. A straight leg has no bend to read it from, so take it from all frames."""
    A, B, C = (M[:, i, :3, 3] for i in l[:3])
    R = M[:, l[0], :3, :3]
    h = np.einsum('fba,fb->a', R, np.cross(B - A, C - B))
    return unit(R @ h)

def square(n, u):
    return unit(n - u * (n * u).sum(-1, keepdims=True))

def solve(M, leg, move):
    a, b, c, e = leg
    M = M.copy()
    A, B, C = (M[:, i, :3, 3].copy() for i in (a, b, c))
    l1, l2 = (np.linalg.norm(v, axis=1) for v in (B - A, C - B))
    n = hinge(M, leg)
    G = C + move
    r = G - A
    want = np.linalg.norm(r, axis=1)
    now = np.linalg.norm(C - A, axis=1)
    d = np.clip(want, abs(l1 - l2) * 1.001, np.maximum((l1 + l2) * 0.999, now))
    r = unit(r)
    G = A + r * d[:, None]
    n2 = square(n, r)
    x = (l1 ** 2 - l2 ** 2 + d ** 2) / (2 * d)
    h = np.sqrt(np.maximum(l1 ** 2 - x ** 2, 0))
    K = A + r * x[:, None] - np.cross(n2, r) * h[:, None]
    for i, o, p, o2, p2 in ((a, A, B, A, K), (b, B, C, K, G)):
        R = frame(unit(p2 - o2), n2) @ frame(unit(p - o), square(n, unit(p - o))).transpose(0, 2, 1)
        M[:, i, :3, :3] = R @ M[:, i, :3, :3]
        M[:, i, :3, 3] = o2
        w = WRIST.get(i)
        if w:
            M[:, w, :3, :3] = R @ M[:, w, :3, :3]
            M[:, w, :3, 3] = o2 + np.einsum('fab,fb->fa', R, M[:, w, :3, 3] - o)
    for i in {c, e}:
        M[:, i, :3, 3] += G - C
    return (M, abs(want - d) * 1000)

def fold_wrists(M, z, full=None):
    """A lifted front paw hangs from a folded wrist; a paw on the ground or reaching forward keeps the wrist straight."""
    M = M.copy()
    for p, l in LEGS.items():
        w = WRIST.get(l[1])
        if not w:
            continue
        lift = np.clip(z[p] / (full or 0.22 * HIP), 0, 1)
        lift = lift * lift * (3 - 2 * lift)
        lift = (np.roll(lift, 1) + 2 * lift + np.roll(lift, -1)) / 4
        a = np.radians(np.clip((160 - bend(M, l)) * 0.6, 0, 48)) * lift
        A, B, C = (M[:, i, :3, 3] for i in l[:3])
        n = hinge(M, l)
        o = M[:, w, :3, 3].copy()
        c, q = (np.cos(-a)[:, None, None], np.sin(-a)[:, None, None])
        K = np.zeros((len(M), 3, 3))
        K[:, 0, 1], K[:, 0, 2], K[:, 1, 2] = (-n[:, 2], n[:, 1], -n[:, 0])
        K -= K.transpose(0, 2, 1)
        R = np.eye(3) + q * K + (1 - c) * K @ K
        for i in (w, l[3]):
            M[:, i, :3, :3] = R @ M[:, i, :3, :3]
        M[:, l[3], :3, 3] = o + np.einsum('fab,fb->fa', R, C - o)
    return M

def fold_knees(M, z, base):
    """A lifted front hoof hangs from a knee that points forward. The elbow stays by the chest, where a paw would lift it."""
    M = M.copy()
    for p in ('FL', 'FR'):
        a, b, c, _ = LEGS[p]
        w = WRIST[b]
        trunk = M[:, 4, :3, :3] @ np.linalg.inv(base[4, :3, :3])
        S, B, W, C = (M[:, i, :3, 3].copy() for i in (a, b, w, c))
        hang, whole = (np.einsum('fab,b->fa', trunk, unit(base[i, :3, 3] - base[a, :3, 3])) for i in (b, c))
        l1, l2, l3 = (np.linalg.norm(x, axis=1) for x in (B - S, W - B, C - W))
        side = square(np.einsum('fab,b->fa', trunk, np.array([1.0, 0, 0])), unit(C - S))
        want = unit(hang + 0.4 * (unit(C - S) - whole))
        share = np.clip(z[p] / 0.08, 0, 1)
        share = share * share * (3 - 2 * share)
        for _ in range(20):
            E = S + l1[:, None] * unit((1 - share[:, None]) * unit(B - S) + share[:, None] * want)
            far = np.linalg.norm(C - E, axis=1) > 0.9995 * (l2 + l3)
            share = np.where(far, 0.8 * share, share)
        r = C - E
        d = np.clip(np.linalg.norm(r, axis=1), abs(l2 - l3) * 1.001, l2 + l3)
        r = unit(r)
        x = (l2 ** 2 - l3 ** 2 + d ** 2) / (2 * d)
        ahead = np.cross(square(side, r), r)
        ahead *= np.where(ahead[:, 1] > 0, -1, 1)[:, None]
        K = E + r * x[:, None] + ahead * np.sqrt(np.maximum(l2 ** 2 - x ** 2, 0))[:, None]
        lifted = share > 1e-3
        for i, o, q, o2, q2 in ((a, S, B, S, E), (b, B, W, E, K), (w, W, C, K, C)):
            u, u2 = (unit(q - o), unit(q2 - o2))
            R = frame(u2, square(side, u2)) @ frame(u, square(side, u)).transpose(0, 2, 1)
            M[lifted, i, :3, :3] = (R @ M[:, i, :3, :3])[lifted]
            M[lifted, i, :3, 3] = o2[lifted]
    return M

def trail(M, z):
    """The Fox folds a trailing hind leg under itself, knee down. A real gallop stretches it out behind."""
    for p in ('HL', 'HR'):
        l = LEGS[p]
        A, B, C = (M[:, i, :3, 3] for i in l[:3])
        full = np.linalg.norm(B - A, axis=1) + np.linalg.norm(C - B, axis=1)
        r = C - A
        d = np.linalg.norm(r, axis=1)
        e = lambda x: np.clip(x, 0, 1) ** 2 * (3 - 2 * np.clip(x, 0, 1))
        w = e((r[:, 1] / full - 0.15) / 0.45) * e(z[p] / (0.2 * HIP))
        w = (np.roll(w, 1) + 2 * w + np.roll(w, -1)) / 4
        G = r / d[:, None]
        G[:, 2] -= 0.35 * w
        G = unit(G) * (d + w * 0.75 * np.maximum(0.93 * full - d, 0))[:, None]
        M, _ = solve(M, l, G - r)
    return M

def level(M, z, stand):
    """A paw about to land is flat, not heel first."""
    M = M.copy()
    for p, l in LEGS.items():
        e = l[3]
        ahead = -(M[:, e, :3, :3] @ np.linalg.inv(stand[e, :3, :3]))[:, :, 1]
        up = np.degrees(np.arcsin(np.clip(ahead[:, 2] / np.linalg.norm(ahead, axis=1), -1, 1)))
        w = np.clip(1.5 - z[p] / (0.12 * HIP), 0, 1)
        M[:, e, :3, :3] = walk.tip(np.maximum(up, 0) * w) @ M[:, e, :3, :3]
    return M

def bend(M, l):
    A, B, C = (M[:, i, :3, 3] for i in l[:3])
    return np.degrees(np.arccos(np.clip((unit(A - B) * unit(C - B)).sum(1), -1, 1)))

# cyclic runs of support
def runs(on):
    n = len(on)
    if on.all():
        return [np.arange(n)]
    s = [i for i in range(n) if on[i] and (not on[i - 1])]
    out = []
    for i in s:
        r = [i]
        while on[(r[-1] + 1) % n]:
            r.append((r[-1] + 1) % n)
        out.append(np.array(r))
    return out
HIP = F['bind'][2][2, 3]
NEAR = 0.07 * HIP
FADE = 0.1 * HIP

def support(clip):
    z, vy = ({}, {})
    for p, l in LEGS.items():
        q = rigid(F, '', l[3], F[clip], sole(F, '', l[3]))
        z[p] = q[..., 2].min(1)
        y = q[..., 1].mean(1)
        vy[p] = (np.roll(y, -1) - np.roll(y, 1)) * FPS / 2
    if clip == 'Idle':
        return ({p: np.roll(v, -(len(v) * 52 // 82)) for p, v in z.items()},
            {p: np.ones(len(v), bool) for p, v in z.items()}, 0.0)
    on = {p: (z[p] < NEAR) & (vy[p] > 0) for p in z}
    return (z, on, float(np.median(np.concatenate([vy[p][on[p]] for p in z]))))

# horizontal travel of what touches the ground, frame t to t+1
def patch_step(q, t, n):
    a, b = (q[t], q[(t + 1) % n])
    ids = a[:, 2] <= a[:, 2].min() + 0.003
    return (b[ids] - a[ids]).mean(0)[:2]

def lock(q, on, v):
    n = len(q)
    off = np.zeros((n, 2))
    fixed = np.zeros(n, bool)
    for r in runs(on):
        o = [np.zeros(2)]
        for t in r[:-1]:
            o.append(o[-1] + np.array([0, v / FPS]) - patch_step(q, t, n))
        o = np.array(o)
        off[r] = o - (o.max(0) + o.min(0)) / 2
        fixed[r] = True
    k = np.flatnonzero(fixed)
    for i in range(2):
        off[:, i] = np.interp(np.arange(n), np.r_[k - n, k, k + n], np.tile(off[k, i], 3))
    return off

def strain(d, P):
    """How far a clip pulls the skin: the share of its edges that some frame stretches badly."""
    f, rest = (d['skin_f'], d['skin_v'])
    E = np.unique(np.sort(np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), 1), axis=0)
    L = np.linalg.norm(rest[E[:, 0]] - rest[E[:, 1]], axis=1)
    E, L = (E[L > 1e-06], L[L > 1e-06])
    ratio = np.linalg.norm(P[:, E[:, 0]] - P[:, E[:, 1]], axis=2) / L
    return float(((ratio > 1.5) & ((ratio - 1) * L > 0.02)).any(0).mean())

def slide(P, on, v, paws):
    """The farthest a standing paw moves over the ground in one frame, in millimeters."""
    slip = []
    for p in LEGS:
        q = P[:, paws[p]]
        for r in runs(on[p]):
            for t in r if len(r) == len(q) else r[:-1]:
                slip.append(np.linalg.norm(patch_step(q, t, len(q)) - [0, v / FPS]))
    return max(slip) * 1000

def planted(d, clip, stand, drop, paws, hooves):
    """One clip with its paws held to the ground and the body lowered by a share of the hip height, so that they reach."""
    hip = d['bind'][2][2, 3]
    if gait := walk.gaits(hooves).get(clip):
        fold = (lambda M, z: fold_knees(M, z, stand)) if hooves else lambda M, z: fold_wrists(M, z, 0.19)
        M, _, on, v, miss = walk.make(d, stand, gait, drop, LEGS, WRIST, paws.get, solve, fold)
        return (M, on, v, miss)
    z, on, v = support(clip)
    s = hip / HIP
    M = fold_wrists(d[clip].astype(float), z)
    if clip == 'Run':
        M = level(trail(M, z), z, stand)
    M[:, 1:, 2, 3] -= drop * hip
    base = M
    for p, l in LEGS.items():
        q = rigid(d, 'skin_', l[3], base, paws[p])
        low = q[..., 2].min(1)
        lift = np.maximum(z[p] - NEAR, 0)
        w = np.clip(1 - lift / FADE, 0, 1)
        move = np.zeros((len(base), 3))
        move[:, 2] = w * (s * lift - low) + (1 - w) * np.maximum(-low, 0)
        move[:, :2] = lock(q, on[p], v * s)
        M, _ = solve(M, l, move)
    return (M, on, v * s, 0)

def main(folder, hooves):
    d = np.load(folder / 'rigged.npz')
    W = d['skin_w'] / d['skin_w'].sum(1, keepdims=True)
    rest = np.c_[d['skin_v'], np.ones(len(d['skin_v']))]
    paws = {p: paw(d, 'skin_', l[3]) for p, l in LEGS.items()}
    stand = None
    report = {}
    for clip in ('Idle', 'Walk', 'Trot', 'Run'):
        gait = clip in walk.gaits(hooves)
        tries = []
        # the least crouch that keeps the paws still and in reach, or the stillest one
        for drop in range(11) if gait else range(0, 15, 2):
            M, on, v, miss = planted(d, clip, stand, drop / 100, paws, hooves)
            P = np.einsum('vj,fjab,vb->fva', W, M @ np.linalg.inv(d['bind']), rest, optimize=True)[..., :3]
            best = (slide(P, on, v, paws), drop, M, P, v)
            if best[0] <= (0.8 if clip == 'Run' else 0.4) and miss < 0.5:
                break
            tries.append(best)
        else:
            best = min(tries, key=lambda t: t[0])
        slip, drop, M, P, v = best
        if clip == 'Idle':
            stand = M[0]
        np.savez(folder / f'{clip}.npz', M=M, P=P)
        report[clip] = dict(frames=len(M), loops=True, metres_per_second=0 if clip == 'Idle' else round(float(v), 3),
            slip_mm=round(float(slip), 2), crouch=drop / 100, stretched=round(strain(d, P), 4),
            lowest_mm=round(float(P[..., 2].min()) * 1000, 1))
        print(clip, report[clip])
    (folder / 'clips.json').write_text(json.dumps(report))

if __name__ == '__main__':
    folder, feet = sys.argv[sys.argv.index('--') + 1:]
    main(Path(folder), feet == 'hooves')
