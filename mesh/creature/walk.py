"""An even four-beat walk and a trot, built per creature. The Fox's own walk limps: one hind leg barely lifts and the head dips once per stride.
The trunk keeps the Fox's motion, made the same for the left and the right step. The paws follow one path, a quarter stride apart."""
import numpy as np
# stride in hip heights; duty: share of it each paw spends on the ground; start: when each paw leaves it; bounce: trunk
# rise in hip heights, so many times a stride and highest at top; rock: degrees the trunk pitches once a stride;
# tuck: degrees a lifted foot tips; sway: share of the Fox trunk motion kept
WALK = dict(frames=24, stride=1.2, duty=0.63, start={'FR': 0.12, 'FL': 0.62, 'HL': 0.3, 'HR': 0.8},
    lift={'F': 0.19, 'H': 0.17}, tuck={'F': 55, 'H': 42}, bounce=0, beats=2, top=0, rock=0, sway=1)
TROT = dict(WALK, frames=16, stride=1.75, duty=0.44, start={'FR': 0.03, 'FL': 0.53, 'HL': 0.0, 'HR': 0.5},
    lift={'F': 0.24, 'H': 0.19}, bounce=0.035, sway=0.5)
# One hind hoof lands after the other, then the front ones, then all four are in the air. The Fox bounds instead.
GALLOP = dict(WALK, frames=14, stride=3, duty=0.27, start={'HL': 0.27, 'HR': 0.39, 'FL': 0.59, 'FR': 0.73},
    lift={'F': 0.34, 'H': 0.26}, tuck={'F': 85, 'H': 60}, bounce=0.04, beats=1, top=0.87, rock=6, sway=0)

def gaits(hooves):
    """The gaits that are built here. The others come from the Fox."""
    if not hooves:
        return {'Walk': WALK, 'Trot': TROT}
    return {'Walk': dict(WALK, tuck={'F': 70, 'H': 42}), 'Trot': dict(TROT, tuck={'F': 85, 'H': 50}), 'Run': GALLOP}
# middle of the step, behind the shoulder or hip
MIDDLE = {'F': 0.04, 'H': 0.05}

def curve(keys, t):
    """Smooth through the keys without overshoot (monotone cubic)."""
    x = np.array(sorted(keys), float)
    y = np.array([np.atleast_1d(keys[k]) for k in sorted(keys)], float)
    h = np.diff(x)[:, None]
    d = np.diff(y, axis=0) / h
    m = np.zeros_like(y)
    a, b = (d[:-1], d[1:])
    w1, w2 = (2 * h[1:] + h[:-1], h[1:] + 2 * h[:-1])
    same = a * b > 0
    m[1:-1][same] = ((w1 + w2) / (w1 / np.where(same, a, 1) + w2 / np.where(same, b, 1)))[same]
    t = np.clip(t, x[0], x[-1])
    i = np.clip(np.searchsorted(x, t, 'right') - 1, 0, len(h) - 1)
    h = h[i]
    u = (t - x[i])[:, None] / h
    return (1 + 2 * u) * (1 - u) ** 2 * y[i] + u * (1 - u) ** 2 * h * m[i] + u * u * (3 - 2 * u) * y[i +
        1] + u * u * (u - 1) * h * m[i + 1]

def tip(deg):
    a = np.radians(deg)
    c, s, o = (np.cos(a), np.sin(a), 0 * a)
    return np.moveaxis(np.array([[o + 1, o, o], [o, c, -s], [o, s, c]]), 2, 0)

def nearest(R):
    u, _, v = np.linalg.svd(R)
    return u @ v

