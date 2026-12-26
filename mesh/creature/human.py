"""Puts the human half back on the animal that waist.py took it off, once that one can move, and gives it clips of its own.
blender -b -P human.py -- folder centaur|naga|arachne. Adds to mouth.blend, rigged.npz, the clips and clips.json."""
import bmesh, bpy, json, sys, numpy as np
from pathlib import Path
from mathutils import Vector
from mathutils.kdtree import KDTree
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).parent))
from apart import SLACK, Solid, smooth
from body import arrays
from mitten import FINGERS, digits, mitten
from plant import strain
from reptile import turn, unit
from walk import curve
from weights import soften, step
SIDES = {'Left': 1, 'Right': -1}
TRUNK = ('Waist', 'Chest', 'Neck', 'Head')
ARM = ('UpperArm', 'LowerArm', 'Hand')


# A hand has either five fingers or four, with the names of Unreal's mannequin, or all but the thumb in one.
def finger_bones(side, count):
    if count == 1:
        return [[f'{side}Fingers{i}' for i in (1, 2, 3)]]
    return [[f'{finger}_0{i}_{side[0].lower()}' for i in (1, 2, 3)] for finger in FINGERS[:count]]


# waist, chest, neck, head: degrees, as (nose down, to its left, onto its left side). left, right: where the upper arm and the
# forearm point, each as (out, forward, up), seen from the chest. upright: how much of the animal's tilt it does not follow.
# limp: how far it has fallen.
AT_EASE = (.42, .02, -.9, .30, .55, -.75)
READY = (.55, .0, -.80, .25, .92, .10)
STAND = dict(waist=(0.0, 0, 0), chest=(0.0, 0, 0), neck=(0.0, 0, 0), head=(0.0, 0, 0), left=AT_EASE, right=AT_EASE, upright=0.6, limp=0.0)
STANCE = {'centaur': {}, 'naga': dict(left=(.5, .05, -.85, .30, .85, -.35), right=(.5, .05, -.85, .30, .85, -.35)), 'arachne': dict(left=READY, right=READY)}
# the arm as it is held at ease
N = None
UPPER = {
 'Slash': dict(waist={0:(0,0,0),9:(-6,-26,0),13:(10,24,0),18:(10,28,0),36:(0,0,0)}, chest={0:(0,0,0),9:(-6,-18,0),14:(8,18,0),19:(7,20,0),36:(0,0,0)}, head={0:(0,0,0),9:(4,34,0),14:(-6,-24,0),36:(0,0,0)},
   right={0:N,6:(.8,-.2,.45,.3,-.3,.9),9:(.75,-.35,.6,.1,-.75,.65),12:(.5,.85,.15,.35,.9,.2),14:(-.1,.95,-.25,-.55,.8,-.35),18:(-.35,.75,-.5,-.85,.3,-.45),36:N}, left={0:N,9:(.4,.75,-.4,-.2,.95,.15),14:(.75,-.25,-.6,.5,.5,-.7),20:(.75,-.25,-.6,.5,.5,-.7),36:N}),
 'Thrust': dict(waist={0:(0,0,0),9:(0,-28,0),13:(12,18,0),17:(11,16,0),32:(0,0,0)}, chest={0:(0,0,0),9:(-2,-20,0),13:(6,14,0),17:(6,12,0),32:(0,0,0)}, head={0:(0,0,0),9:(0,38,0),13:(-10,-22,0),32:(0,0,0)},
   right={0:N,9:(.45,-.75,-.45,.15,.95,-.05),13:(.05,1,.0,-.05,1,.02),17:(.05,1,-.05,-.05,1,-.02),32:N}, left={0:N,9:(.35,.85,-.3,-.1,.95,.2),13:(.6,-.4,-.6,.3,.75,-.4),17:(.6,-.4,-.6,.3,.75,-.4),32:N}),
 # it turns its left side to the target, pulls the string to its chin and lets go
 'Shoot': dict(waist={0:(0,0,0),12:(0,-28,0),40:(0,-30,0),56:(0,0,0)}, chest={0:(0,0,0),12:(-3,-32,0),28:(-5,-36,0),40:(-5,-36,0),43:(-3,-32,0),56:(0,0,0)}, neck={0:(0,0,0),12:(0,30,0),42:(0,32,0),56:(0,0,0)}, head={0:(0,0,0),12:(2,30,0),30:(4,32,5),42:(3,32,4),56:(0,0,0)},
   left={0:N,12:(.86,.50,-.05,.86,.52,.04),42:(.86,.50,.04,.86,.52,.04),44:(.88,.46,.10,.88,.46,.16),56:N}, right={0:N,7:(.5,-.5,.7,-.1,-.2,1),12:(.1,.85,-.1,-.75,.6,.1),18:(.3,.8,.0,-.9,.35,.05),30:(.95,.0,.15,-.84,.52,.12),40:(.95,-.05,.15,-.84,.52,.12),42:(.97,-.15,.12,.1,.1,.95),47:(.9,-.35,-.1,.5,-.3,.6),56:N}),
 'Throw': dict(waist={0:(0,0,0),11:(-10,-30,0),15:(14,20,0),19:(13,22,0),36:(0,0,0)}, chest={0:(0,0,0),11:(-10,-20,0),15:(10,16,0),36:(0,0,0)}, head={0:(0,0,0),11:(12,40,0),15:(-14,-22,0),36:(0,0,0)},
   right={0:N,7:(.8,-.3,.5,.1,-.2,1),11:(.7,-.5,.55,.1,-.6,.75),14:(.4,.7,.7,.1,.85,.6),16:(.05,.98,.1,-.1,1,-.1),21:(-.2,.7,-.6,-.4,.6,-.7),36:N}, left={0:N,11:(.35,.9,.25,.2,.9,.45),15:(.7,-.1,-.7,.4,.6,-.6),36:N}),
 # both hands gather it over the head and throw it forward
 'Cast': dict(waist={0:(0,0,0),14:(-8,0,0),24:(-12,0,0),29:(12,0,0),36:(10,0,0),52:(0,0,0)}, chest={0:(0,0,0),14:(-6,0,0),24:(-12,0,0),29:(8,0,0),52:(0,0,0)}, head={0:(0,0,0),14:(-10,0,0),24:(-12,0,0),29:(-6,0,0),52:(0,0,0)},
   **{s: {0:N,8:(.75,.4,-.5,.35,.75,.5),14:(.85,.1,.5,.2,.2,1),19:(.75,.0,.65,-.1,.15,1),24:(.8,-.1,.6,.0,-.1,1),28:(.3,.9,.3,.05,1,.15),36:(.25,.95,.1,.0,1,.1),52:N} for s in ('left', 'right')}),
 # it spreads its arms and roars
 'Threat': dict(waist={0:(0,0,0),8:(10,0,0),16:(-10,0,0),44:(-10,0,0),60:(0,0,0)}, chest={0:(0,0,0),8:(10,0,0),16:(-14,0,0),24:(-12,6,0),34:(-14,-6,0),44:(-12,0,0),60:(0,0,0)}, neck={0:(0,0,0),8:(10,0,0),16:(-8,0,0),44:(-6,0,0),60:(0,0,0)}, head={0:(0,0,0),8:(12,0,0),16:(-14,0,0),24:(-12,14,0),34:(-14,-14,0),44:(-8,0,0),60:(0,0,0)},
   **{s: {0:N,8:(.35,.55,-.75,-.35,.75,.5),16:(.95,-.1,-.15,.75,.35,.55),24:(.95,-.15,-.05,.7,.4,.62),34:(.95,-.1,-.15,.75,.35,.5),44:(.95,-.1,-.15,.75,.35,.55),60:N} for s in ('left', 'right')}),
 # the front legs stab, or all of them jump, while it leans back out of the way
 'Stab': dict(waist={0:(0,0,0),10:(-6,0,0),14:(-12,0,0),18:(-10,0,0),32:(0,0,0)}, chest={0:(0,0,0),10:(-6,0,0),14:(-2,0,0),32:(0,0,0)}, head={0:(0,0,0),10:(-4,0,0),14:(12,0,0),32:(0,0,0)},
   **{s: {0:N,10:(.85,-.1,-.1,.4,.5,.75),14:(.8,-.35,-.45,.55,.65,-.3),18:(.8,-.35,-.45,.55,.65,-.3),32:N} for s in ('left', 'right')}),
 'Leap': dict(waist={0:(0,0,0),10:(16,0,0),15:(4,0,0),20:(-6,0,0),25:(20,0,0),33:(6,0,0),44:(0,0,0)}, chest={0:(0,0,0),10:(10,0,0),16:(-10,0,0),25:(14,0,0),44:(0,0,0)}, head={0:(0,0,0),10:(-16,0,0),25:(-20,0,0),44:(0,0,0)},
   **{s: {0:N,10:(.6,-.6,-.4,.3,.6,-.6),18:(.75,.3,.65,.3,.6,.8),25:(.5,.8,-.2,.2,.95,-.3),33:(.55,.4,-.6,.3,.9,.0),44:N} for s in ('left', 'right')}),
 'Hit': dict(waist={0:(0,0,0),3:(-12,16,6),8:(-4,5,2),18:(0,0,0)}, chest={0:(0,0,0),3:(-12,14,4),8:(8,4,0),18:(0,0,0)}, head={0:(0,0,0),2:(10,0,0),5:(-20,18,10),11:(6,2,0),18:(0,0,0)}, right={0:N,4:(.75,.45,-.2,.2,.7,.6),10:(.55,.3,-.7,.25,.8,-.1),18:N}, left={0:N,4:(.8,.3,.1,.5,.5,.7),10:(.6,.2,-.7,.35,.75,-.2),18:N}),
 'Rear': dict(waist={0:(0,0,0),8:(10,0,0),17:(6,0,0),28:(8,0,0),36:(12,0,0),48:(0,0,0)}, chest={0:(0,0,0),8:(8,0,0),17:(-8,0,0),26:(-10,0,0),36:(10,0,0),48:(0,0,0)}, head={0:(0,0,0),17:(-8,0,0),26:(-10,8,0),36:(4,0,0),48:(0,0,0)},
   right={0:N,8:(.6,.0,-.8,.3,.8,-.2),17:(.7,.0,.75,.25,.1,1),27:(.6,.1,.8,.2,.2,1),36:(.6,.6,-.3,.3,.9,.1),48:N}, left={0:N,8:(.6,.0,-.8,.3,.8,-.2),17:(.95,.1,-.1,.6,.7,.2),27:(.95,.1,-.05,.6,.7,.3),36:(.6,.4,-.6,.3,.9,-.1),48:N}),
 'Kick': dict(waist={0:(0,0,0),7:(-5,0,0),14:(-6,-22,0),21:(4,-6,0),30:(0,0,0)}, chest={0:(0,0,0),14:(0,-22,0),30:(0,0,0)}, neck={0:(0,0,0),14:(0,-24,0),30:(0,0,0)}, head={0:(0,0,0),7:(0,-14,0),14:(4,-38,0),21:(0,-8,0),30:(0,0,0)}, right={0:N,14:(.75,-.1,-.6,.55,.6,-.45),30:N}, left={0:N,14:(.6,.45,-.6,.1,.95,.0),30:N}),
}
# The animal and the human fall together.
FALL = {
 'centaur': dict(end=48, upright={0:.6,8:.6,22:0,48:0}, waist={0:(0,0,0),4:(-14,0,0),12:(14,0,8),20:(6,0,18),27:(4,0,4),48:(6,0,4)}, chest={0:(0,0,0),4:(-14,0,0),12:(12,0,6),26:(4,-6,2),48:(6,-8,2)}, neck={0:(0,0,0),12:(10,0,0),26:(4,0,10),48:(6,0,12)}, head={0:(0,0,0),4:(-18,0,0),12:(14,0,0),26:(4,0,12),30:(6,0,6),48:(8,0,14)},
   left={0:N,5:(.85,.2,.2,.6,.4,.6),14:(.9,.3,-.2,.7,.6,.1),24:(.2,.85,.35,.1,.9,.3),48:(.2,.85,.35,.1,.9,.3)}, right={0:N,5:(.85,.1,.35,.5,.3,.8),14:(.6,.5,-.5,.3,.9,.0),26:(-.1,.8,-.55,-.4,.85,-.1),48:(-.1,.8,-.55,-.4,.85,-.1)}, limp={0:0,14:0,26:1,48:1}),
}
FALL['arachne'] = dict(end=54, upright={0:.6,10:.6,24:0,54:0}, waist={0:(0,0,0),5:(-14,0,0),12:(-4,8,6),22:(48,10,14),27:(58,12,16),54:(58,12,16)}, chest={0:(0,0,0),5:(-14,0,0),12:(-8,6,4),23:(26,6,8),54:(30,6,8)}, neck={0:(0,0,0),12:(-8,0,0),26:(14,8,0),54:(16,10,0)}, head={0:(0,0,0),5:(-20,0,0),12:(-12,10,0),24:(24,10,8),30:(12,14,10),54:(20,16,12)},
  **{s: {0:N,5:(.85,.2,.2,.6,.4,.6),14:(.9,.2,-.1,.7,.5,.5),25:(.55,.8,-.1,.35,.9,-.1),54:(.6,.8,-.1,.4,.9,-.1)} for s in ('left', 'right')}, limp={0:0,13:0,25:1,54:1})
