"""Gives a four-legged creature that can already walk and fight new wings, and teaches it to fly.
blender -b -P graft.py -- folder feathers|skin paws|hooves. Adds to mouth.blend, rigged.npz, the clips and clips.json."""
import bpy, sys, json, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
import clips as ground
from body import arrays
from plant import strain
from walk import curve
from weights import step
from wing import Wing, beat, clear_floor, fold_alike
from wing_paint import grow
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
# how many degrees they bob in a gait
GIVE = {'Walk': 2, 'Trot': 3, 'Run': 4}
# In the air: move, turn and the rest of the body as in clips.py. tuck: how far the front and the hind feet are drawn up, and
# how far back each pair hangs. wing and flap: see above.
HOVER = dict(move=(0,0,FLY), turn=(-24,0,0), neck=(10,0,0), head=(8,0,0), tail=(-6,0,0), tuck=(.34,.10,.10,.16), wing=OPEN, flap=38)
FLIGHT = dict(HOVER, turn=(0,0,0), neck=(6,0,0), head=(-4,0,0), tail=(4,0,0), tuck=(.48,.15,.26,.50), wing=(9,4,2,0), flap=34)
STAND = dict(move=(0,0,0), turn=(0,0,0), neck=(0,0,0), head=(0,0,0), tail=(0,0,0), tuck=(0,0,0,0), wing=SHUT, flap=0)
AIR = {
 'TakeOff': (48, HOVER, dict(move={0:(0,0,0),10:(0,.04,-.24),16:(0,-.02,.22),28:(0,0,.85),38:(0,0,above(.06)),48:(0,0,FLY)}, turn={0:(0,0,0),10:(4,0,0),16:(-34,0,0),30:(-30,0,0),48:(-24,0,0)}, neck={0:(0,0,0),10:(-12,0,0),18:(14,0,0),48:(10,0,0)}, head={0:(0,0,0),48:(8,0,0)}, tail={0:(0,0,0),10:(10,0,0),20:(-16,0,0),48:(-6,0,0)},
   tuck={0:(0,0,0,0),10:(0,0,0,0),18:(.30,-.05,-.04,.20),30:(.34,.10,.04,.24),48:(.34,.10,.10,.16)}, wing={0:SHUT,9:(48,0,14,.08),12:(44,2,10,0),48:OPEN}, flap={0:0,9:0,13:44,26:48,48:38}, foot={0:0,10:0,16:1,48:1})),
 'Hover': (96, HOVER, dict(move={0:(0,0,FLY),24:(.05,.02,above(.03)),48:(0,0,above(-.02)),72:(-.05,-.02,above(.03)),96:(0,0,FLY)}, turn={0:(-24,0,0),24:(-21,3,5),48:(-26,0,0),72:(-21,-3,-5),96:(-24,0,0)}, neck={0:(10,0,0),24:(6,12,0),42:(10,8,0),66:(6,-12,0),84:(12,-6,0),96:(10,0,0)}, head={0:(8,0,0),21:(6,10,4),42:(13,6,0),62:(6,-10,-4),84:(10,-4,0),96:(8,0,0)}, tail={0:(-6,0,0),28:(-2,14,0),52:(-10,0,0),76:(-2,-14,0),96:(-6,0,0)}, tuck={0:(.34,.10,.10,.16),24:(.28,.05,.14,.12),48:(.36,.12,.08,.18),72:(.30,.08,.14,.20),96:(.34,.10,.10,.16)})),
 'Fly': (96, FLIGHT, dict(move={0:(0,0,FLY),24:(.04,0,above(.02)),48:(0,0,FLY),72:(-.04,0,above(.02)),96:(0,0,FLY)}, turn={0:(0,0,0),24:(1,3,8),48:(-1,0,0),72:(1,-3,-8),96:(0,0,0)}, neck={0:(6,0,0),18:(4,8,0),34:(8,6,0),64:(4,-8,0),82:(9,-5,0),96:(6,0,0)}, head={0:(-4,0,0),15:(-4,8,-4),34:(0,2,0),46:(4,-3,0),61:(-4,-8,4),82:(-1,-2,0),96:(-4,0,0)}, tail={0:(4,0,0),28:(7,14,0),52:(3,0,0),76:(7,-14,0),96:(4,0,0)})),
 'Glide': (72, dict(FLIGHT, wing=(9,6,2,0), flap=0), dict(move={0:(0,0,FLY),18:(.04,0,above(.04)),36:(0,0,FLY),54:(-.04,0,above(.04)),72:(0,0,FLY)}, turn={0:(2,0,0),18:(3,3,10),36:(2,0,0),54:(3,-3,-10),72:(2,0,0)}, neck={0:(6,0,0),15:(4,9,0),32:(9,5,0),50:(4,-9,0),64:(8,-3,0),72:(6,0,0)}, head={0:(-4,0,0),12:(-4,9,-4),30:(3,3,0),47:(-4,-9,4),64:(-1,-2,0),72:(-4,0,0)}, tuck={0:(.48,.15,.26,.50),24:(.42,.20,.29,.45),50:(.51,.12,.23,.54),72:(.48,.15,.26,.50)}, tail={0:(2,0,0),20:(4,12,0),56:(4,-12,0),72:(2,0,0)}, wing={0:(9,6,2,0),20:(12,6,3,0),40:(8,8,1,.05),58:(12,6,3,0),72:(9,6,2,0)})),
 'Swoop': (48, HOVER, dict(move={0:(0,0,FLY),11:(0,.36,above(.34)),18:(0,-.50,above(-.42)),23:(0,-.55,above(-.38)),34:(0,-.1,above(.16)),48:(0,0,FLY)}, turn={0:(-24,0,0),11:(-34,0,0),18:(6,0,0),23:(0,0,0),35:(-26,0,0),48:(-24,0,0)}, neck={0:(10,0,0),11:(-10,0,0),18:(18,0,0),22:(16,8,0),26:(14,-6,0),48:(10,0,0)}, head={0:(8,0,0),11:(4,0,0),18:(-14,0,0),24:(4,0,0),48:(8,0,0)},
   jaw={0:(0,0,0),11:(16,0,0),17:(32,0,0),20:(3,0,0),30:(0,0,0),48:(0,0,0)}, tuck={0:(.34,.10,.10,.16),11:(.46,-.06,.16,.16),17:(.30,-.46,.12,.30),20:(.10,-.40,.12,.30),26:(.26,-.16,.12,.24),48:(.34,.10,.10,.16)}, wing={0:OPEN,11:(34,2,16,0),18:(26,10,4,.25),25:(20,4,14,0),48:OPEN}, flap={0:38,11:24,18:8,26:34,34:46,48:38})),
 'Land': (48, HOVER, dict(move={0:(0,0,FLY),16:(0,0,.42),25:(0,0,.0),30:(0,.02,-.22),38:(0,0,.02),48:(0,0,0)}, turn={0:(-24,0,0),16:(-30,0,0),26:(-4,0,0),32:(3,0,0),48:(0,0,0)}, neck={0:(10,0,0),16:(14,0,0),28:(-10,0,0),48:(0,0,0)}, head={0:(8,0,0),30:(4,0,0),48:(0,0,0)}, tail={0:(-6,0,0),16:(-16,0,0),30:(8,0,0),48:(0,0,0)},
   tuck={0:(.34,.10,.10,.16),14:(.20,-.14,-.02,-.06),22:(.04,-.03,0,0),26:(0,0,0,0),48:(0,0,0,0)}, wing={0:OPEN,18:(14,2,22,0),27:(36,2,14,.05),36:(30,0,0,.5),46:SHUT,48:SHUT}, flap={0:38,14:46,23:26,29:0,48:0}, foot={0:1,16:1,26:0,48:0})),
}

