"""Place the 22 Fox-family joints in a standing quadruped from its surface alone.
Input: metres, Z up, facing -Y, soles near Z=0. No template pose or per-body value: only slices of the mesh."""
import heapq, numpy as np

def surface_points(v, f, n=60000, seed=0):
    r = np.random.default_rng(seed)
    t = v[f]
    a = np.linalg.norm(np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]), axis=1)
    i = r.choice(len(f), n, p=a / a.sum())
    u = np.sqrt(r.random(n))
    w = r.random(n)
    return t[i, 0] * (1 - u)[:, None] + t[i, 1] * (u * (1 - w))[:, None] + t[i, 2] * (u * w)[:, None]

def center(p):
    return (p.min(0) + p.max(0)) / 2

# connected groups of occupied cells
def clusters(xy, cell):
    k = np.floor(xy / cell).astype(int)
    cells = {tuple(c) for c in k}
    lab = {}
    n = 0
    for c in cells:
        if c in lab:
            continue
        todo = [c]
        lab[c] = n
        while todo:
            a = todo.pop()
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    b = (a[0] + dx, a[1] + dy)
                    if b in cells and b not in lab:
                        lab[b] = n
                        todo.append(b)
        n += 1
    return (np.array([lab[tuple(c)] for c in k]), n)

def legs(p, height, cell):
    """Follow each leg up from the ground until it merges with another part."""
    hs = np.arange(0.02, 0.75, 0.02) * height
    tracks = None
    for h in hs:
        q = p[abs(p[:, 2] - h) < 0.012 * height]
        if len(q) < 20:
            continue
        l, n = clusters(q[:, :2], cell)
        g = [q[l == i] for i in range(n)]
        g = [x for x in g if len(x) >= 0.02 * len(q)]
        c = [center(x[:, :2]) for x in g]
        w = [np.ptp(x[:, :2], 0) for x in g]
        if tracks is None:
            if len(g) != 4:
                continue
            o = sorted(range(4), key=lambda i: c[i][1])
            o = sorted(o[:2], key=lambda i: c[i][0]) + sorted(o[2:], key=lambda i: c[i][0])
            tracks = [[(h, *c[i], *w[i])] for i in o]
            live = [True] * 4
            continue
        near = [min(range(len(g)), key=lambda i: np.linalg.norm(c[i] - np.array(t[-1][1:3]))) for t in tracks]
        for k, t in enumerate(tracks):
            i = near[k]
            jump = np.linalg.norm(c[i] - np.array(t[-1][1:3]))
            shin = [max(x[3:5]) for x in t if x[0] > 0.12 * height]
            wide = len(shin) > 3 and max(w[i]) > 2.2 * np.median(shin[-6:])
            # a slice may merge with the tail; give up only after several
            if h - t[-1][0] > 0.13 * height:
                live[k] = False
            if live[k] and near.count(i) == 1 and (jump <= 0.1 * height) and (not wide):
                t.append((h, *c[i], *w[i]))
        if not any(live):
            break
    if tracks is None:
        raise ValueError('No height shows four separate legs')
    # front -x, front +x, hind -x, hind +x
    return [np.array(t) for t in tracks]

def at(t, h):
    return np.array([np.interp(h, t[:, 0], t[:, 1]), np.interp(h, t[:, 0], t[:, 2]), h])

def centreline(p, tip, root, cell):
    """Middle of a tail from root to tip, following the surface from the tip so a curl is not cut short. Ends where the body begins."""
    k = np.floor(p / cell).astype(int)
    cells, inv = np.unique(k, axis=0, return_inverse=True)
    inv = inv.ravel()
    ix = {tuple(c): i for i, c in enumerate(cells)}
    steps = [(a, b, c) for a in (-1, 0, 1) for b in (-1, 0, 1) for c in (-1, 0, 1) if a or b or c]
    s = ix[tuple(np.floor(tip / cell).astype(int))]
    dist = np.full(len(cells), np.inf)
    dist[s] = 0
    heap = [(0.0, s)]
    while heap:
        d, i = heapq.heappop(heap)
        if d > dist[i]:
            continue
        for o in steps:
            j = ix.get(tuple(cells[i] + o))
            e = d + cell * (o[0] ** 2 + o[1] ** 2 + o[2] ** 2) ** 0.5
            if j is not None and e < dist[j]:
                dist[j] = e
                heapq.heappush(heap, (e, j))
    d = dist[inv]
    line = [tip]
    wide = []
    for a in np.arange(0, np.linalg.norm(tip - root) * 3, 2 * cell):
        q = p[(d >= a) & (d < a + 2 * cell)]
        if len(q) < 5:
            break
        c = q.mean(0)
        w = np.linalg.norm(q - c, axis=1).mean()
        if c[1] < root[1] or np.linalg.norm(c - root) < 3 * cell or (len(wide) > 2 and w > 2 * np.median(wide)):
            break
        line.append(c)
        wide.append(w)
    return np.array([root] + line[::-1])