# the snake lies down flat, so its human half lies on its chest without bending
FALL['naga'] = dict(end=54, upright={0:.6,10:.6,22:0,54:0}, waist={0:(0,0,0),5:(-14,0,0),12:(-8,8,6),24:(-4,6,0),54:(-2,6,0)}, chest={0:(0,0,0),5:(-14,0,0),12:(-8,6,4),23:(-6,4,0),30:(2,4,0),54:(2,4,0)}, neck={0:(0,0,0),12:(-8,0,0),26:(-4,20,0),54:(0,24,0)}, head={0:(0,0,0),5:(-20,0,0),12:(-12,10,0),24:(-8,24,0),30:(0,34,0),54:(0,36,0)},
  left={0:N,5:(.85,.2,.2,.6,.4,.6),14:(.9,.2,-.1,.7,.5,.5),25:(.75,.1,.65,.2,.1,1),54:(.75,.1,.65,.2,.1,1)}, right={0:N,5:(.85,.2,.2,.6,.4,.6),14:(.9,.2,-.1,.7,.5,.5),25:(.95,.05,.0,.7,.1,.7),54:(.95,.05,.0,.7,.1,.7)}, limp={0:0,13:0,25:1,54:1})
# What it can no longer do without the head of an animal.
WITHOUT = ('Bite', 'Eat', 'Howl', 'Headbutt')