class Winged:

    def __init__(self, folder, kind):
        d = dict(np.load(folder / 'rigged.npz'))
        self.old = d
        body = bpy.data.objects['Creature']
        own, triangles = arrays(body)
        names, par, bind = (list(d['names']), list(d['parents']), list(d['bind'].astype(float)))
        self.count = len(names)
        middle, shoulder, tail, long = self.back(own, d['bind'])
        # it lives in the ribs, behind the front legs
        near = np.linalg.norm(own - [middle, *shoulder[1:]], axis=1)
        self.chest = int(d['skin_w'][np.argsort(near)[:200]].sum(0)[2:5].argmax()) + 2
        mirror = lambda at, sign: np.array([middle + sign * at[0], *at[1:]])
        wings = [Wing(mirror(shoulder, sign), sign, long, kind) for sign in SIDES.values()]
        v, f, held = grow(body, wings, [np.array([mirror(shoulder * [0.75, 1, 1], sign), mirror(tail, sign)]) for sign in SIDES.values()])
        each = len(wings[0].bones)
        w = np.zeros((len(v), self.count + 2 * each))
        w[:len(own), :self.count] = d['skin_w']
        for (side, wing), (on, share) in zip(zip(SIDES, wings), held):
            wing.first, wing.on = (len(names), on)
            for (name, *_), m, hold in zip(wing.bones, *wing.bind()):
                names.append(side + name)
                par.append(self.chest if hold < 0 else wing.first + hold)
                bind.append(m)
            wing.carry(v, w, wing.first, (on, share), len(own))
        np.put_along_axis(w, np.argsort(w, 1)[:, :-4], 0, 1)
        self.w = w / w.sum(1, keepdims=True)
        for wing in wings:
            wing.share = self.w[:, wing.first:wing.first + each].sum(1)
        self.wings, self.v, self.f, self.bind = (wings, v, f, np.array(bind))
        self.d = dict(names=np.array([str(x) for x in names]), parents=np.array(par), bind=self.bind, skin_v=v, skin_f=f, skin_w=self.w, fused=d['fused'])
        normals = np.zeros_like(own)
        for k in range(3):
            np.add.at(normals, triangles[:, k], np.cross(own[triangles[:, 1]] - own[triangles[:, 0]], own[triangles[:, 2]] - own[triangles[:, 0]]))
        normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
        trunk = np.flatnonzero(own[:, 2] > 0.35 * own[:, 2].max())[::4]
        costs = []
        for wing, (on, share) in zip(wings, held):
            wing.shoulder[0] -= middle
            costs.append(wing.folds(v[on] - [middle, 0, 0], share, own[trunk] - [middle, 0, 0], normals[trunk]))
            wing.shoulder[0] += middle
        fold_alike(wings, costs)

    def back(self, own, bind):
        """The middle of the body, where the left wing starts and its skin ends, measured from that middle, and how long a wing is."""
        front, hind = (np.mean([bind[ground.LEGS[x][0], :3, 3] for x in pair], 0) for pair in (('FL', 'FR'), ('HL', 'HR')))
        trunk = hind[1] - front[1]
        def side(y, share):
            """A point on the left flank, that share of the way down from the back to the belly."""
            cut = own[(abs(own[:, 1] - y) < 0.05 * trunk) & (abs(own[:, 0] - front[0]) < 0.35 * trunk) & (own[:, 2] > 0.75 * front[2])]
            top, low = np.percentile(cut[:, 2], [97, 3])
            z = top - share * (top - low)
            return np.array([np.percentile(abs(cut[abs(cut[:, 2] - z) < 0.12 * (top - low), 0] - front[0]), 80), y, z])
        shoulder = side(front[1] + 0.10 * trunk, 0.30)
        shoulder[0] = 0.85 * side(shoulder[1], 0.5)[0]
        tail = side(front[1] + 0.75 * trunk, 0.12)
        tail[0] *= 0.6
        old = np.array([x.co for x in bpy.data.objects['Wings'].data.vertices])
        reach = np.percentile(np.linalg.norm(old - [front[0], *shoulder[1:]], axis=1), 99.5)
        print('trunk', trunk.round(3), 'old wings', reach.round(3), 'shoulder', shoulder.round(3))
        return front[0], shoulder, tail, np.clip(reach, 1.45 * trunk, 1.9 * trunk)

    def dropped(self, M):
        """How far each wing points up when it lies on the ground, limp, beside a fallen body."""
        chest = M[self.chest] @ np.linalg.inv(self.bind[self.chest])
        out = []
        for wing in self.wings:
            heights = {}
            for up in range(-80, 141, 10):
                z = self.wing_skin(wing, chest, (up, 10, 0, 0.3, 0, 1))[1]
                if z.min() > -0.01:
                    heights[z.mean()] = up
            out.append(heights[min(heights)] if heights else 90)
        return out

    def wing_skin(self, wing, chest, c):
        """The joints of a wing, and how high its skin is."""
        A = chest @ np.array(wing.pose(*c[:5], limp=c[5] if len(c) > 5 else 0))
        ids = wing.on[::5]
        w = self.w[ids, wing.first:wing.first + len(wing.bones)]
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
            for wing, low in zip(self.wings, dropped):
                b, up = (wing.first, c[0])
                if limp is not None:
                    up += limp[f] * (low - up)
                for more in range(0, 100, 7):
                    # Sample the span for the angle, then check the whole skin below.
                    A, z = self.wing_skin(wing, chest, (up + more, *c[1:], 0 if limp is None else limp[f]))
                    if c[3] > 0.7 or z.min() > -0.01:
                        break
                out[f, b:b + len(wing.bones)] = A @ self.bind[b:b + len(wing.bones)]
            T = out[f] @ inv
            skin = np.einsum('vj,jab,vb->va', self.w, T[:, :3], np.c_[self.v, np.ones(len(self.v))], optimize=True)
            for wing in self.wings:
                clear_floor(out[f, wing.first:wing.first + len(wing.bones)], skin, wing.share)
            P.append(skin)
        return out, np.array(P)

