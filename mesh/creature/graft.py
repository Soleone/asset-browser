"""Puts the wings back on a four-legged creature that can already walk and fight, and teaches it to fly.
blender -b -P graft.py -- folder feathers|skin paws|hooves. Adds to mouth.blend, rigged.npz, the clips and clips.json."""
import bpy, bmesh, sys, json, numpy as np
from pathlib import Path
from mathutils.kdtree import KDTree
sys.path.insert(0, str(Path(__file__).parent))
import clips as ground
from fit import surface_points
from plant import strain
from walk import curve
from weights import step
from wing import BONES, Wing, fold_alike
SIDES = {'Left': 1, 'Right': -1}
BEAT = 24
# how high it flies, in hip heights
FLY = 1.1
above = lambda z: FLY + z
# (up, back, front edge up, folded: 1 is closed), and how far they beat up and down
SHUT, OPEN = ((8, 0, 0, 1), (8, 4, 6, 0))
# What the wings do in the clips on the ground.
WINGS = {
 'Bite': {0:SHUT,7:(24,6,6,.7),12:(34,6,8,.55),26:SHUT}, 'Swipe': {0:SHUT,8:(26,6,8,.6),12:(38,6,10,.4),28:SHUT}, 'Headbutt': {0:SHUT,9:(20,10,0,.75),14:(34,10,6,.5),30:SHUT},
 'Pounce': {0:SHUT,9:(46,0,10,.3),14:(52,0,14,.05),19:(20,0,8,0),24:(8,4,6,.1),36:SHUT}, 'Howl': {0:SHUT,14:(20,0,10,.6),24:(44,6,24,.1),36:(38,6,22,.14),50:(46,6,24,.1),72:SHUT},
 'Rear': {0:SHUT,8:(20,0,8,.6),17:(50,2,24,0),22:(20,2,14,0),27:(48,2,22,0),36:(26,4,8,.4),48:SHUT}, 'Kick': {0:SHUT,12:(30,14,0,.6),18:(34,14,0,.5),30:SHUT},
 'Hit': {0:SHUT,4:(34,-6,10,.45),10:(20,0,4,.75),18:SHUT}, 'Death': {0:SHUT,5:(44,-6,14,.3),13:(36,0,8,.4),22:(30,10,0,.3),48:(30,10,0,.3)},
}
# In the air: move, turn and the rest of the body as in clips.py. tuck: how far the front and the hind feet are drawn up, and
# how far back each pair hangs. wing and flap: see above.
HOVER = dict(move=(0,0,FLY), turn=(-24,0,0), neck=(10,0,0), head=(8,0,0), tail=(-6,0,0), tuck=(.34,.10,.10,.16), wing=OPEN, flap=38)
FLIGHT = dict(HOVER, turn=(0,0,0), neck=(6,0,0), head=(-4,0,0), tail=(4,0,0), tuck=(.40,.22,.16,.42), wing=(9,4,2,0), flap=34)
STAND = dict(move=(0,0,0), turn=(0,0,0), neck=(0,0,0), head=(0,0,0), tail=(0,0,0), tuck=(0,0,0,0), wing=SHUT, flap=0)
AIR = {
 'TakeOff': (48, HOVER, dict(move={0:(0,0,0),10:(0,.04,-.24),16:(0,-.02,.22),28:(0,0,.85),38:(0,0,above(.06)),48:(0,0,FLY)}, turn={0:(0,0,0),10:(4,0,0),16:(-34,0,0),30:(-30,0,0),48:(-24,0,0)}, neck={0:(0,0,0),10:(-12,0,0),18:(14,0,0),48:(10,0,0)}, head={0:(0,0,0),48:(8,0,0)}, tail={0:(0,0,0),10:(10,0,0),20:(-16,0,0),48:(-6,0,0)},
   tuck={0:(0,0,0,0),10:(0,0,0,0),18:(.30,-.05,-.04,.20),30:(.34,.10,.04,.24),48:(.34,.10,.10,.16)}, wing={0:SHUT,9:(48,0,14,.08),12:(44,2,10,0),48:OPEN}, flap={0:0,9:0,13:44,26:48,48:38}, foot={0:0,10:0,16:1,48:1})),
 'Hover': (48, HOVER, dict(move={0:(0,0,FLY),12:(.03,0,FLY),36:(-.03,0,FLY),48:(0,0,FLY)}, turn={0:(-24,0,0),12:(-23,2,3),24:(-25,0,0),36:(-23,-2,-3),48:(-24,0,0)}, tuck={0:(.34,.10,.10,.16),12:(.28,.05,.14,.12),24:(.36,.12,.08,.18),36:(.30,.08,.14,.20),48:(.34,.10,.10,.16)})),
 'Fly': (48, FLIGHT, dict(turn={0:(0,0,0),12:(1,1,4),36:(1,-1,-4),48:(0,0,0)}, tail={0:(4,0,0),12:(6,8,0),36:(6,-8,0),48:(4,0,0)})),
 'Glide': (72, dict(FLIGHT, wing=(9,6,2,0), flap=0), dict(move={0:(0,0,FLY),18:(.04,0,above(.04)),36:(0,0,FLY),54:(-.04,0,above(.04)),72:(0,0,FLY)}, turn={0:(2,0,0),18:(3,3,10),36:(2,0,0),54:(3,-3,-10),72:(2,0,0)}, tail={0:(2,0,0),20:(4,12,0),56:(4,-12,0),72:(2,0,0)}, wing={0:(9,6,2,0),20:(12,6,3,0),40:(8,8,1,.05),58:(12,6,3,0),72:(9,6,2,0)})),
 'Swoop': (48, HOVER, dict(move={0:(0,0,FLY),11:(0,.36,above(.34)),18:(0,-.50,above(-.42)),23:(0,-.55,above(-.38)),34:(0,-.1,above(.16)),48:(0,0,FLY)}, turn={0:(-24,0,0),11:(-34,0,0),18:(6,0,0),23:(0,0,0),35:(-26,0,0),48:(-24,0,0)}, neck={0:(10,0,0),11:(-10,0,0),18:(18,0,0),22:(16,8,0),26:(14,-6,0),48:(10,0,0)}, head={0:(8,0,0),11:(4,0,0),18:(-14,0,0),24:(4,0,0),48:(8,0,0)},
   jaw={0:(0,0,0),11:(16,0,0),17:(32,0,0),20:(3,0,0),30:(0,0,0),48:(0,0,0)}, tuck={0:(.34,.10,.10,.16),11:(.46,-.06,.16,.16),17:(.30,-.46,.12,.30),20:(.10,-.40,.12,.30),26:(.26,-.16,.12,.24),48:(.34,.10,.10,.16)}, wing={0:OPEN,11:(34,2,16,0),18:(26,10,4,.25),25:(20,4,14,0),48:OPEN}, flap={0:38,11:24,18:8,26:34,34:46,48:38})),
 'Land': (48, HOVER, dict(move={0:(0,0,FLY),16:(0,0,.42),25:(0,0,.0),30:(0,.02,-.22),38:(0,0,.02),48:(0,0,0)}, turn={0:(-24,0,0),16:(-30,0,0),26:(-4,0,0),32:(3,0,0),48:(0,0,0)}, neck={0:(10,0,0),16:(14,0,0),28:(-10,0,0),48:(0,0,0)}, head={0:(8,0,0),30:(4,0,0),48:(0,0,0)}, tail={0:(-6,0,0),16:(-16,0,0),30:(8,0,0),48:(0,0,0)},
   tuck={0:(.34,.10,.10,.16),14:(.20,-.14,-.02,-.06),22:(.04,-.03,0,0),26:(0,0,0,0),48:(0,0,0,0)}, wing={0:OPEN,18:(14,2,22,0),27:(36,2,14,.05),36:(30,0,0,.5),46:SHUT,48:SHUT}, flap={0:38,14:46,23:26,29:0,48:0}, foot={0:1,16:1,26:0,48:0})),
}