def even_trunk(d, FRAMES, sway):
    """The Fox walk's trunk, averaged with its own mirror image half a stride later."""
    src = d['Walk'].astype(float)
    n = len(src)
    t = np.arange(FRAMES) * n / FRAMES
    i = t.astype(int)
    w = (t - i)[:, None, None, None]
    A = (1 - w) * src[i] + w * src[(i + 1) % n]
    bind, par = (d['bind'].astype(float), d['parents'])
    S = np.diag([-1.0, 1, 1])
    half = lambda x: np.roll(x, -FRAMES // 2, 0)
    B = np.repeat(bind[None], FRAMES, 0)
    for j in (2, 3, 4, 5, 6, 13, 14, 15, 26):
        D = nearest(A[:, j, :3, :3] @ np.linalg.inv(bind[j, :3, :3]))
        D = nearest(D + S @ half(D) @ S)
        D = nearest(sway * D + (1 - sway) * nearest(D.mean(0)))
        B[:, j, :3, :3] = D @ bind[j, :3, :3]
        if j == 2:
            p = A[:, 2, :3, 3] - bind[2, :3, 3]
            q = half(p) * [-1, 1, 1]
            B[:, 2, :3, 3] += (p + q) / 2
        else:
            k = par[j]
            B[:, j, :3, 3] = B[:, k, :3, 3] + B[:, k, :3,
                :3] @ np.linalg.inv(bind[k, :3, :3]) @ (bind[j, :3, 3] - bind[k, :3, 3])
    return B

def make(d, base, G, drop, legs, wrists, paw, solve, fold):
    """G: one of the gaits, base: the standing pose. Returns the clip, lift per paw in hip heights, which frames each paw stands, ground speed, worst miss in mm."""
    FRAMES, STRIDE, DUTY, START, LIFT = (G[k] for k in ('frames', 'stride', 'duty', 'start', 'lift'))
    H = d['bind'][2][2, 3]
    M = even_trunk(d, FRAMES, G['sway'])
    t = np.arange(FRAMES) / FRAMES
    # twice a stride the trunk is lowest over the middle of a step
    top = G['top'] if G['beats'] == 1 else START['FR'] + 0.75 - DUTY / 2
    M[:, 2:, 2, 3] += (G['bounce'] * np.cos(2 * np.pi * G['beats'] * (t - top)) - drop)[:, None] * H
    # nose down over the front feet; the neck gives back most of it
    for j, share in ((2, 1), (5, -0.7)):
        R = tip(-G['rock'] * share * np.cos(2 * np.pi * (t - 0.05)))
        o = M[:, j, :3, 3].copy()
        for k in (5, 6, 26) if j == 5 else (2, 3, 4, 5, 6, 13, 14, 15, 26):
            M[:, k, :3, :3] = R @ M[:, k, :3, :3]
            M[:, k, :3, 3] = o + np.einsum('fab,fb->fa', R, M[:, k, :3, 3] - o)
    travel = STRIDE * DUTY * H
    mid = np.median(d['bind'][2:6, 0, 3])
    goals = {}
    lift = {}
    on = {}
    for p, l in legs.items():
        k = d['parents'][l[0]]
        T = M[:, k] @ np.linalg.inv(base[k])
        for i in {*l, wrists.get(l[1], l[1])}:
            M[:, i] = T @ base[i]
        phase = (np.arange(FRAMES) / FRAMES - START[p]) % 1
        air = 1 - DUTY
        fly = phase < air
        u = np.clip(phase / air, 0, 1)
        s = np.clip((phase - air) / DUTY, 0, 1)
        side = p[0]
        slow = travel / DUTY * air
        swing = travel * (0.5 - (3 * u * u - 2 * u ** 3)) + slow * (u * (1 - u) ** 2 + u * u * (u - 1))
        y = np.where(fly, swing, travel * (s - 0.5))
        up = np.where(fly, LIFT[side] * np.sin(np.pi * u ** 0.85) ** 1.3, 0.0)
        toe = np.where(fly, curve({0: 0, 0.3: G['tuck'][side], 0.8: -8, 1: 0}, u)[:, 0], 0.0)
        e, c = (l[3], l[2])
        flat = base[e]
        R = tip(toe)
        v = d['skin_v'][paw(p)]
        local = (np.c_[v, np.ones(len(v))] @ (flat @ np.linalg.inv(d['bind'][e])).T)[:, :3] - flat[:3, 3]
        low = (local @ R.transpose(0, 2, 1))[..., 2].min(1)
        g = np.zeros((FRAMES, 3))
        g[:, 0] = mid + 0.85 * (flat[0, 3] - mid)
        g[:, 1] = M[:, l[0], 1, 3].mean() + MIDDLE[side] * H + y
        g[:, 2] = up * H - low
        M[:, e, :3, :3] = R @ flat[:3, :3]
        lift[p], on[p] = (up, ~fly)
        # the hock leans over the toes before they leave the ground, and folds as the paw comes forward
        if c != e:
            lean = np.where(fly, curve({0: 24, 0.3: 38, 0.8: 2, 1: -6}, u)[:, 0],
                curve({0: -6, 0.5: 4, 1: 24}, s)[:, 0])
            Q = tip(lean)
            M[:, c, :3, :3] = Q @ base[c, :3, :3]
            M[:, e, :3, 3] = g
            g = g + (base[c, :3, 3] - flat[:3, 3]) @ Q.transpose(0, 2, 1)
            M[:, c, :3, 3] = g
            # the solver moves hock and toes together, so hang both from the leg first
            K = T @ base[c]
            M[:, e, :3, 3] += K[:, :3, 3] - g
            M[:, c, :3, 3] = K[:, :3, 3]
        goals[p] = g
    miss = 0
    for again in (0, 1):
        for p, l in legs.items():
            M, x = solve(M, l, goals[p] - M[:, l[2], :3, 3])
            miss = max(miss, x[on[p]].max())
        if not again:
            hand = {l[3]: M[:, l[3], :3, :3].copy() for p, l in legs.items() if p[0] == 'F'}
            M = fold(M, lift)
            for i, r in hand.items():
                M[:, i, :3, :3] = r
    return (M, lift, on, STRIDE * H * 24 / FRAMES, miss)