def fly(d, base, below, parts, hooves, n, still, keys):
    """The joints of a clip in the air, without wings, and what the wings do."""
    t = np.arange(n + 1)
    ch = {k: curve(keys[k] if k in keys else {0: a, n: a}, t) for k, a in still.items()}
    ch['foot'] = curve(keys.get('foot', {0: 1, n: 1}), t)
    wings = []
    for f in t:
        c, lift = beat(f / BEAT % 1, ch['wing'][f], ch['flap'][f][0])
        wings.append(c)
        # each beat lifts it
        ch['move'][f][2] -= 0.0016 * ch['flap'][f][0] * lift
    H = base[2, 2, 3]
    # Every beat goes through the whole body, each part a little later than the one before. The head stays the calmest.
    much = (ch['flap'] * ch['foot'])[:, 0] / 40
    late = lambda by, beats=1: much * np.sin(2 * np.pi * t / BEAT / beats - by)
    ch['spine'] = np.c_[5 * late(0.9), np.zeros((n + 1, 2))]
    for part, size, by in (('turn', 3, 0.4), ('neck', -7, 1.0), ('head', 4, 1.8), ('tail', 9, 2.0)):
        ch[part][:, 0] += size * late(by)
    feet = {}
    for p, leg in ground.LEGS.items():
        at = base[leg[2], :3, 3] - base[2, :3, 3]
        track = {}
        # they dangle, and paddle slowly in turn
        by = {'FL': 0, 'HR': 0.9, 'FR': np.pi, 'HL': np.pi + 0.9}[p]
        dangle = np.c_[0.05 * late(1.4 + 0.5 * (p[0] == 'H')) + 0.04 * late(by, 2), 0.04 * late(2.2) + 0.09 * late(by + 1.2, 2)]
        for f in t:
            up, back = ch['tuck'][f][[0, 1] if p[0] == 'F' else [2, 3]]
            # the left and the right leg do not hang quite the same
            up = up * (1 + 0.12 * (p[1] == 'L')) + dangle[f, 0]
            back = back + dangle[f, 1]
            now = ground.turn(ch['turn'][f]) @ (at + np.array([0, back, up]) * H) + ch['move'][f] * H
            track[int(f)] = tuple(ch['foot'][f][0] * (now - at) / H)
        feet[p] = track
    every = lambda k: {int(f): tuple(ch[k][f]) for f in t}
    c = dict(end=n, move=every('move'), turn=every('turn'), neck=every('neck'), head=every('head'), tail=every('tail'), spine=every('spine'), **feet)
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
        if name in ('Walk', 'Trot', 'Run'):
            # they give a little with every step
            bob = np.sin(4 * np.pi * t / len(M))
            c[:, 0] += GIVE[name] * bob
            c[:, 3] -= 0.01 * GIVE[name] * (1 + bob)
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
