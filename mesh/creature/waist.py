"""Takes the human half off a centaur, naga or spider queen, so that the rest is an animal like any other. human.py puts it back.
blender -b -P waist.py -- in.glb folder. Writes beast.blend with the animal as Creature and the rest as Human, or reject.txt.
Both keep where each point was, and the animal's new skin over the cut is marked as lid."""
import bmesh, bpy, sys, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from body import arrays, load, marked, save, without_scraps
from fit import center, clusters, surface_points
from gate import torn
from insect import CELL, SIZE, branches, bridged, facing, tree_of
from straighten import Reject, flood

def round_at(p, z, middle):
    """The widest ball in the trunk at that height: how wide it is and where its middle is. middle: where the trunk was just above."""
    s = p[abs(p[:, 2] - z) < 0.01]
    group, n = clusters(s[:, :2], 0.025)
    parts = [s[group == i, :2] for i in range(n)]
    ring = min(parts, key=lambda q: abs(q - middle).sum(1).min() - 0.2 * np.ptp(q, 0).min())
    spots = middle + np.stack(np.meshgrid(np.linspace(-0.05, 0.05, 11), np.linspace(-0.12, 0.12, 25)), -1).reshape(-1, 2)
    room = np.array([np.linalg.norm(ring - x, axis=1).min() for x in spots])
    inside = [np.ptp(ring, 0).min() > 0.02 and (ring.min(0) < x).all() and (ring.max(0) > x).all() for x in spots]
    room = np.where(inside, room, 0)
    return room.max(), spots[room.argmax()]

def find_waist(p):
    """Where the human half ends: its height, its middle there and how wide it is; and which points belong to it."""
    cells, inv = np.unique(np.floor(p / CELL).astype(int), axis=0, return_inverse=True)
    inv = inv.ravel()
    top = p[p[:, 2].argmax()]
    # the hands are the ends of what sticks out nearest to the head on both sides
    d = flood(cells, inv[p[:, 2].argmax()])
    ends = [int(np.linalg.norm(p - tip, axis=1).argmin()) for tip, _, long in branches(p) if long > 0.15]
    sides = [[i for i in ends if s * (p[i, 0] - top[0]) > 0.15] for s in (1, -1)]
    if not all(sides):
        raise Reject('This mesh does not have two arms held out to its sides')
    ways = {i: flood(cells, inv[i]) * CELL for side in sides for i in side}
    def arms(i, j):
        """Both are about as long, and the way between them leads past the shoulders, not past the head like that between two locks of hair."""
        a, b = d[inv[i]] * CELL, d[inv[j]] * CELL
        return abs(a - b) < 0.3 * max(a, b) and a + b - ways[i][inv[j]] > 0.2 * ways[i][inv[j]]
    pairs = [(i, j) for i in sides[0] for j in sides[1] if arms(i, j)]
    if not pairs:
        raise Reject('This mesh does not have two arms held out to its sides')
    tips = list(min(pairs, key=lambda pair: d[inv[list(pair)]].sum()))
    left, right = (ways[i] for i in tips)
    span = (left + right)[np.isfinite(left + right)].min()
    # half way from hand to hand is between the shoulders
    mid = (abs(left - right) < 2 * CELL) & (left + right < 1.03 * span)
    if not mid.any():
        raise Reject('This mesh does not have two arms held out to its sides')
    shoulders = np.median(cells[mid] * CELL, 0)
    print('top', top.round(3), 'hands', p[tips].round(3).tolist(), 'span', span.round(3), 'shoulders', shoulders.round(3))
    heights = np.arange(shoulders[2] - 0.05 * span, shoulders[2] - 0.27 * span, -0.008)
    at, rounds = shoulders[:2], []
    for z in heights:
        wide, at = round_at(p, z, at)
        rounds.append((wide, *at))
    rounds = np.array(rounds)
    print('rounds', rounds[:, 0].round(3).tolist())
    ok = heights < shoulders[2] - 0.12 * span
    k = np.flatnonzero(ok)[np.convolve(np.pad(rounds[:, 0], 1, 'edge'), np.ones(3) / 3, 'valid')[ok].argmin()]
    z, (wide, *at) = heights[k], rounds[k]
    # everything that still hangs from the head when the waist is cut through
    trunk = np.linalg.norm(p[:, :2] - at, axis=1) < 2.2 * wide
    inv_all = inv
    keep = np.flatnonzero(~(trunk & (abs(p[:, 2] - z) < 1.5 * CELL)))
    spots, inv = np.unique(np.floor(p[keep] / CELL).astype(int), axis=0, return_inverse=True)
    human = np.zeros(len(p), bool)
    human[keep] = np.isfinite(flood(spots, inv.ravel()[np.linalg.norm(p[keep] - top, axis=1).argmin()]))[inv.ravel()]
    human |= trunk & (p[:, 2] >= z) & (p[:, 2] < z + 2 * CELL)
    human &= ~(trunk & (p[:, 2] < z))
    if not 0.05 < human.mean() < 0.75 or (human & (p[:, 2] < z - 0.3 * span)).any():
        raise Reject('The human half of this mesh has grown together with the rest')
    at = np.array(at)
    return z, at, wide, human, joints(p, human, np.array([left[inv_all], right[inv_all]]), top, shoulders, span, np.array([*at, z]))