def beat(k, up, back, twist, fold, flap):
    """Where the wings are, k beats into a clip: (up, back, front edge up, folded, how far the hand hangs behind)."""
    k = k % 1
    # they come down faster than they go up
    a = 2 * np.pi * (k / 0.9 if k < 0.45 else 0.5 + (k - 0.45) / 1.1)
    fold += 0.3 * min(flap / 40, 1) * max(-np.sin(a), 0) * (1 - fold)
    return (up + flap * np.cos(a), back, twist - 0.3 * flap * np.sin(a), fold, -0.5 * flap * np.sin(a)), np.cos(a)

def join():
    """Sews the wings back on where they were cut off. Returns the old number of each vertex, wings after the body."""
    body, wings = (bpy.data.objects[n] for n in ('Creature', 'Wings'))
    n = len(body.data.vertices)
    extra = [m for m in body.data.materials if m]
    bm = bmesh.new()
    bm.from_mesh(body.data)
    slot = len(extra)
    old = len(bm.faces)
    bm.from_mesh(wings.data)
    bm.verts.index_update()
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    for face in bm.faces[old:]:
        face.material_index = 0
    tag = bm.verts.layers.int.new('was')
    for x in bm.verts:
        x[tag] = x.index
    tree = KDTree(n)
    for x in bm.verts[:n]:
        if x.is_boundary:
            tree.insert(x.co, x.index)
    tree.balance()
    sewn = {}
    for x in bm.verts[n:]:
        if x.is_boundary and (hit := tree.find(x.co))[1] is not None and hit[2] < 1e-4:
            sewn[x] = bm.verts[hit[1]]
    bmesh.ops.weld_verts(bm, targetmap=sewn)
    bm.to_mesh(body.data)
    was = np.array([x[tag] for x in bm.verts])
    bm.free()
    bpy.data.objects.remove(wings)
    body.data.calc_loop_triangles()
    print('sewn', len(sewn))
    return body, was, n

