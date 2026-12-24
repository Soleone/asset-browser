"""Takes the wings and a mirrored second tail off a four-legged creature, so that the rest is an animal like any other. graft.py puts the wings back."""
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
    # the triangles that belong to the marked points
    part = lambda on: np.array([on[[i for _, i, _ in tree.find_n(x, 5)]].mean() > 0.5 for x in q])[f].all(1)
    gone = part(on)
    twin = part(second_tail(p, on)) & ~gone
    other = body.copy()
    other.data = body.data.copy()
    other.name = 'Wings'
    bpy.context.scene.collection.objects.link(other)
    for thing, drop in ((body, gone | twin), (other, ~gone)):
        bm = bmesh.new()
        bm.from_mesh(thing.data)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.faces.ensure_lookup_table()
        stump = {v for i in np.flatnonzero(twin) for v in bm.faces[i].verts} if thing is body else ()
        bmesh.ops.delete(bm, geom=[bm.faces[i] for i in np.flatnonzero(drop)], context='FACES')
        close(bm, {tuple(v.co) for v in stump if v.is_valid})
        bm.to_mesh(thing.data)
        bm.free()
    body.data.calc_loop_triangles()
    return (np.array([x.co for x in body.data.vertices]), np.array([t.vertices[:] for t in body.data.loop_triangles]))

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
        for cut in np.arange(at - 0.02, at - 0.7, -0.01):
            ids = rest[y > cut]
            one = ids[joined(p[ids], p[tips[0]])]
            if tips[1] in one:
                break
            tail = one
        # two heels end near each other too, but they stand on the ground
        if tail is not None and at - cut > 0.15 and p[tail, 2].min() > 0.03:
            twin[tail] = True
    return twin

def close(bm, spots):
    """Closes the hole around these places with skin of the same colour, and evens out its ragged edge."""
    # the mesh is split along the seams of its texture
    near = [v for v in bm.verts if tuple(v.co) in spots]
    bmesh.ops.remove_doubles(bm, verts=near, dist=1e-6)
    rim = [v for v in near if v.is_valid]
    edges = [e for e in {e for v in rim for e in v.link_edges} if e.is_boundary]
    uv = bm.loops.layers.uv.active
    new = bmesh.ops.holes_fill(bm, edges=edges)['faces']
    for face in new:
        for loop in face.loops:
            loop[uv].uv = next((l for l in loop.vert.link_loops if l.face not in new), loop)[uv].uv
    bmesh.ops.triangulate(bm, faces=new)
    for _ in range(8):
        bmesh.ops.smooth_vert(bm, verts=rim, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)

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