def joints(p, human, away, top, shoulders, span, waist):
    """The joints of the human half. away: how far each point is from the tip of the left and of the right hand, along the skin."""
    neck = shoulders[2] + 0.03 * span
    skull = max(shoulders[2] + 0.09 * span, top[2] - 0.17 * span)
    q = p[human & (away.min(0) > 0.37 * span)]
    middle = lambda z: np.array([*round_at(q, z, waist[:2])[1], z])
    chest = waist[2] + 0.45 * (neck - waist[2])
    found = dict(trunk=[waist, middle(chest), middle(neck), middle(skull)])
    for side, d in zip(('Left', 'Right'), away):
        line = []
        # from the tip of the hand to the wrist, the elbow and just before the shoulder
        for a in (0.02, 0.09, 0.215, 0.31):
            ring = p[human & (abs(d - a * span) < 0.012 * span)]
            line.append(np.median(ring, 0))
        tip, wrist, elbow, upper = line
        found[side] = [elbow + (upper - elbow) * (0.37 - 0.215) / (0.31 - 0.215), elbow, wrist, tip]
        print(side, np.round(found[side], 3).tolist())
    print('trunk', np.round(found['trunk'], 3).tolist())
    return dict(found, top=top, span=span, p=p[human], away=away[:, human])

def part(body, z, at, wide, human, p):
    """Cuts the mesh through the waist. What belongs to the human moves into an object of its own."""
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    near = [f for f in bm.faces if (c := f.calc_center_median()).z > z - 0.08 and c.z < z + 0.08 and (c.x - at[0]) ** 2 + (c.y - at[1]) ** 2 < (2.2 * wide) ** 2]
    geom = {*near, *(e for f in near for e in f.edges), *(v for f in near for v in f.verts)}
    bmesh.ops.bisect_plane(bm, geom=list(geom), dist=1e-5, plane_co=(0, 0, z), plane_no=(0, 0, 1))
    bmesh.ops.triangulate(bm, faces=bm.faces)
    was = bm.verts.layers.float_vector.new('was')
    lid = bm.faces.layers.int.new('lid')
    for v in bm.verts:
        v[was] = v.co
    bm.to_mesh(body.data)
    bm.free()
    v, f = arrays(body)
    c = v[f].mean(1)
    gone = marked(tree_of(p), human, v, f)
    trunk = (np.linalg.norm(c[:, :2] - at, axis=1) < 2.2 * wide) & (abs(c[:, 2] - z) < 0.06)
    gone[trunk] = c[trunk, 2] > z
    other = body.copy()
    other.data = body.data.copy()
    other.name = 'Human'
    bpy.context.scene.collection.objects.link(other)
    for thing, drop in ((body, gone), (other, ~gone)):
        bm = bmesh.new()
        bm.from_mesh(thing.data)
        bm.faces.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[bm.faces[i] for i in np.flatnonzero(drop)], context='FACES')
        if thing is body:
            lid = bm.faces.layers.int['lid']
            rim = [e for e in bm.edges if e.is_boundary and all(abs(v.co.z - z) < 1e-4 for v in e.verts)]
            new = bmesh.ops.triangulate(bm, faces=bmesh.ops.holes_fill(bm, edges=rim)['faces'])['faces']
            uv = bm.loops.layers.uv.active
            for x in new:
                x[lid] = 1
                spot = next((l[uv].uv.copy() for loop in x.loops for l in loop.vert.link_loops if not l.face[lid]), None)
                for loop in x.loops if spot else ():
                    loop[uv].uv = spot
            print('rim', len(rim), 'lid', len(new))
        bm.to_mesh(thing.data)
        bm.free()

def main(src, folder):
    body, v, f = without_scraps(load(src)[0])
    if reason := torn(v, f):
        raise Reject(reason)
    v = (v - (v.min(0) + v.max(0)) / 2) * SIZE / np.ptp(v, 0).max()
    p = bridged(surface_points(v, f, 60000))
    a = facing(p)
    R = np.array([[np.cos(a), np.sin(a), 0], [-np.sin(a), np.cos(a), 0], [0, 0, 1]])
    v, p = (v @ R.T, p @ R.T)
    # the human stands at the front, so what is farthest from its head is behind it
    cells, inv = np.unique(np.floor(p / CELL).astype(int), axis=0, return_inverse=True)
    top = p[:, 2].argmax()
    d = flood(cells, inv.ravel()[top])[inv.ravel()]
    if p[top, 1] > p[d > np.percentile(d, 85), 1].mean():
        v, p = (v * [-1, -1, 1], p * [-1, -1, 1])
    shift = np.array([(p[:, 0].min() + p[:, 0].max()) / 2, 0, p[:, 2].min()])
    v, p = (v - shift, p - shift)
    z, at, wide, human, found = find_waist(p)
    print('waist', round(z, 3), at.round(3), round(wide, 3), 'human', human.mean().round(3))
    body.data.vertices.foreach_set('co', v.astype(np.float32).ravel())
    part(body, z, at, wide, human, p)
    v, _ = arrays(body)
    save(body, v, folder / 'beast.blend')
    np.savez(folder / 'waist.npz', at=[*at, z], wide=wide, **found)

if __name__ == '__main__':
    src, folder = sys.argv[sys.argv.index('--') + 1:]
    try:
        main(src, Path(folder))
    except Reject as reason:
        (Path(folder) / 'reject.txt').write_text(str(reason))