def join(folder, w):
    """The mesh in one piece again, with finer hands. Returns it, where each vertex was when the cut was made, and which one of the animal it is, or -1."""
    file = folder / 'mouth.blend'
    bpy.ops.wm.open_mainfile(filepath=str(file if file.exists() else folder / 'shape.blend'))
    body, human = (bpy.data.objects[x] for x in ('Creature', 'Human'))
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.from_mesh(human.data)
    was, lid, own = bm.verts.layers.float_vector['was'], bm.faces.layers.int['lid'], bm.verts.layers.int.new('own')
    bm.verts.ensure_lookup_table()
    for i, v in enumerate(bm.verts):
        v[own] = i if i < len(body.data.vertices) else -1
    spot = lambda v: tuple(round(x, 4) for x in v[was])
    covered = [f for f in bm.faces if f[lid]]
    rim = {spot(v): v for f in covered for v in f.verts}
    pairs = {v: rim[spot(v)] for v in bm.verts if v[own] < 0 and spot(v) in rim}
    print('joined at', len(pairs), 'of', len(rim), 'places')
    bmesh.ops.delete(bm, geom=covered, context='FACES_ONLY')
    bmesh.ops.weld_verts(bm, targetmap=pairs)
    for s in SIDES:
        # Fingers bend sharply, and have only a few points each.
        way, long = unit(w[s][2] - w[s][1]), 0.13 * float(w['span'])
        hand = {v for v in bm.verts if v[own] < 0 and (v[was] - Vector(w[s][2])).length < long and (np.array(v[was]) - w[s][2]) @ way > 0}
        bmesh.ops.subdivide_edges(bm, edges=[e for e in bm.edges if hand.issuperset(e.verts)], cuts=1, smooth=1)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.verts.ensure_lookup_table()
    places, numbers = np.array([v[was][:] for v in bm.verts]), np.array([v[own] for v in bm.verts])
    bm.to_mesh(body.data)
    bm.free()
    bpy.data.objects.remove(human)
    return body, places, numbers