def skull(p, line):
    """How far along a long neck its head begins: where it is thinnest, behind the thickest part of the head."""
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
    s = np.linspace(0.5, 0.97, 24)
    c = np.array([np.interp(s * u[-1], u, line[:, i]) for i in range(3)]).T
    near = np.linalg.norm(p[:, None] - c, axis=2)
    ring = near.argmin(1)
    wide = np.array([np.median(near[ring == i, i]) if (ring == i).any() else 0 for i in range(len(s))])
    face = 12 + wide[12:].argmax()
    return s[max(face - 8, 0) + wide[max(face - 8, 0):face + 1].argmin()]

# trunk middle at one station: centre of the widest connected part
def spine(p, y, cell):
    q = p[abs(p[:, 1] - y) < cell]
    return q

def fit(v, f, tail=None):
    """The joints, and what was measured on the way. tail: the tip of the tail if it is known, since a short one is easily missed."""
    p = surface_points(v, f)
    z0 = p[:, 2].min()
    p[:, 2] -= z0
    H = np.percentile(p[:, 2], 99.5)
    T = legs(p, H, 0.018 * H)
    out = {}
    fy = np.mean([np.median(t[:, 2]) for t in T[:2]])
    hy = np.mean([np.median(t[:, 2]) for t in T[2:]])
    L = hy - fy
    body = p[(p[:, 1] > fy + 0.25 * L) & (p[:, 1] < hy - 0.25 * L)]
    body = body[body[:, 2] > 0.6 * min((t[-1, 0] for t in T))]
    mx = np.percentile(body[:, 0], [4, 96]).mean()
    belly, back = np.percentile(body[abs(body[:, 0] - mx) < 0.05 * H][:, 2], [2, 99])
    # plates on a back are thin
    def wide(z):
        x = body[abs(body[:, 2] - z) < 0.02 * H][:, 0]
        return np.ptp(np.percentile(x, [4, 96])) if len(x) else 0
    trunk_wide = max(wide(z) for z in np.linspace(belly, back, 12)[1:-1])
    top = max(z for z in np.linspace(belly, back, 24)[:-1] if wide(z) >= 0.45 * trunk_wide)
    if back - top > 0.2 * (back - belly):
        back = top
    D = back - belly
    x0 = np.median(body[:, 0])

    # midline of this body at one station
    def mid(y, lo=belly + 0.35 * D, hi=back):
        q = p[(abs(p[:, 1] - y) < 0.05 * L) & (p[:, 2] > lo) & (p[:, 2] < hi)]
        return np.percentile(q[:, 0], [4, 96]).mean() if len(q) > 30 else x0
    trunk = lambda y, k: np.array([mid(y), y, belly + k * D])
    out['b_Hip_01'] = trunk(hy, 0.37)
    out['b_Spine01_02'] = trunk(hy - 0.2 * L, 0.7)
    out['b_Spine02_03'] = trunk(fy + 0.33 * L, 0.7)
    out['b_Neck_04'] = trunk(fy - 0.05 * L, 0.85)
    # Head: the front end above the belly. The skull joint sits behind its middle.
    fr = p[(p[:, 1] < fy - 0.12 * L) & (p[:, 2] > belly)]
    tip = fr[fr[:, 1] <= np.percentile(fr[:, 1], 3)].mean(0)
    n = out['b_Neck_04']
    hd = n + (tip - n) * 0.52
    s = fr[abs(fr[:, 1] - hd[1]) < 0.04 * L]
    out['b_Head_05'] = np.array([np.percentile(s[:, 0], [4, 96]).mean(), hd[1], np.median(s[:, 2])]) if len(s) else hd
    neck = None
    if np.linalg.norm(tip - n) > 1.15 * L:
        # Too long for one joint: neck.py gives it more. The head is a small part of it.
        away = np.array([1, -1, 1])
        neck = centreline(fr * away, fr[np.linalg.norm(fr - tip, axis=1).argmin()] * away, n * away, 0.03 * H) * away
        # its skin goes on over the chest
        neck = np.r_[neck[:1], neck[1 + np.linalg.norm(neck[1:len(neck) // 2] - n, axis=1).argmin():]]
        u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(neck, axis=0), axis=1))]
        out['b_Head_05'] = np.array([np.interp(skull(fr, neck) * u[-1], u, neck[:, i]) for i in range(3)])
        neck = neck + [0, 0, z0]
    # Tail: the farthest part behind, followed back to the rump.
    up = p[(p[:, 2] > belly + 0.55 * D) & (p[:, 2] < back) & (p[:, 1] > hy - 0.1 * L) &
        (abs(p[:, 0] - mid(hy)) < 0.35 * D)]
    rump = trunk(min(hy + 0.18 * L, np.percentile(up[:, 1], 80) - 0.02 * H), 0.5)
    keep = (p[:, 1] > hy + 0.12 * L) & (p[:, 2] > 0.12 * H)
    # hind legs are not tail
    for t in T[2:]:
        c = np.c_[np.interp(p[:, 2], t[:, 0], t[:, 1]), np.interp(p[:, 2], t[:, 0], t[:, 2])]
        r = 0.75 * np.maximum(np.interp(p[:, 2], t[:, 0], t[:, 3]), np.interp(p[:, 2], t[:, 0], t[:, 4]))
        keep &= ~((np.linalg.norm(p[:, :2] - c, axis=1) < r) & (p[:, 2] < t[-1, 0] + 0.03 * H))
    # nor is a thick thigh, which bulges out behind its leg: below the rump a tail hangs near the middle, until it is well
    # behind the legs, where it can curve to a side
    apart = np.ptp([np.median(t[:, 1]) for t in T[2:]])
    keep &= (p[:, 2] > rump[2]) | (abs(p[:, 0] - rump[0]) < 0.25 * apart) | (p[:, 1] > hy + 0.4 * L)
    tl = p[keep]
    far = tl[np.argmax(np.linalg.norm(tl - rump, axis=1))] if tail is None else \
        p[np.argmin(np.linalg.norm(p - tail + [0, 0, z0], axis=1))]
    l = centreline(p, far, rump, 0.03 * H)
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(l, axis=0), axis=1))]
    out['b_Tail01_012'], out['b_Tail02_013'], out['b_Tail03_014'] = (np.array([np.interp(k * u[-1], u, l[:, i]) for i
        in range(3)]) for k in (0, 0.4, 0.72))
    for t, side, limb in zip(T, ('Right', 'Left', 'Right', 'Left'), ('f', 'f', 'h', 'h')):
        top = t[-1, 0]
        ids = {'fRight': ('06', '07', '08'), 'fLeft': ('09', '010', '011'), 'hLeft': ('015', '016', '017', '018'),
            'hRight': ('019', '020', '021', '022')}[limb + side]
        foot = at(t, 0.02 * H)
        w = np.median(t[len(t) // 3:, 3:5])
        if limb == 'f':
            up = at(t, top)
            sh = np.array([up[0], fy, belly + 0.53 * D])
            out[f'b_{side}UpperArm_{ids[0]}'] = sh
            out[f'b_{side}ForeArm_{ids[1]}'] = at(t, min(top, belly * 0.88))
            out[f'b_{side}Hand_{ids[2]}'] = at(t, 0.1 * belly + 0.03 * H)
            out[f'b_{side}Wrist'] = at(t, 0.42 * out[f'b_{side}ForeArm_{ids[1]}'][2])
        else:
            # Hock: where the hind leg runs farthest back between paw and thigh.
            m = (t[:, 0] > 0.12 * belly) & (t[:, 0] < 0.75 * belly)
            k = t[m][np.argmax(t[m][:, 2])]
            up = at(t, top)
            # a little above and in front, as in the Fox and real hind legs
            hip = np.array([up[0], hy - 0.06 * L, belly + 0.55 * D])
            hock = at(t, k[0])
            knee = hock + 0.45 * (hip - hock) + [0, -0.24 * np.linalg.norm(hip - hock), 0]
            out[f'b_{side}Leg01_{ids[0]}'] = hip
            out[f'b_{side}Leg02_{ids[1]}'] = knee
            out[f'b_{side}Foot01_{ids[2]}'] = hock
            out[f'b_{side}Foot02_{ids[3]}'] = at(t, 0.045 * H)
    for k in out:
        out[k] = out[k] + [0, 0, z0]
    paws = []
    for t in T:
        q = p[(p[:, 2] < 0.05 * H) & (np.linalg.norm(p[:, :2] - t[0, 1:3], axis=1) < 1.1 * max(t[0, 3:5]))][:, :2]
        _, e = np.linalg.eigh(np.cov(q.T))
        e = e[:, 1] * (-1 if e[1, 1] > 0 else 1)
        paws.append(e)
    return (out, dict(paws=paws, limbs=[(t[0, 1], t[0, 2], t[-1, 0]) for t in T], tail=(far + [0, 0, z0]).tolist(),
        neck=neck, height=H, belly=belly, back=back, front_y=fy, hind_y=hy, widths=[t for t in
        T], tops=[round(float(t[-1, 0] / belly), 2) for t in T]))

def pieces(v, f):
    """Which connected piece each face belongs to, split seams welded by position."""
    _, w = np.unique(np.round(v, 5), axis=0, return_inverse=True)
    t = w.ravel()[f]
    lab = np.arange(t.max() + 1)
    while True:
        low = lab[t].min(1)
        new = lab.copy()
        for k in range(3):
            np.minimum.at(new, t[:, k], low)
        new = new[new]
        if (new == lab).all():
            return lab[t[:, 0]]
        lab = new
