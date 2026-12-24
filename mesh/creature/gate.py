"""Is this mesh worth rigging?"""
import numpy as np
from collections import defaultdict
from fit import fit

def torn(v, f):
    # Holes: the longest open rim, as a share of body length. Ragged fur has many short ones; a missing patch of skin has one long one.
    # A slit along an ornament can have a long rim too, but the box around it is small.
    _, w = np.unique(np.round(v, 5), axis=0, return_inverse=True)
    w = w.ravel()
    p = np.zeros((w.max() + 1, 3))
    p[w] = v
    t = w[f]
    E, n = np.unique(np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), 1), axis=0, return_counts=True)
    rim = E[(n == 1) & (E[:, 0] != E[:, 1])]
    near = defaultdict(list)
    for a, b in rim:
        near[a].append(b)
        near[b].append(a)
    seen = set()
    worst = 0
    for s in near:
        if s in seen:
            continue
        seen.add(s)
        todo = [s]
        ring = [s]
        l = 0
        while todo:
            a = todo.pop()
            for b in near[a]:
                l += np.linalg.norm(p[a] - p[b]) / 2
                if b not in seen:
                    seen.add(b)
                    todo.append(b)
                    ring.append(b)
        worst = max(worst, min(l, 2 * np.sort(np.ptp(p[ring], 0))[1:].sum()))
    worst /= np.ptp(v, 0).max()
    if worst > 1:
        return 'The skin of this mesh has a large hole'

def problem(v, f):
    """Why not, or None."""
    return torn(v, f) or fused(v, f)

def fused(v, f):
    # Legs: each must stay separate from everything else most of the way to the belly; a tail fused to a hind leg fails this too.
    try:
        _, i = fit(v, f)
    except ValueError:
        return 'This mesh does not stand on four separate legs'
    bad = [n for n, t in zip(('front right', 'front left', 'hind right', 'hind left'), i['tops']) if t < 0.5]
    if bad:
        return f"This mesh is fused at the {' and '.join(bad)} leg"