class Human:

    def __init__(self, folder, kind):
        self.stand = dict(STAND, **STANCE[kind])
        d, w = (dict(np.load(folder / x)) for x in ('rigged.npz', 'waist.npz'))
        self.size, middle = float(w['wide']), w['at']
        body, was, own = join(folder, w)
        old = own >= 0
        # how far the animal was moved, turned and scaled since the cut, around its waist
        near = np.linalg.norm(was[old] - middle, axis=1) < 1.6 * self.size
        a, b = was[old][near], d['skin_v'][own[old]][near]
        x, y = a - a.mean(0), b - b.mean(0)
        u, s, vt = np.linalg.svd(y.T @ x)
        flip = np.array([1, 1, np.sign(np.linalg.det(u @ vt))])
        self.turned = u @ np.diag(flip) @ vt
        self.scale = (s * flip).sum() / (x ** 2).sum()
        place = lambda p: self.scale * (np.atleast_2d(p) - a.mean(0)) @ self.turned.T + b.mean(0)
        v, f = arrays(body)
        self.v, self.f = np.where(old[:, None], d['skin_v'][own], place(was)), f
        body.data.vertices.foreach_set('co', self.v.astype(np.float32).ravel())
        body.data.update()
        bpy.ops.wm.save_as_mainfile(filepath=str(folder / 'mouth.blend'))
        names, par, bind = list(d['names']), list(d['parents']), list(d['bind'].astype(float))
        self.count = len(names)
        W = np.where(old[:, None], d['skin_w'][own], 0)
        for i, n in enumerate(names):
            if n.startswith(('b_Neck', 'b_Head', 'b_Jaw')):
                # these were for the head of an animal
                W[:, names.index('b_Spine02_03')] += W[:, i]
                W[:, i] = 0
        height = was[:, 2] - middle[2]
        aside = np.linalg.norm(was[:, :2] - middle[:2], axis=1)
        self.hold = int(W[old & (abs(height) < 0.4 * self.size) & (aside < 1.6 * self.size)].sum(0).argmax())
        self.bones = {}

        def add(name, parent, at, end):
            self.bones[name] = len(names)
            names.append(name)
            par.append(parent)
            way = unit(end - at)
            side = unit(np.cross(way, self.turned @ [0, -1, 0]))
            m = np.eye(4)
            m[:3, :3] = np.stack([side, way, np.cross(side, way)], -1)
            m[:3, 3] = at
            bind.append(m)
            return self.bones[name]
        hold, J = self.hold, place([*w['trunk'], w['top']])
        for name, at, end in zip(TRUNK, J, J[1:]):
            hold = add(name, hold, at, end)
        for s in SIDES:
            hold, J = self.bones['Chest'], place(w[s])
            for name, at, end in zip(ARM, J, J[1:]):
                hold = add(s + name, hold, at, end)
        # how far each point of the human is from the tip of either hand, along the skin
        tree = KDTree(len(w['p']))
        for i, x in enumerate(w['p']):
            tree.insert(x, i)
        tree.balance()
        near = np.array([[i for _, i, _ in tree.find_n(x, 6)] for x in was[~old]])
        far = {s: away[near].mean(1) / float(w['span']) for s, away in zip(SIDES, w['away'])}
        # how far past the wrist: the tips of spread fingers are far from each other along the skin
        past = {s: np.where(far[s] < 0.19, (was[~old] - w[s][2]) @ unit(w[s][2] - w[s][1]) / float(w['span']), -1) for s in SIDES}
        hands = {s: self.fingers(np.flatnonzero(~old)[past[s] > -0.02], was, w[s][2], 1.7 / float(w['span'])) for s in SIDES}
        for s, hand in hands.items():
            if hand:
                for names_of, J in zip(finger_bones(s, len(hand[1])), hand[1]):
                    hold, J = self.bones[s + 'Hand'], place(J)
                    for name, at, end in zip(names_of, J, J[1:]):
                        hold = add(name, hold, at, end)
        self.digits = {s: [self.bones[n] for n in sum(finger_bones(s, len(hand[1])), [])] if hand else [] for s, hand in hands.items()}
        W = np.c_[W, np.zeros((len(v), len(names) - self.count))]
        self.weigh(W, w, was, old, height, aside, far, past, hands)
        self.w, self.bind = W, np.array(bind)
        self.d = dict(d, names=np.array([str(x) for x in names]), parents=np.array(par), bind=self.bind, skin_v=self.v, skin_f=f, skin_w=W)
        self.arms = {s: [self.bones[s + n] for n in ARM] for s in SIDES}
        self.trunk = [self.bones[n] for n in TRUNK]
        self.on = {k: np.flatnonzero(W[:, b].sum(1) > 0.5)[::3] for k, b in (('trunk', self.trunk), *self.arms.items())}
        of = {s: W[:, [*b, *self.digits[s]]].sum(1) for s, b in self.arms.items()}
        solid = Solid(self.v, f, W)
        # an arm from the elbow on, and all it can run into
        self.reach = {s: solid.part(of[s] - W[:, b[0]] > 0.9) for s, b in self.arms.items()}
        self.rest = solid.part(sum(of.values()) < 0.1)
        self.straight = {s: [self.turned.T @ unit(x) for x in np.diff(place(w[s]), axis=0)[:2]] for s in SIDES}
        print('scale', round(self.scale, 3), 'held by', names[self.hold], 'human vertices', int((~old).sum()), 'of', len(v))

    def fingers(self, ids, was, wrist, human_size):
        """Which points of a hand follow its fingers, the joints of each and the shares, or None."""
        numbers = np.full(len(was), -1)
        numbers[ids] = np.arange(len(ids))
        f = numbers[self.f]
        hand = was[ids] * human_size, f[(f >= 0).all(1)], wrist * human_size
        if found := digits(*hand, np.array([0, -1, 0])):
            return ids, found[0] / human_size, found[1]
        found = mitten(*hand)
        return found and (ids, found[0][None] / human_size, found[1])

    def weigh(self, W, w, was, old, height, aside, far, past, hands):
        b, size, human = self.bones, self.size, ~old
        # up the trunk: how wide the skin bends around each joint
        z, T = was[human, 2], w['trunk'][:, 2]
        soft = (0.5 * (T[2] - T[0]), 0.25 * (T[2] - T[0]), 0.8 * (T[3] - T[2]))
        up = [np.ones(len(z)), *(step((z - t) / k + 0.5) for t, k in zip(T[1:], soft)), np.zeros(len(z))]
        share = np.zeros((len(z), W.shape[1]))
        for k, name in enumerate(TRUNK):
            share[:, b[name]] = np.maximum(up[k] - up[k + 1], 0)
        for s in SIDES:
            on, fore, hand = (step(x + 0.5) for x in ((0.375 - far[s]) / 0.07, (0.215 - far[s]) / 0.045, past[s] / 0.03))
            share *= 1 - on[:, None]
            for name, x in zip(ARM, (1 - fore, fore * (1 - hand), fore * hand)):
                share[:, b[s + name]] += on * x
        share /= share.sum(1, keepdims=True)
        W[human] = share
        for s, hand in hands.items():
            if hand:
                ids, _, shares = hand
                whole = W[ids, b[s + 'Hand']]
                W[ids, b[s + 'Hand']] = whole * (1 - shares.sum(1))
                W[np.ix_(ids, self.digits[s])] = shares * whole[:, None]
        # around the waist the skin goes over from one half to the other
        waist = np.zeros(W.shape[1])
        waist[b['Waist']] = 1
        low = 0.5 * step(1 + height / (1.2 * size)) * step((2.2 * size - aside) / (0.7 * size))
        W[old] += low[old, None] * (waist - W[old])
        hold = np.zeros(W.shape[1])
        hold[self.hold] = 1
        left = 0.5 * (1 - step(height / (1.2 * size))) * W[:, b['Waist']]
        W[human] += left[human, None] * (hold - W[human])
        soften(self.v, self.f, W)
        np.put_along_axis(W, np.argsort(W, 1)[:, :-4], 0, 1)
        W /= W.sum(1, keepdims=True)

    def skin(self, A, ids=slice(None)):
        T = (self.w[ids] @ A[:, :3].reshape(len(A), 12)).reshape(-1, 3, 4)
        return np.einsum('vab,vb->va', T[..., :3], self.v[ids]) + T[..., 3]

    def pose(self, M, c, away):
        """The joints with those of the human added. M: the joints of the animal; c: see AT_EASE and STAND.
        away: how the upper arm and the forearm of each side turn away from what is in their way, seen from the chest."""
        inv = np.linalg.inv(self.bind)
        A = np.tile(np.eye(4), (len(self.bind), 1, 1))
        A[:self.count] = M @ inv[:self.count]
        held = A[self.hold, :3, :3] @ self.turned
        # standing up straight, it only looks where the animal does
        ahead = held @ [0, -1, 0]
        level = turn(0, np.degrees(np.arctan2(ahead[0], -ahead[1])), 0)
        for drop in range(0, 100, 4) if c['limp'] > 0.5 else (0,):
            G = blend(held, level, c['upright'])
            parent = A[self.hold]
            for name in TRUNK:
                b = self.bones[name]
                tilt = np.array(c[name.lower()], float)
                if name == 'Waist':
                    # it lies down no deeper than the ground
                    G = rolled(G, drop)
                G = G @ turn(*tilt)
                A[b] = hung(parent, self.bind[b, :3, 3], G @ self.turned.T)
                parent = A[b]
            A[sum(self.arms.values(), [])] = A[self.bones['Chest']]
            if self.skin(A, self.on['trunk'])[:, 2].min() > -0.004:
                break
        chest = A[self.bones['Chest'], :3, :3] @ self.turned
        for s, sign in SIDES.items():
            want = [turned(x) @ unit(np.array([sign * k[0], -k[1], k[2]])) for x, k in zip(away[s], np.reshape(c[s.lower()], (2, 3)))]
            for lift in range(0, 120, 6):
                R, parent = np.eye(3), A[self.bones['Chest']]
                for b, was, way in zip(self.arms[s], self.straight[s], want):
                    # an arm that would go into the ground lies on it
                    way = raised(chest @ way, lift)
                    R = between(R @ was, chest.T @ way) @ R
                    A[b] = parent = hung(parent, self.bind[b, :3, 3], chest @ R @ self.turned.T)
                b = self.arms[s][2]
                A[[b, *self.digits[s]]] = hung(parent, self.bind[b, :3, 3], chest @ R @ self.turned.T)
                if self.skin(A, self.on[s])[:, 2].min() > -0.004:
                    break
        return A

    def add(self, M, poses, loops):
        away, best = {s: np.zeros((len(M), 2, 3)) for s in SIDES}, np.inf
        for _ in range(12):
            A = np.array([self.pose(m, c, {s: x[f] for s, x in away.items()}) for f, (m, c) in enumerate(zip(M, poses))])
            turns, deep = self.blocked(A)
            if deep.sum() < best:
                best, kept = deep.sum(), A
            if deep.max() < SLACK:
                break
            for s, x in turns.items():
                away[s] += 1.2 * smooth(x, loops)
                # further than this it would be another pose
                away[s] *= np.minimum(1, 0.7 / (np.linalg.norm(away[s], axis=-1, keepdims=True) + 1e-9))
        return kept @ self.bind, np.array([self.skin(a) for a in kept])

    def blocked(self, A):
        """For each arm, how its upper arm and forearm have to turn to get out of the way, seen from the chest, as an axis times
        the angle, per frame. Also how deep they are in something, per frame, with the room they should keep."""
        rest, chest = self.rest.move(A), A[:, self.bones['Chest'], :3, :3] @ self.turned
        out, deepest = {}, np.zeros(len(A))
        for s, balls in self.reach.items():
            at = balls.move(A)
            gap = at[:, :, None] - rest[:, None]
            far = np.linalg.norm(gap, axis=-1)
            deep = np.maximum(balls.r[:, None] + self.rest.r + SLACK - far, 0)
            deepest = np.maximum(deepest, deep.max((1, 2)))
            push = (gap / far[..., None] * (deep ** 2)[..., None]).sum(2) / (deep.sum(2)[..., None] + 1e-9)
            turns = []
            for b in self.arms[s][:2]:
                arm = at - (A[:, b, :3, :3] @ self.bind[b, :3, 3] + A[:, b, :3, 3])[:, None]
                turn = np.cross(arm, push) / (arm ** 2).sum(-1, keepdims=True)
                share = deep.max(2)[..., None]
                turns.append((share * turn).sum(1) / (share.sum(1) + 1e-9))
            out[s] = np.einsum('fba,fkb->fka', chest, np.stack(turns, 1))
        return out, deepest

