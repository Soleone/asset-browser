"""Lay a generated snake or lizard out straight: head towards -Y, on the ground, at the length every later step is tuned for.
blender -b -P straighten.py -- in.glb folder snake|lizard. Writes shape.blend, shape.npz and spine.npz, or reject.txt."""
import sys, heapq, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from body import load, save
from fit import surface_points, clusters
from gate import torn
LENGTH = 1.5
# where the skull may end, as shares of the length
NECK = {'snake': (0.05, 0.13), 'lizard': (0.13, 0.27)}
unit = lambda v: v / np.linalg.norm(v, axis=-1, keepdims=True)

class Reject(Exception):
    pass

def flood(cells, start):
    """Distance from one cell to every other through touching cells."""
    ix = {tuple(c): i for i, c in enumerate(cells)}
    steps = [(a, b, c) for a in (-1, 0, 1) for b in (-1, 0, 1) for c in (-1, 0, 1) if a or b or c]
    dist = np.full(len(cells), np.inf)
    dist[start] = 0
    heap = [(0.0, start)]
    while heap:
        d, i = heapq.heappop(heap)
        if d > dist[i]:
            continue
        for o in steps:
            j = ix.get(tuple(cells[i] + o))
            e = d + (o[0] ** 2 + o[1] ** 2 + o[2] ** 2) ** 0.5
            if j is not None and e < dist[j]:
                dist[j] = e
                heapq.heappush(heap, (e, j))
    return dist

def smooth(x, n):
    k = np.hanning(2 * n + 3)[1:-1]
    x = np.concatenate([2 * x[:1] - x[n:0:-1], x, 2 * x[-1:] - x[-2:-n - 2:-1]])
    return np.stack([np.convolve(c, k / k.sum(), 'valid') for c in x.T], 1)

def resample(line, n):
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
    return np.stack([np.interp(np.linspace(0, u[-1], n), u, c) for c in line.T], 1)