class Winged:

    def __init__(self, folder, kind):
        d = dict(np.load(folder / 'rigged.npz'))
        self.old = d
        body, was, n = join()
        v = np.array([x.co for x in body.data.vertices], float)
        f = np.array([t.vertices[:] for t in body.data.loop_triangles])
        names, par, bind = (list(d['names']), list(d['parents']), list(d['bind'].astype(float)))
        count = len(names)
        mine = was < n
        w = np.zeros((len(v), count + 2 * len(BONES)))
        w[mine, :count] = d['skin_w'][was[mine]]
        near = KDTree(n)
        for i in np.flatnonzero(mine):
            near.insert(v[i], i)
        near.balance()
        p = surface_points(v, f[~mine[f].any(1)], 40000)
        held = np.zeros(count)
        rest = np.flatnonzero(~mine)
        close = {i: near.find_n(v[i], 6) for i in rest}
        seam = [i for i in rest if close[i][0][2] < 0.06]
        for i in seam:
            held += w[close[i][0][1], :count]
        # the part of the back they grow from
        self.chest = int(held[2:5].argmax()) + 2
        middle = np.median(v[mine, 0])
        self.wings = {}
        for side, sign in SIDES.items():
            on = rest[sign * (v[rest, 0] - middle) > 0]
            q = p[sign * (p[:, 0] - middle) > 0] - [middle, 0, 0]
            wing = Wing(q, sign, float(np.percentile(sign * q[:, 0], 0.5)), kind)
            share = wing.shares(v[on] - [middle, 0, 0])
            wing.shoulder[0] += middle
            first = len(names)
            for name, m, hold in zip(BONES, *wing.bind()):
                names.append(side + name)
                par.append(self.chest if hold < 0 else first + hold)
                bind.append(m)
            w[on, first:first + len(BONES)] = share[:, 1:]
            for k, i in enumerate(on):
                # what does not move with the wing moves like the skin beside it
                skin = np.average([w[j, :count] for _, j, _ in close[i]], axis=0, weights=[1 / (r + 1e-3) for *_, r in close[i]])
                w[i, :count] = share[k, 0] * skin / skin.sum()
            wing.first, wing.on = (first, on)
            self.wings[side] = wing
        self.soften(v, f, w, rest)
        np.put_along_axis(w, np.argsort(w, 1)[:, :-4], 0, 1)
        self.w = w / w.sum(1, keepdims=True)
        self.v, self.f, self.count = (v, f, count)
        self.bind = np.array(bind)
        self.d = dict(names=np.array([str(x) for x in names]), parents=np.array(par), bind=self.bind, skin_v=v, skin_f=f, skin_w=self.w, fused=self.kept(d['fused'], was))
        cross = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
        normals = np.zeros_like(v)
        for k in range(3):
            np.add.at(normals, f[:, k], cross)
        normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
        trunk = np.flatnonzero(mine & (v[:, 2] > 0.35 * v[mine, 2].max()))[::4]
        costs = []
        for wing in self.wings.values():
            b = wing.first
            wing.shoulder[0] -= middle
            costs.append(wing.folds(v[wing.on] - [middle, 0, 0], np.c_[1 - self.w[wing.on, b:b + len(BONES)].sum(1), self.w[wing.on, b:b + len(BONES)]], v[trunk] - [middle, 0, 0], normals[trunk]))
            wing.shoulder[0] += middle
        fold_alike(self.wings.values(), costs)

    def kept(self, faces, was):
        now = {x: i for i, x in enumerate(was)}
        return np.array([[now[x] for x in t] for t in faces.tolist()], int).reshape(-1, 3)

    def soften(self, v, f, w, rest):
        _, ids = np.unique(v.round(5), axis=0, return_inverse=True)
        ids = ids.ravel()
        e = ids[np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])]
        n = ids.max() + 1
        spot = np.zeros((n, w.shape[1]))
        spot[ids] = w
        free = np.zeros((n, 1))
        free[ids[rest]] = 0.5
        count = np.maximum(np.bincount(e.ravel(), minlength=n), 1)[:, None]
        for _ in range(4):
            total = np.zeros_like(spot)
            np.add.at(total, e[:, 0], spot[e[:, 1]])
            np.add.at(total, e[:, 1], spot[e[:, 0]])
            spot = (1 - free) * spot + free * total / count
        w[:] = spot[ids]

    def dropped(self, M):
        """How far each wing points up when it lies on the ground, limp, beside a fallen body."""
        chest = M[self.chest] @ np.linalg.inv(self.bind[self.chest])
        out = []
        for wing in self.wings.values():
            heights = {}
            for up in range(-80, 141, 10):
                z = self.wing_skin(wing, chest, (up, 10, 0, 0.3, 0))[1]
                if z.min() > -0.01:
                    heights[z.mean()] = up
            out.append(heights[min(heights)] if heights else 90)
        return out

    def wing_skin(self, wing, chest, c):
        """The joints of a wing, and how high its skin is."""
        A = chest @ np.array(wing.pose(*c))
        ids = wing.on[::5]
        w = self.w[ids, wing.first:wing.first + len(BONES)]
        ids, w = ids[w.sum(1) > 0.9], w[w.sum(1) > 0.9]
        return A, np.einsum('vj,jb,vb->v', w, A[:, 2], np.c_[self.v[ids], np.ones(len(ids))])

    def add(self, M, wings, limp=None):
        """The clip with its wings. M: the joints of the rest; wings: (up, back, front edge up, folded, hang) per frame;
        limp: how far they have dropped to the ground."""
        dropped = self.dropped(M[-1]) if limp is not None else (0, 0)
        inv = np.linalg.inv(self.bind)
        out = np.zeros((len(M), len(self.bind), 4, 4))
        out[:, :self.count] = M
        P = []
        for f, c in enumerate(wings):
            chest = M[f, self.chest] @ inv[self.chest]
            for wing, low in zip(self.wings.values(), dropped):
                b, up = (wing.first, c[0])
                if limp is not None:
                    up += limp[f] * (low - up)
                for more in range(0, 100, 7):
                    # a wing never goes into the ground
                    A, z = self.wing_skin(wing, chest, (up + more, *c[1:]))
                    if c[3] > 0.7 or z.min() > -0.01:
                        break
                out[f, b:b + len(BONES)] = A @ self.bind[b:b + len(BONES)]
            T = out[f] @ inv
            P.append(np.einsum('vj,jab,vb->va', self.w, T[:, :3], np.c_[self.v, np.ones(len(self.v))], optimize=True))
        return out, np.array(P)

