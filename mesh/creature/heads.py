"""Give a finished creature more heads: copies of its own neck and head, each with its own joints and its own timing.
blender -b -P heads.py -- folder 2|3|5. Changes mouth.blend, rigged.npz, the clips and clips.json."""
import bmesh, bpy, sys, json, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from apart import SLACK, Solid, smooth
from fit import surface_points
from plant import strain
from reptile import about, unit
# For each head: its place from the middle to its left, in head widths; degrees up, size, and how many frames it is late in an attack.
# The first is the one it already has.
FANS = {
 2: ((0.7, 0, 1, 0), (-0.7, 0, 1, 4)),
 3: ((0, 6, 1, 0), (1, -4, 0.92, 5), (-1, -4, 0.92, 3)),
 5: ((0, 16, 1, 0), (0.85, 6, 0.94, 5), (-0.85, 6, 0.94, 2), (1.6, -9, 0.86, 3), (-1.6, -9, 0.86, 7)),
}

def spin(axis, degrees):
    a, (x, y, z) = np.radians(degrees), axis
    K = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    return np.eye(3) + np.sin(a) * K + (1 - np.cos(a)) * K @ K

class Hydra:

    def __init__(self, d, fan):
        self.d = d
        names, par = [str(x) for x in d['names']], [int(x) for x in d['parents']]
        head = next(i for i, n in enumerate(names) if n == 'Head' or n.startswith('b_Head'))
        chain = [head]
        # a snake has no neck: its front part is one
        while 'Neck' in names[par[chain[0]]] or 'Body0' in names[par[chain[0]]] and len(chain) < 6:
            chain.insert(0, par[chain[0]])
        self.hold, self.neck = par[chain[0]], max(len(chain) - 1, 1)
        self.chain = [*chain, next(i for i, n in enumerate(names) if n.endswith('Jaw'))]
        self.bind = d['bind'].astype(float)
        self.share = d['skin_w'][:, self.chain].sum(1)
        at = self.bind[self.chain, :3, 3]
        skull = d['skin_v'][d['skin_w'][:, head] > 0.9].mean(0)
        # leaning around this axis, a neck moves to its left
        self.aside = unit(np.cross(skull - at[0], [1.0, 0, 0]))
        self.fan = self.spread(fan, skull, at[0])
        # each head's joints before it leans away from the first one, which may be smaller
        self.binds = np.repeat(self.bind[None, self.chain], len(fan), 0)
        self.binds[:, :, :3, 3] = [at[0] + size * (at - at[0]) for _, _, size, _, _ in self.fan]
        first = len(names)
        self.bones = [self.chain, *(list(range(first + k * len(self.chain), first + (k + 1) * len(self.chain))) for k in range(len(fan) - 1))]
        still = np.tile(np.eye(4), (len(self.chain), 1, 1))
        self.rest = [self.follow(k, np.eye(4), still, *self.fan[k][:2]) for k in range(len(fan))]
        for k in range(1, len(fan)):
            names += [f'{names[b]}_{k + 1}' for b in self.chain]
            par += [self.hold, *self.bones[k][:-1]]
        bind = np.concatenate([self.bind, *(self.rest[k] @ self.binds[k] for k in range(1, len(fan)))])
        bind[self.chain] = self.rest[0] @ self.binds[0]
        self.grow(bpy.data.objects['Creature'], len(names))
        self.d = dict(names=np.array(names), parents=np.array(par), bind=bind, skin_v=self.v, skin_f=self.f, skin_w=self.w, fused=d['fused'])
        self.inv = np.linalg.inv(bind)
        self.low = []
        for b in self.bones:
            ids = np.flatnonzero(self.w[:, b].sum(1) > 0.9)
            ids = ids[::len(ids) // 400 + 1]
            # how much of each joint's place is in each point
            self.low.append((self.w[ids][:, b, None] * np.c_[self.v[ids], np.ones(len(ids))][:, None]).reshape(len(ids), -1))
        solid = Solid(self.v, self.f, self.w)
        self.balls = [solid.part(self.w[:, b[-2:]].sum(1) > 0.9) for b in self.bones]
        self.reach = np.linalg.norm(skull - at[0])
        # where a neck that bends up brings its head
        self.lift = unit(np.cross([-1.0, 0, 0], skull - at[0]))

    def spread(self, fan, skull, start):
        """How far each neck leans out, in degrees, so that the heads have room. Where a neck is too short for that, it also starts further out."""
        d = self.d
        # by its surface: most of its points are in its mouth
        half = abs(surface_points(d['skin_v'], d['skin_f'][(d['skin_w'][:, self.chain[-2:]].sum(1) > 0.9)[d['skin_f']].all(1)], 5000)[:, 0] - skull[0])
        wide, long = 2.6 * np.percentile(half, 99), np.linalg.norm(skull - start)
        ring = d['skin_v'][(self.share > 0.3) & (self.share < 0.7)]
        root = np.percentile(abs(ring[:, 0] - start[0]), 90)
        joints, out = self.bind[self.chain[:self.neck], :3, 3], []
        def aside(lean):
            """How far a neck that leans this much brings its head to the side."""
            hold = np.eye(4)
            for at in joints:
                hold = hold @ about(at, spin(self.aside, lean / self.neck))
            return (hold[:3, :3] @ skull + hold[:3, 3] - skull)[0]
        for place, up, size, late in fan:
            want = abs(place) * max(wide, 0.5 * long)
            most = 60 if abs(place) > 1 else 42
            lean = next((x for x in range(most) if aside(x) >= want), most)
            out.append((np.sign(place) * lean, up, size, late, np.sign(place) * np.clip(want - aside(lean), 0, 0.8 * root)))
        print('head', wide.round(3), 'wide, neck', long.round(3), 'long: leans', [round(x[0]) for x in out], 'starts', [round(float(x[4]), 3) for x in out])
        return out

    def follow(self, k, hold, steps, left, up):
        """The turns of every joint of head k. steps: what each joint does by itself. The neck leans out, and the head turns back to look ahead."""
        out = []
        shift = np.eye(4)
        shift[:3, 3] = hold[:3, 0] * self.fan[k][4]
        for j, (bind, L) in enumerate(zip(self.binds[k], steps)):
            at = bind[:3, 3]
            if j < self.neck:
                # it leans before it bends, or heads that reach down would meet
                hold = hold @ L @ about(at, spin([-1, 0, 0], up / self.neck) @ spin(self.aside, left / self.neck))
                if j == 0:
                    hold = shift @ hold
            elif j == self.neck:
                hold = hold @ about(at, spin(self.aside, -0.55 * left) @ spin([-1, 0, 0], -0.6 * up)) @ L
            else:
                hold = hold @ L
            out.append(hold)
        return np.array(out)

    def grow(self, body, bones):
        """Copies the neck and the head for every head but the first, and puts all of them in their places."""
        v, w, n = self.d['skin_v'].astype(float), self.d['skin_w'].astype(float), len(self.d['skin_v'])
        bm = bmesh.new()
        bm.from_mesh(body.data)
        came, whose = bm.verts.layers.int.new('came'), bm.verts.layers.int.new('whose')
        for x in bm.verts:
            x[came] = x.index
        # up to where the neck stops pulling at the skin, so that a copy starts on the skin of the body
        ours = [f for f in bm.faces if max(self.share[x.index] for x in f.verts) > 0.02]
        ours += list({x for f in ours for x in (*f.verts, *f.edges)})
        for k in range(1, len(self.fan)):
            for x in bmesh.ops.duplicate(bm, geom=ours)['geom']:
                if isinstance(x, bmesh.types.BMVert):
                    x[whose] = k
        came, whose = (np.array([x[layer] for x in bm.verts]) for layer in (came, whose))
        for layer in ('came', 'whose'):
            bm.verts.layers.int.remove(bm.verts.layers.int[layer])
        bm.to_mesh(body.data)
        bm.free()
        assert (came[:n] == np.arange(n)).all()
        body.data.calc_loop_triangles()
        self.f = np.array([t.vertices[:] for t in body.data.loop_triangles])
        normals = np.array([x.normal for x in body.data.vertices])
        self.w = np.zeros((len(came), bones))
        self.v = np.zeros((len(came), 3))
        for k, (_, _, size, _, _) in enumerate(self.fan):
            on = whose == k
            own, mine = w[came[on]], self.share[came[on]]
            start = self.binds[k][0][:3, 3]
            p = v[came[on]]
            if k:
                # it starts just under the skin it was copied from
                p = p - 0.005 * (1 - mine)[:, None] * normals[on]
            p = p + ((size - 1) * mine)[:, None] * (p - start)
            T = np.einsum('vj,jab->vab', own[:, self.chain], self.rest[k]) + (1 - mine)[:, None, None] * np.eye(4)
            self.v[on] = np.einsum('vab,vb->va', T, np.c_[p, np.ones(len(p))])[:, :3]
            rows = np.zeros((on.sum(), bones))
            rows[:, :own.shape[1]] = own
            if k:
                rows[:, self.bones[k]] = own[:, self.chain]
                rows[:, self.chain] = 0
            self.w[on] = rows
        body.data.vertices.foreach_set('co', self.v.astype(np.float32).ravel())
        body.data.update()

    def add(self, M, loops, attack, falls):
        """The clip with all heads. falls: how far the creature has fallen over, per frame."""
        # how much of the way it is on its side. A snake ends up on its back
        lies = falls * abs((M[:, self.hold] @ self.inv[self.hold])[:, 2, 0])
        away = np.zeros((len(M), len(self.fan)))
        best = np.inf
        for _ in range(12):
            out = self.all(M, loops, attack, falls, lies, away)
            T = out @ self.inv
            push = self.crowded(T, lies)
            if (left := abs(push).max(1).sum()) < best:
                best, kept, skin = left, out, T
            if abs(push).max() < 0.5:
                break
            away = np.clip(away + 1.2 * smooth(push, loops), -45, 45)
        return kept, np.einsum('vj,fjab,vb->fva', self.w, skin[:, :, :3], np.c_[self.v, np.ones(len(self.v))], optimize=True)

    def crowded(self, T, lies):
        """How many degrees further each neck has to lean, per frame, for the heads to be clear of each other: to its left,
        or along the ground once the creature lies on its side."""
        at = [b.move(T) for b in self.balls]
        way = np.outer(1 - lies, [1.0, 0, 0]) + np.outer(lies, self.lift)
        way = unit(np.einsum('fab,fb->fa', T[:, self.hold, :3, :3], way))
        push = np.zeros((len(T), len(at)))
        for a in range(len(at)):
            for b in range(len(at)):
                if self.fan[a][0] <= self.fan[b][0]:
                    continue
                gap = at[a][:, :, None] - at[b][:, None]
                room = self.balls[a].r[:, None] + self.balls[b].r + SLACK
                along = np.einsum('fijx,fx->fij', gap, way)
                aside = room ** 2 - (gap ** 2).sum(-1) + along ** 2
                short = np.where(aside > 0, np.sqrt(np.maximum(aside, 0)) - along, 0).max((1, 2)).clip(0)
                turn = np.degrees(short / self.reach)
                push[:, a] += turn / 2
                push[:, b] -= turn / 2
        return push

    def all(self, M, loops, attack, falls, lies, away):
        """The joints of all heads. lies: how far it is on its side. away: see crowded."""
        n = len(M)
        A = M[:, [self.hold, *self.chain]] @ np.linalg.inv(self.bind[[self.hold, *self.chain]])
        L = np.linalg.inv(A[:, :-1]) @ A[:, 1:]
        out = np.concatenate([M, np.zeros((n, len(self.inv) - len(self.bind), 4, 4))], 1)
        for k, (left, up, size, late, _) in enumerate(self.fan):
            turn = 2 * np.pi * np.arange(n) / (n - 1)
            if loops:
                # heads never look around or nod at the same time
                when = (np.arange(n) - round(0.07 * k * n)) % n if n > 60 else (np.arange(n) - k) % n
                aside, nod = 5 * np.sin(turn + 2.1 * k), 3 * np.sin(2 * turn + 1.3 * k)
            else:
                # those that are late catch up at the end
                when = np.arange(n) - late * (1 if attack else 0.5) * np.clip((n - 1 - np.arange(n)) / 10, 0, 1)
                when = np.maximum(np.round(when).astype(int), 0)
                aside = nod = np.zeros(n)
            for f in range(n):
                steps = L[when[f]]
                # on its side, heads spread over the ground instead of on top of each other
                spread = up + nod[f] + lies[f] * (away[f, k] + (0.9 * left if k else 0))
                hold = A[f, 0]
                pose = lambda lift: self.follow(k, lifted(hold, self.binds[k][0][:3, 3], self.binds[k][self.neck][:3, 3], lift), scaled(steps, self.binds[k], size), left * (1 - 0.4 * lies[f]) + aside[f] + (1 - lies[f]) * away[f, k], spread) @ self.binds[k]
                def height(lift):
                    out[f, self.bones[k]] = pose(lift)
                    return (self.low[k] @ np.einsum('jb,jbc->jc', out[f, self.bones[k], 2], self.inv[self.bones[k]]).ravel()).min()
                z = height(0)
                if z < -0.004 or falls[f] and z > 0:
                    a, b = (0, 80) if z < -0.004 else (-80, 0)
                    for _ in range(7):
                        mid = 0.5 * (a + b)
                        a, b = (mid, b) if height(mid) < -0.002 else (a, mid)
                    height(b if z < -0.004 else falls[f] * b)
        return out

def lifted(hold, start, end, degrees):
    """The body's turn, with everything beyond this joint lifted off the ground."""
    if not degrees:
        return hold
    a, b = (hold[:3, :3] @ x + hold[:3, 3] for x in (start, end))
    return about(a, spin(unit(np.cross(b - a, [0, 0, 1.0])), degrees)) @ hold

def scaled(steps, binds, size):
    """The same turns for a head of another size."""
    if size == 1:
        return steps
    at = binds[0][:3, 3]
    S = np.eye(4) * [size, size, size, 1]
    S[:3, 3] = at - size * at
    return S @ steps @ np.linalg.inv(S)

def main(folder, count):
    bpy.ops.wm.open_mainfile(filepath=str(folder / 'mouth.blend'))
    rig = Hydra(dict(np.load(folder / 'rigged.npz')), FANS[count])
    report = json.loads((folder / 'clips.json').read_text())
    for name, facts in report.items():
        M = np.load(folder / f'{name}.npz')['M'].astype(float)
        falls = np.clip((np.arange(len(M)) - 10) / 14, 0, 1) * (name == 'Death')
        M, P = rig.add(M, facts['loops'], name != 'Hit' and name != 'Death', falls)
        np.savez(folder / f'{name}.npz', M=M, P=P)
        facts.update(stretched=round(max(facts['stretched'], strain(rig.d, P)), 4), lowest_mm=round(float(P[..., 2].min()) * 1000, 1))
        print(name, facts)
    np.savez(folder / 'rigged.npz', **rig.d)
    (folder / 'clips.json').write_text(json.dumps(report))
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / 'mouth.blend'))

if __name__ == '__main__':
    folder, count = sys.argv[sys.argv.index('--') + 1:]
    main(Path(folder), int(count))