def centreline(p):
    """The middle of the body from snout to tail tip, and how thick it is at each point."""
    size = np.ptp(p, 0).max()
    cell = size / 90
    cells, inv = np.unique(np.floor(p / cell).astype(int), axis=0, return_inverse=True)
    inv = inv.ravel()
    far = lambda i: int(np.where(np.isinf(d := flood(cells, i)), -1, d).argmax())
    end = far(far(0))
    d = flood(cells, end)[inv] * cell
    if np.isinf(d).mean() > 0.05:
        raise Reject('This mesh is in several pieces')
    p, d = (p[np.isfinite(d)], d[np.isfinite(d)])
    line, wide = ([], [])
    for a in np.arange(0, d.max(), 1.5 * cell):
        q = p[(d >= a) & (d < a + 1.5 * cell)]
        if len(q) < 6:
            continue
        # legs are clusters of their own; the body goes on from where it was
        l, n = clusters(q[:, :2], 1.5 * cell)
        near = min(range(n), key=lambda i: np.linalg.norm(q[l == i].mean(0) - line[-1]) if line else -(l == i).sum())
        q = q[l == near]
        line.append(q.mean(0))
        wide.append(np.linalg.norm(q - q.mean(0), axis=1).mean())
    line, wide = (np.array(line), np.array(wide))
    n = len(line)
    # the head is thicker than the tip of the tail
    if wide[n // 50 + 1:n // 7].mean() < wide[-n // 7:-n // 50 - 1].mean():
        line = line[::-1]
    return resample(smooth(line, 3), 121)

def along(p, line, flat):
    """For each point: how far along the line it is, and its offsets to the side and up. flat: only straighten in the ground plane."""
    c = line * [1, 1, 0] if flat else line
    q = p * [1, 1, 0] if flat else p
    t = np.diff(c, axis=0)
    size = np.linalg.norm(t, axis=1)
    u = np.r_[0, np.cumsum(size)]
    best = np.full(len(p), np.inf)
    s = np.zeros(len(p))
    for i in range(len(t)):
        h = (q - c[i]) @ t[i] / size[i] ** 2
        h = np.clip(h, -np.inf if i == 0 else 0, np.inf if i == len(t) - 1 else 1)
        d = np.linalg.norm(q - c[i] - h[:, None] * t[i], axis=1)
        k = d < best
        best[k] = d[k]
        s[k] = u[i] + h[k] * size[i]
    # frames that turn smoothly, so neighbors on two sides of a corner stay neighbors
    way = smooth(unit(np.gradient(c, axis=0)), 3)
    at = np.clip(s, 0, u[-1])
    pick = lambda x: np.stack([np.interp(at, u, k) for k in x.T], 1)
    w = unit(pick(way))
    side = unit(np.cross(w, [0, 0, 1.0]))
    off = q - pick(c)
    return (s, (off * side).sum(1), p[:, 2] if flat else (off * np.cross(side, w)).sum(1), u[-1])

def main(src, out, kind):
    body, v, f = load(src)
    if reason := torn(v, f):
        raise Reject(reason)
    flat = kind == 'lizard'
    p = surface_points(v, f, 60000)
    line = centreline(p)
    for _ in range(3):
        # move each point to the middle of the slice across it; legs reach out of the slice on both sides
        s, x, z, whole = along(p, line, False)
        u = np.linspace(0, whole, len(line))
        near = [abs(s - a) < 0.012 * whole for a in u]
        r = np.array([np.median(np.hypot(x[k], z[k])) if k.sum() > 8 else 0 for k in near])
        r = np.array([np.median(r[max(0, i - 12):i + 13]) for i in range(len(r))])
        w = unit(smooth(np.gradient(line, axis=0), 3))
        side = unit(np.cross(w, [0, 0, 1.0]))
        up = np.cross(side, w)
        for i, k in enumerate(near):
            k = k & (np.hypot(x, z) < 2.2 * r[i])
            if k.sum() > 8:
                line[i] += 0.7 * (np.percentile(x[k], [3, 97]).mean() * side[i] + np.percentile(z[k], [3, 97]).mean() * up[i])
        line = resample(smooth(line, 3), len(line))
    if flat:
        # Legs pull the middle to their side. A lizard is drawn nearly straight, so one gentle curve is enough.
        c = line.mean(0)
        w = np.linalg.svd((line - c)[:, :2])[2][0]
        w *= np.sign(w @ (line[-1] - line[0])[:2])
        a, b = ((line - c)[:, :2] @ w, (line - c)[:, :2] @ [-w[1], w[0]])
        fit = np.ones(len(a), bool)
        for _ in range(4):
            bend = np.polyfit(a[fit], b[fit], 3)
            off = abs(b - np.polyval(bend, a))
            fit = off <= np.percentile(off, 75)
        a = np.linspace(a[0], a[-1], len(a))
        b = np.polyval(bend, a)
        line = np.c_[c[:2] + a[:, None] * w + b[:, None] * [-w[1], w[0]], line[:, 2]]
    # the skull is one bone, so it keeps its shape
    lo, hi = (int(k * 120) for k in NECK[kind])
    n = (lo + hi) // 2
    c = line[1:n + 1].mean(0)
    w = np.linalg.svd(line[1:n + 1] - c)[2][0]
    line[:n + 1] = c + ((line[:n + 1] - c) @ w)[:, None] * w
    line = resample(line, len(line))
    s, x, z, whole = along(v, line, flat)
    k = LENGTH / np.ptp(s)
    v = np.c_[x, s - s.min(), z] * k
    p = surface_points(v, f, 60000)
    u = np.linspace(0, LENGTH, 61)
    near = [p[abs(p[:, 1] - a) < 0.015 * LENGTH] for a in u]
    fill = lambda x: np.interp(u, u[np.isfinite(x)], x[np.isfinite(x)])
    if flat:
        v[:, 2] -= v[:, 2].min()
        floor = np.zeros(61)
    else:
        # a snake lies on its belly all the way
        floor = fill(np.array([np.percentile(q[:, 2], 0.5) if len(q) > 8 else np.nan for q in near]))
        floor = smooth(floor[:, None], 2)[:, 0]
        v[:, 2] -= np.interp(v[:, 1], u, floor)
        v[:, 2] -= min(np.percentile(v[:, 2], 0.05), 0)
    p = surface_points(v, f, 60000)
    near = [p[abs(p[:, 1] - a) < 0.012 * LENGTH] for a in u]
    half = fill(np.array([np.percentile(abs(q[:, 0]), 85) if len(q) > 8 else np.nan for q in near]))
    mid = fill(np.array([np.percentile(q[abs(q[:, 0]) < 0.03 * LENGTH][:, 2], [2, 98]).mean() if
        (abs(q[:, 0]) < 0.03 * LENGTH).sum() > 8 else np.nan for q in near]))
    lo, hi = (int(k * 60) for k in NECK[kind])
    if flat:
        # legs make some slices wide; the skull ends a little before the first of them
        trunk = np.array([np.median(half[max(0, i - 9):i + 10]) for i in range(61)])
        legs = np.flatnonzero((half > 1.5 * trunk) & (u > 0.1 * LENGTH))
        neck = int(np.clip(legs[0] - 2, lo, hi)) if len(legs) else hi
        half = np.minimum(half, trunk)
    else:
        neck = lo + int(np.argmin(smooth(half[:, None], 1)[lo:hi + 1, 0]))
    v[:, 1] -= LENGTH / 2
    print('neck at', round(neck / 60, 3), 'half width', half[::6].round(3), 'middle', mid[::6].round(3), 'size', np.ptp(v, 0).round(3))
    save(body, v, out / 'shape.blend')
    np.savez(out / 'shape.npz', v=v, f=f)
    np.savez(out / 'spine.npz', y=u - LENGTH / 2, half=half, mid=mid, head=np.array([0, u[neck] - LENGTH / 2, mid[neck]]))

if __name__ == '__main__':
    src, out, kind = sys.argv[sys.argv.index('--') + 1:]
    try:
        main(src, Path(out), kind)
    except Reject as reason:
        (Path(out) / 'reject.txt').write_text(str(reason))