def fly(d, base, below, parts, hooves, n, still, keys):
    """The joints of a clip in the air, without wings, and what the wings do."""
    t = np.arange(n + 1)
    ch = {k: curve(keys[k] if k in keys else {0: a, n: a}, t) for k, a in still.items()}
    ch['foot'] = curve(keys.get('foot', {0: 1, n: 1}), t)
    wings = []
    for f in t:
        c, lift = beat(f / BEAT, *ch['wing'][f], ch['flap'][f][0])
        wings.append(c)
        # each beat lifts it
        ch['move'][f][2] -= 0.0016 * ch['flap'][f][0] * lift
    H = base[2, 2, 3]
    feet = {}
    for p, leg in ground.LEGS.items():
        at = base[leg[2], :3, 3] - base[2, :3, 3]
        track = {}
        for f in t:
            up, back = ch['tuck'][f][[0, 1] if p[0] == 'F' else [2, 3]]
            # the left and the right leg do not hang quite the same
            up = up * (1 + 0.12 * (p[1] == 'L'))
            now = ground.turn(ch['turn'][f]) @ (at + np.array([0, back, up]) * H) + ch['move'][f] * H
            track[int(f)] = tuple(ch['foot'][f][0] * (now - at) / H)
        feet[p] = track
    every = lambda k: {int(f): tuple(ch[k][f]) for f in t}
    c = dict(end=n, move=every('move'), turn=every('turn'), neck=every('neck'), head=every('head'), tail=every('tail'), **feet)
    if 'jaw' in keys:
        c['jaw'] = keys['jaw']
    M, _, miss = ground.make(c, base, d, below, parts, hooves)
    return M, wings, float(miss.max())