def hung(parent, joint, R):
    """What turns by R and hangs from its parent at that joint."""
    m = np.eye(4)
    m[:3, :3] = R
    m[:3, 3] = parent[:3, :3] @ joint + parent[:3, 3] - R @ joint
    return m

def blend(A, B, share):
    u, _, vt = np.linalg.svd((1 - share) * A + share * B)
    return u @ vt

def spin(axis, degrees):
    x, y, z = unit(axis)
    K = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    a = np.radians(degrees)
    return np.eye(3) + np.sin(a) * K + (1 - np.cos(a)) * K @ K

def turned(x):
    """A turn given as its axis times its angle."""
    angle = np.linalg.norm(x)
    return spin(x, np.degrees(angle)) if angle > 1e-6 else np.eye(3)

def between(a, b):
    """The shortest turn from one direction to another."""
    axis = np.cross(a, b)
    size = np.linalg.norm(axis)
    return spin(axis, np.degrees(np.arctan2(size, a @ b))) if size > 1e-6 else np.eye(3)

def raised(way, degrees):
    return spin(np.cross(way, [0, 0, 1.0]), degrees) @ way if degrees else way

def rolled(G, degrees):
    """Lifts the head end of something that lies on the ground."""
    return spin(np.cross(G[:, 2], [0, 0, 1.0]), degrees) @ G if degrees else G

