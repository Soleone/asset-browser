"""Takes the wings and a mirrored second tail off a four-legged creature, so that the rest is an animal like any other. graft.py gives it new wings of the same size and colors."""
import bpy, numpy as np
from body import cut, marked
from fit import surface_points
from gate import torn
from insect import SIZE, facing, tree_of
from perch import find_wing, joined
from straighten import Reject

def off(body, v, f):
    """Moves both wings into an object of their own, called Wings. Returns what is left."""
    if np.isinf(v).any() or len(f) < 100:
        raise Reject('This mesh is empty')
    if reason := torn(v, f):
        raise Reject(reason)
    low, high, scale = (v.min(0), v.max(0), SIZE / np.ptp(v, 0).max())
    q = (v - (low + high) / 2) * scale
    p = surface_points(q, f, 60000)
    a = facing(p)
    R = np.array([[np.cos(a), np.sin(a), 0], [-np.sin(a), np.cos(a), 0], [0, 0, 1]])
    q, p = (q @ R.T, p @ R.T)
    shift = np.array([(p[:, 0].min() + p[:, 0].max()) / 2, 0, np.percentile(p[:, 2], 0.1)])
    q, p = (q - shift, p - shift)
    on = np.zeros(len(p), bool)
    ends = []
    for sign in (1, -1):
        wing, start = find_wing(p, sign)
        tip = p[(sign * p[:, 0]).argmax()]
        front = p[wing & (sign * p[:, 0] < start + 0.04), 1].min() - 0.03
        root = p[wing & (sign * p[:, 0] < start + 0.04), 1].max() + 0.03
        ends.append((front, root))
        stub = (sticks_out(p, rounds(p, front))[0] > 1.12) & (sign * p[:, 0] > 0)
        ids = np.flatnonzero(wing | stub)
        wing[ids[joined(p[ids], tip)]] = True
        # and pieces of its root that no longer hang from it. The spikes on a back stay.
        wing |= stub & (p[:, 1] < root) & (sign * p[:, 0] > 0.03)
        # and what only hangs from the wing
        ids = np.flatnonzero(~wing)
        rest = ids[joined(p[ids], p[ids[p[ids, 1].argmin()]])]
        ids = np.setdiff1d(np.arange(len(p)), rest)
        on[ids[joined(p[ids], tip)]] = True
    tree = tree_of(p)
    part = lambda on: marked(tree, on, q, f)
    gone = part(on)
    twin = part(second_tail(p, on)) & ~gone
    v, f = cut(body, gone, twin)
    # back to where the body stands, with its stubs gone
    to = lambda x: (x - (low + high) / 2) * scale @ R.T - shift
    front, root = np.array(ends).T
    v = shave(to(v), rounds(p[~on], front.min() - 0.08), root.max() + 0.05)
    v = (v + shift) @ R / scale + (low + high) / 2
    body.data.vertices.foreach_set('co', v.astype(np.float32).ravel())
    body.data.update()
    return v, f

def second_tail(p, wings):
    """A tail that curves to one side comes out of the mesh model as two, one mirroring the other. Marks one of them."""
    twin = np.zeros(len(p), bool)
    rest = np.flatnonzero(~wings)
    for end in (1, -1):
        y = end * p[rest, 1]
        tips = [rest[side[y[side].argmax()]] for side in (np.flatnonzero(s * p[rest, 0] > 0.01) for s in (1, -1))]
        if abs(p[tips[0], 1] - p[tips[1], 1]) > 0.1:
            continue
        at, tail = min(end * p[tips, 1]), None
        for edge in np.arange(at - 0.02, at - 0.7, -0.01):
            ids = rest[y > edge]
            one = ids[joined(p[ids], p[tips[0]])]
            if tips[1] in one:
                break
            tail = one
        # two heels end near each other too, but they stand on the ground
        if tail is not None and at - edge > 0.15 and p[tail, 2].min() > 0.03:
            twin[tail] = True
    return twin

def rounds(p, front):
    """The round of the back at each place from the front of the wings to the tail: (place, its middle from side to side and up, half its width, half its height)."""
    out = []
    # the wings are not always as long on both sides
    middle = np.median(p[(p[:, 1] > front) & (p[:, 2] > 0.5 * np.percentile(p[p[:, 1] > front, 2], 90)), 0])
    for y in np.arange(front, p[:, 1].max(), 0.02):
        near = abs(p[:, 1] - y - 0.01) < 0.03
        spine = p[near & (abs(p[:, 0] - middle) < 0.02), 2]
        if len(spine) < 10:
            continue
        top, half = (np.percentile(spine, 98), np.ptp(np.percentile(spine, [2, 98])) / 2)
        flank = p[near & (abs(p[:, 2] - top + half) < 0.03), 0] - middle
        sides = [abs(flank[sign * flank > 0]) for sign in (1, -1)]
        if min(len(x) for x in sides) < 3:
            continue
        # what is left of a wing widens only its own side
        out.append((y + 0.01, middle, top - half, min(np.percentile(x, 90) for x in sides), half))
    out = np.array(out)
    # The same piece of wing left on both sides looks like a wide back, but only for a short stretch.
    usual = [np.median(out[abs(out[:, 0] - y) < 0.2, 3]) for y in out[:, 0]]
    out[:, 3] = np.minimum(out[:, 3], 1.15 * np.array(usual))
    return out

def sticks_out(p, shape):
    """How far each point is from the middle of the body, where its round back is 1, and that middle. Points outside of that stretch or well below its middle are 0."""
    y, *rest = shape.T
    aside, up, wide, half = (np.interp(p[:, 1], y, x) for x in rest)
    high = (p[:, 2] - up) / half
    off = np.hypot((p[:, 0] - aside) / wide, np.maximum(high, 0))
    return np.where((high > -0.6) & (p[:, 1] >= y[0] - 0.01) & (p[:, 1] <= y[-1]), off, 0), np.c_[aside, p[:, 1], np.minimum(p[:, 2], up)]

def shave(q, shape, root):
    """Presses what is left of the wings onto the back. The spikes along its middle stay."""
    off, core = sticks_out(q, shape)
    stub = (off > 1.12) & (abs(q[:, 0] - core[:, 0]) > 0.03) & (q[:, 1] < root)
    return np.where(stub[:, None], core + (q - core) * ((1.12 + 0.05 * np.tanh(off - 1.12)) / np.maximum(off, 1))[:, None], q)

def follow(was, now):
    """Moves the wings the way the body was moved."""
    A, *_ = np.linalg.lstsq(np.c_[was, np.ones(len(was))], now, rcond=None)
    wings = bpy.data.objects['Wings'].data
    v = np.array([x.co for x in wings.vertices])
    wings.vertices.foreach_set('co', (np.c_[v, np.ones(len(v))] @ A).astype(np.float32).ravel())
    wings.update()
