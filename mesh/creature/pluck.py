"""Takes the wings off a four-legged creature, so that the rest is an animal like any other. graft.py puts them back."""
import bpy, bmesh, numpy as np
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
    q = (v - (v.min(0) + v.max(0)) / 2) * SIZE / np.ptp(v, 0).max()
    p = surface_points(q, f, 60000)
    a = facing(p)
    R = np.array([[np.cos(a), np.sin(a), 0], [-np.sin(a), np.cos(a), 0], [0, 0, 1]])
    q, p = (q @ R.T, p @ R.T)
    shift = np.array([(p[:, 0].min() + p[:, 0].max()) / 2, 0, np.percentile(p[:, 2], 0.1)])
    q, p = (q - shift, p - shift)
    on = np.zeros(len(p), bool)
    for sign in (1, -1):
        wing, start = find_wing(p, sign)
        tip = p[(sign * p[:, 0]).argmax()]
        front = p[wing & (sign * p[:, 0] < start + 0.04), 1].min() - 0.03
        ids = np.flatnonzero(wing | outside(p, front) & (sign * p[:, 0] > 0))
        wing[ids[joined(p[ids], tip)]] = True
        # and what only hangs from the wing
        ids = np.flatnonzero(~wing)
        rest = ids[joined(p[ids], p[ids[p[ids, 1].argmin()]])]
        ids = np.setdiff1d(np.arange(len(p)), rest)
        on[ids[joined(p[ids], tip)]] = True
    tree = tree_of(p)
    wing = np.array([on[[i for _, i, _ in tree.find_n(x, 5)]].mean() > 0.5 for x in q])
    gone = wing[f].all(1)
    other = body.copy()
    other.data = body.data.copy()
    other.name = 'Wings'
    bpy.context.scene.collection.objects.link(other)
    for thing, drop in ((body, gone), (other, ~gone)):
        bm = bmesh.new()
        bm.from_mesh(thing.data)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.faces.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[bm.faces[i] for i in np.flatnonzero(drop)], context='FACES')
        bm.to_mesh(thing.data)
        bm.free()
    body.data.calc_loop_triangles()
    return (np.array([x.co for x in body.data.vertices]), np.array([t.vertices[:] for t in body.data.loop_triangles]))

def outside(p, front):
    """What sticks out of the round back, from the front of the wings to the tail."""
    out = np.zeros(len(p), bool)
    for y in np.arange(front, p[:, 1].max(), 0.02):
        near = abs(p[:, 1] - y - 0.01) < 0.03
        middle = p[near & (abs(p[:, 0]) < 0.02), 2]
        if len(middle) < 10:
            continue
        back, half = (np.percentile(middle, 98), np.ptp(np.percentile(middle, [2, 98])) / 2)
        flank = p[near & (abs(p[:, 2] - back + half) < 0.03), 0]
        if len(flank) < 5:
            continue
        wide = np.percentile(abs(flank), 90)
        here = (p[:, 1] >= y) & (p[:, 1] < y + 0.02)
        out |= here & (p[:, 2] > back - half) & (np.hypot(p[:, 0] / wide, (p[:, 2] - back + half) / half) > 1.12)
    return out

def follow(was, now):
    """Moves the wings the way the body was moved."""
    A, *_ = np.linalg.lstsq(np.c_[was, np.ones(len(was))], now, rcond=None)
    wings = bpy.data.objects['Wings'].data
    v = np.array([x.co for x in wings.vertices])
    wings.vertices.foreach_set('co', (np.c_[v, np.ones(len(v))] @ A).astype(np.float32).ravel())
    wings.update()