def main(folder, kind, hooves):
    bpy.ops.wm.open_mainfile(filepath=str(folder / 'mouth.blend'))
    rig = Winged(folder, kind)
    d = rig.old
    report = json.loads((folder / 'clips.json').read_text())
    base = np.load(folder / 'Idle.npz')['M'][0].astype(float)
    below, parts = ground.anatomy(d)
    done = {}
    for name in report:
        M = np.load(folder / f'{name}.npz')['M'].astype(float)
        t = np.arange(len(M))
        c = curve(WINGS[name], t) if name in WINGS else np.tile(np.array(SHUT, float), (len(M), 1))
        if name == 'Idle':
            c[:, 3] -= 0.06 * np.maximum(np.sin(6 * np.pi * t / len(M)), 0) ** 6
        done[name] = (M, np.c_[c, np.zeros(len(M))])
    for name, (n, still, keys) in AIR.items():
        M, wings, miss = fly(d, base, below, parts, hooves, n, still, keys)
        done[name] = (M, wings)
        report[name] = dict(frames=n + 1, loops=name in ('Hover', 'Fly', 'Glide'), metres_per_second=0, slip_mm=round(miss, 2))
    # feathers slide over each other, so only the rest is looked at for skin that stretches
    rest = dict(rig.d, skin_f=rig.f[(rig.w[:, rig.count:].sum(1) < 0.5)[rig.f].all(1)])
    for name, (M, wings) in done.items():
        M, P = rig.add(M, wings, step((np.arange(len(M)) - 8) / 18) if name == 'Death' else None)
        np.savez(folder / f'{name}.npz', M=M, P=P)
        report[name].update(stretched=round(strain(rest, P), 4), lowest_mm=round(float(P[..., 2].min()) * 1000, 1))
        print(name, report[name])
    np.savez(folder / 'rigged.npz', **rig.d)
    (folder / 'clips.json').write_text(json.dumps(report))
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / 'mouth.blend'))

if __name__ == '__main__':
    folder, kind, feet = sys.argv[sys.argv.index('--') + 1:]
    main(Path(folder), kind, feet == 'hooves')