def keyed(c, stand, n):
    """Every channel for each frame. Where its keys say nothing, the arms are held at ease."""
    t = np.arange(n)
    ch = {k: curve({f: stand[k] if a is N else a for f, a in c[k].items()}, t) if k in c else np.tile(np.atleast_1d(x).astype(float), (n, 1)) for k, x in stand.items()}
    return [{k: x[f] if x.shape[1] > 1 else float(x[f, 0]) for k, x in ch.items()} for f in t]

def cycle(stand, name, n):
    """What it does while the animal stands, walks or runs."""
    out = []
    for f in range(n):
        a = 2 * np.pi * f / (n - 1 if name == 'Idle' else n)
        c = dict(stand)
        if name == 'Idle':
            c.update(waist=(0.8 * np.sin(a), 1.5 * np.sin(a), 1.0 * np.sin(a)), chest=(1.5 * np.sin(2 * a), 1.5 * np.sin(a + 0.5), 0), neck=(0, 4 * np.sin(a), 0), head=(1.5 * np.sin(2 * a + 1), 9 * np.sin(a + 0.4), 0))
            swing, bend = 0.03 * np.sin(2 * a), 0.05 * np.sin(2 * a - 0.6)
            sway = {'left': swing, 'right': swing}
        else:
            much = {'Walk': 0.5, 'Slither': 0.4}.get(name, 1)
            c.update(waist=(5 * much + 2.5 * much * np.sin(2 * a), 5 * much * np.sin(a), 2 * much * np.cos(a)), chest=(3 * much * np.sin(2 * a - 0.7), 6 * much * np.sin(a), 0), neck=(0, -4 * much * np.sin(a), 0), head=(-3 * much - 2 * much * np.sin(2 * a - 0.4), -6 * much * np.sin(a), 0))
            bend = 0.45 * much
            sway = {'left': -0.4 * much * np.sin(a), 'right': 0.4 * much * np.sin(a)}
        for s, by in sway.items():
            ux, uy, uz, fx, fy, fz = stand[s]
            c[s] = (ux, uy + by, uz, fx, fy + 0.8 * by, fz + bend * (1 if name == 'Idle' else 1 + by))
        out.append(c)
    return out

def main(folder, kind):
    rig = Human(folder, kind)
    report = json.loads((folder / 'clips.json').read_text())
    for name in list(report):
        if name in WITHOUT:
            del report[name]
            continue
        M = np.load(folder / f'{name}.npz')['M'].astype(float)
        c = FALL[kind] if name == 'Death' else UPPER.get(name)
        M, P = rig.add(M, keyed(c, rig.stand, len(M)) if c else cycle(rig.stand, name, len(M)), report[name]['loops'])
        np.savez(folder / f'{name}.npz', M=M, P=P)
        report[name].update(stretched=round(strain(rig.d, P), 4), lowest_mm=round(float(P[..., 2].min()) * 1000, 1))
        print(name, report[name])
    np.savez(folder / 'rigged.npz', **rig.d)
    (folder / 'clips.json').write_text(json.dumps(report))

if __name__ == '__main__':
    folder, kind = sys.argv[sys.argv.index('--') + 1:]
    main(Path(folder), kind)
