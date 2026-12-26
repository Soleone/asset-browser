"""Give a bird, bat or wyvern that perch.py stood on its feet new wings, a rig and its clips: blender -b -P flyer.py -- folder bird|bat|wyvern.
Adds the wings to mouth.blend. Writes rigged.npz, one file per clip (M: joint matrices, P: skin, per frame) and clips.json.
Units: degrees, lengths of one wing for the body and of a leg for the feet. The creature faces -Y, so its left is +X."""
import bpy, sys, numpy as np
from pathlib import Path
from mathutils.kdtree import KDTree
sys.path.insert(0, str(Path(__file__).parent))
from biped import Biped, SIDES
from reptile import keyed, turn, unit
from straighten import Reject
from weights import step
from wing import Wing, beat, clear_floor, fold_alike
from wing_paint import grow
WINGS = {'bird': 'feathers', 'bat': 'skin', 'wyvern': 'skin'}
# frames one beat of the wings takes; every clip in the air lasts whole beats
BEAT = {'bird': 12, 'bat': 8, 'wyvern': 24}
STRIDE = {'bird': dict(frames=20, duty=.62, reach=.62, lift=.24, tuck=50, bob=1.0), 'bat': dict(frames=18, duty=.62, reach=.5, lift=.22, tuck=50, bob=.3), 'wyvern': dict(frames=30, duty=.62, reach=.75, lift=.2, tuck=50, bob=.35)}
# how high it flies, in wing lengths
FLY = 0.55
above = lambda z: FLY + z
# move: (side, back, up); turn: (pitch, yaw, roll) of the whole body, pitch + is nose down; neck, head: (pitch, yaw); tail: (up, left).
# wing: (up, back, front edge up, folded: 1 is closed). flap: how far the wings beat up and down. air: how far the feet have left
# the ground; leg: where they then hang from the hip, as (back, down, out); toe: how far the toes point down.
# limp: 1 when its tail just falls. claw: (left, right) foot raised off the ground, up to 1.
REST = dict(move=(0.0, 0, 0), turn=(0.0, 0, 0), neck=(0.0, 0), head=(0.0, 0), jaw=0.0, tail=(0.0, 0), wing=(8.0, 0, 0, 1.0), flap=0.0, air=0.0, leg=(0.25, 0.7, 0), toe=35.0, level=0.0, limp=0.0)
HOVER = dict(REST, move=(0.0, 0, FLY), turn=(-30.0, 0, 0), neck=(14.0, 0), head=(12.0, 0), tail=(-14.0, 0), wing=(8.0, 4, 8, 0), flap=40.0, air=1.0, level=0.4)
GLIDE = dict(HOVER, turn=(4.0, 0, 0), neck=(-6.0, 0), head=(-2.0, 0), tail=(0.0, 0), wing=(9.0, 6, 2, 0), flap=0.0, leg=(0.75, 0.3, 0), toe=75.0, level=1.0)
FLIGHT = dict(GLIDE, turn=(2.0, 0, 0), wing=(10.0, 4, 2, 0), flap=36.0)
ACTIONS = {
 'Eat': dict(end=72, turn={0:(0,0,0),12:(26,0,0),60:(26,0,0),72:(0,0,0)}, move={0:(0,0,0),12:(0,.02,-.05),60:(0,.02,-.05),72:(0,0,0)}, neck={0:(0,0),12:(40,0),18:(52,4),24:(36,4),30:(52,0),36:(36,-4),42:(52,-6),48:(30,-6),54:(44,0),72:(0,0)},
  head={0:(0,0),12:(16,0),18:(26,6),24:(8,-6),30:(26,0),36:(8,8),42:(26,-6),48:(0,6),54:(16,0),72:(0,0)}, jaw={0:0,14:0,17:16,20:2,28:16,31:2,40:16,43:2,48:10,51:0,55:9,58:0,72:0}, tail={0:(0,0),14:(14,0),60:(14,0),72:(0,0)}),
 'Bite': dict(end=26, move={0:(0,0,0),7:(0,.06,-.02),11:(0,-.12,-.03),14:(0,-.11,-.03),26:(0,0,0)}, turn={0:(0,0,0),7:(-14,0,0),11:(16,0,0),14:(14,0,0),26:(0,0,0)}, neck={0:(0,0),7:(-26,0),11:(22,0),14:(20,8),17:(18,-8),26:(0,0)},
  head={0:(0,0),7:(10,0),11:(-10,0),14:(4,8),17:(4,-8),26:(0,0)}, jaw={0:0,7:22,10:34,12:2,17:2,26:0}, tail={0:(0,0),7:(-10,0),12:(16,0),26:(0,0)}, wing={0:(8,0,0,1),7:(20,10,0,.8),12:(26,10,0,.72),26:(8,0,0,1)}),
 'Threat': dict(end=60, move={0:(0,0,0),12:(0,.03,.0),48:(0,.03,.0),60:(0,0,0)}, turn={0:(0,0,0),12:(-16,0,0),24:(-12,4,3),36:(-17,-4,-3),48:(-14,0,0),60:(0,0,0)}, neck={0:(0,0),12:(-12,0),24:(6,6),36:(-10,-6),48:(4,0),60:(0,0)},
  head={0:(0,0),12:(10,0),24:(-6,8),36:(10,-8),48:(-4,0),60:(0,0)}, jaw={0:0,10:4,16:32,26:28,30:6,36:32,46:26,54:0,60:0}, tail={0:(0,0),12:(-12,0),24:(-6,14),36:(-12,-14),60:(0,0)},
  wing={0:(8,0,0,1),12:(34,8,24,.12),20:(26,8,24,.2),28:(38,8,24,.08),36:(28,8,24,.2),46:(36,8,24,.12),60:(8,0,0,1)}),
 'Hover': dict(still=HOVER, end=96, move={0:(0,0,FLY),24:(.03,.01,above(.02)),48:(0,0,above(-.01)),72:(-.03,-.01,above(.02)),96:(0,0,FLY)}, turn={0:(-30,0,0),24:(-27,3,6),48:(-32,0,0),72:(-27,-3,-6),96:(-30,0,0)}, neck={0:(14,0),14:(12,0),24:(10,14),40:(12,12),52:(17,0),64:(11,-14),82:(12,-10),96:(14,0)}, head={0:(12,0),12:(12,0),21:(10,16),40:(16,10),50:(13,0),61:(10,-16),82:(14,-8),96:(12,0)}, tail={0:(-14,0),26:(-10,9),50:(-17,0),74:(-10,-9),96:(-14,0)}),
 'Fly': dict(still=FLIGHT, end=96, move={0:(0,0,FLY),24:(.025,0,above(.01)),48:(0,0,FLY),72:(-.025,0,above(.01)),96:(0,0,FLY)}, turn={0:(2,0,0),24:(3,3,9),48:(1,0,0),72:(3,-3,-9),96:(2,0,0)}, neck={0:(-6,0),16:(-5,8),30:(-8,8),48:(-6,0),64:(-3,-8),78:(-7,-8),96:(-6,0)}, head={0:(-2,0),13:(0,9),30:(-2,5),40:(6,-3),52:(4,3),61:(0,-9),78:(-3,-5),96:(-2,0)}, tail={0:(0,0),28:(3,10),52:(-2,0),76:(3,-10),96:(0,0)}),
 'Glide': dict(still=GLIDE, end=72, move={0:(0,0,FLY),18:(.03,0,above(.02)),36:(0,0,FLY),54:(-.03,0,above(.02)),72:(0,0,FLY)}, turn={0:(4,0,0),18:(5,3,11),36:(4,0,0),54:(5,-3,-11),72:(4,0,0)}, neck={0:(-6,0),14:(-5,9),30:(-9,6),50:(-5,-9),64:(-8,-5),72:(-6,0)}, head={0:(-2,0),11:(0,12),26:(8,8),36:(4,-2),47:(0,-12),62:(-4,-4),72:(-2,0)}, leg={0:(.75,.3,0),22:(.70,.36,.02),46:(.77,.27,0),72:(.75,.3,0)}, wing={0:(9,6,2,0),20:(12,6,3,0),40:(8,8,1,.04),58:(12,6,3,0),72:(9,6,2,0)}, tail={0:(0,0),18:(2,8),54:(2,-8),72:(0,0)}),
 'TakeOff': dict(still=HOVER, end=48, move={0:(0,0,0),10:(0,.02,-.09),15:(0,-.02,.10),24:(0,0,.30),36:(0,0,above(.04)),48:(0,0,FLY)}, turn={0:(0,0,0),10:(12,0,0),15:(-36,0,0),30:(-34,0,0),48:(-30,0,0)}, neck={0:(0,0),10:(-14,0),16:(16,0),48:(14,0)}, head={0:(0,0),48:(12,0)}, tail={0:(0,0),12:(10,0),20:(-20,0),48:(-14,0)},
  level={0:0,12:0,24:.4,48:.4}, air={0:0,12:0,16:1,48:1}, leg={0:(.25,.7,0),16:(.3,.95,0),30:(.25,.7,0),48:(.25,.7,0)}, wing={0:(8,0,0,1),9:(44,0,14,.1),12:(40,2,10,0),48:(8,4,8,0)}, flap={0:0,9:0,13:46,24:50,48:40}),
 'Land': dict(still=HOVER, end=48, move={0:(0,0,FLY),14:(0,0,.22),22:(0,0,.03),26:(0,.01,-.07),34:(0,0,.01),48:(0,0,0)}, turn={0:(-30,0,0),16:(-40,0,0),25:(-4,0,0),31:(6,0,0),48:(0,0,0)}, neck={0:(14,0),16:(20,0),27:(-8,0),48:(0,0)}, head={0:(12,0),30:(0,0),48:(0,0)}, tail={0:(-14,0),16:(-26,0),28:(8,0),48:(0,0)},
  level={0:.4,14:.4,24:0,48:0}, air={0:1,17:1,22:0,48:0}, leg={0:(.25,.7,0),12:(-.35,.85,0),20:(-.1,.95,0),48:(.25,.7,0)}, toe={0:35,12:-10,20:0,48:35}, wing={0:(8,4,8,0),18:(14,2,24,0),26:(34,2,14,.05),36:(30,0,0,.5),46:(8,0,0,1),48:(8,0,0,1)}, flap={0:40,14:48,22:26,27:0,48:0}),
 'Talons': dict(still=HOVER, end=48, move={0:(0,0,FLY),10:(0,.16,above(.16)),17:(0,-.30,above(-.16)),21:(0,-.34,above(-.14)),32:(0,-.05,above(.10)),48:(0,0,FLY)}, turn={0:(-30,0,0),10:(-18,0,0),17:(-58,0,0),22:(-54,0,0),34:(-26,0,0),48:(-30,0,0)}, neck={0:(14,0),10:(6,0),17:(34,0),34:(12,0),48:(14,0)}, head={0:(12,0),17:(22,0),48:(12,0)},
  jaw={0:0,8:6,15:30,22:22,30:0,48:0}, tail={0:(-14,0),17:(-34,0),34:(-6,0),48:(-14,0)}, leg={0:(.25,.7,0),10:(-.1,.45,.05),16:(-.72,.62,.10),18:(-.74,.64,.04),22:(-.55,.6,0),34:(.2,.7,0),48:(.25,.7,0)}, toe={0:35,10:-20,16:-52,18:10,24:46,48:35},
  wing={0:(8,4,8,0),12:(30,2,14,0),18:(34,6,26,0),26:(16,4,8,0),48:(8,4,8,0)}, flap={0:40,10:30,17:16,24:34,34:48,48:40}),
 'Hit': dict(still=HOVER, end=24, move={0:(0,0,FLY),4:(.04,.14,above(-.08)),12:(.02,.06,above(-.04)),24:(0,0,FLY)}, turn={0:(-30,0,0),4:(-52,-16,24),12:(-20,6,-8),24:(-30,0,0)}, neck={0:(14,0),4:(-10,22),12:(18,-6),24:(14,0)}, head={0:(12,0),4:(-8,16),24:(12,0)}, jaw={0:0,3:28,10:6,24:0},
  wing={0:(8,4,8,0),4:(24,-4,20,.3),12:(10,4,8,0),24:(8,4,8,0)}, flap={0:40,4:14,12:48,24:40}, tail={0:(-14,0),4:(-30,14),24:(-14,0)}),
 'Death': dict(still=HOVER, end=60, move={0:(0,0,FLY),4:(.03,.06,above(.05)),18:(.08,.0,-.30),22:(.09,-.03,-.16),27:(.09,-.04,-.6),60:(.09,-.04,-.6)}, turn={0:(-30,0,0),4:(-50,-14,-20),12:(26,30,34),18:(12,48,18),22:(-4,52,4),27:(4,54,12),33:(2,54,9),60:(2,54,9)}, neck={0:(14,0),4:(-20,16),18:(-20,0),24:(16,-14),34:(10,-34),60:(12,-36)}, head={0:(12,0),18:(-10,0),28:(8,-16),60:(10,-22)},
  jaw={0:0,4:30,16:12,24:24,34:9,60:11}, limp={0:0,14:0,34:1,60:1}, tail={0:(-14,0),12:(20,10),24:(-4,-8),36:(-4,0),60:(-4,0)}, leg={0:(.25,.7,0),12:(.5,.6,.1),24:(.85,.2,.12),60:(.9,.16,.12)}, toe={0:35,24:80,60:84}, wing={0:(8,4,8,0),8:(48,-6,0,.35),16:(44,0,0,.3),21:(6,4,0,.12),27:(16,8,0,.2),36:(2,12,0,.3),60:(0,14,0,.34)}, flap={0:40,5:16,10:26,18:6,24:0,60:0}),
}
ONLY = {
 'bird': {},
 'bat': {
  # upside down, with its feet where the root is
  'Hang': dict(still=dict(HOVER, hang=1.0, turn=(180.0, 0, 0), neck=(-30.0, 0), head=(-20.0, 0), tail=(0.0, 0), wing=(8.0, 0, 0, 1), flap=0.0, leg=(0.0, 0.94, 0), toe=-20.0), end=96, turn={0:(180,0,0),24:(183,0,2),72:(177,0,-2),96:(180,0,0)}, neck={0:(-30,0),30:(-26,0),40:(-20,24),54:(-22,24),64:(-24,-18),78:(-26,-18),96:(-30,0)},
   head={0:(-20,0),40:(-24,14),64:(-24,-12),96:(-20,0)}, wing={0:(8,0,0,1),40:(8,0,0,.94),48:(8,0,0,1),96:(8,0,0,1)}),
 },
 'wyvern': {
  'TailWhip': dict(end=36, turn={0:(0,0,0),11:(4,16,0),17:(2,-26,0),22:(2,-22,0),36:(0,0,0)}, neck={0:(0,0),11:(-8,-14),17:(-4,24),36:(0,0)}, head={0:(0,0),17:(0,14),36:(0,0)}, jaw={0:0,14:18,24:0,36:0}, tail={0:(0,0),11:(8,-60),16:(14,50),19:(12,105),24:(8,50),36:(0,0)}, wing={0:(8,0,0,1),12:(24,6,0,.8),18:(30,10,0,.6),36:(8,0,0,1)}),
  'Breath': dict(end=72, move={0:(0,0,0),14:(0,.08,.0),20:(0,-.08,-.03),54:(0,-.08,-.03),72:(0,0,0)}, turn={0:(0,0,0),14:(-22,0,0),20:(12,0,0),54:(12,0,0),72:(0,0,0)}, neck={0:(0,0),14:(-34,0),20:(26,0),30:(24,18),42:(24,-18),54:(24,0),72:(0,0)}, head={0:(0,0),14:(20,0),20:(-14,0),30:(-14,8),42:(-14,-8),54:(-12,0),72:(0,0)},
   jaw={0:0,12:4,19:38,50:38,58:4,72:0}, tail={0:(0,0),14:(-14,0),22:(16,0),36:(14,10),54:(14,-6),72:(0,0)}, wing={0:(8,0,0,1),14:(30,10,10,.35),22:(20,14,10,.3),54:(22,14,10,.3),72:(8,0,0,1)}),
 },
}

class Flyer(Biped):

    def __init__(self, folder, kind):
        super().__init__(folder)
        self.kind = kind
        self.wings = self.roots(self.parts['p'], self.parts)
        self.long = self.wings['Left'].long
        self.skeleton((0, *(0.5 * (self.hip + self.wings['Left'].shoulder))[1:]))
        self.wing_bones = {}
        for s, wing in self.wings.items():
            self.wing_bones[s] = first = len(self.names)
            for (name, *_), m, hold in zip(wing.bones, *wing.bind()):
                self.names.append(s + name)
                self.par.append(1 if hold < 0 else first + hold)
                self.binds.append(m)
        self.bind = np.array(self.binds)
        self.weigh()
        own, self.count = (self.w, len(self.v))
        self.v, self.f, held = grow(bpy.data.objects['Creature'], list(self.wings.values()), self.edges())
        self.w = np.zeros((len(self.v), len(self.names)))
        self.w[:self.count] = own
        for wing, on, b in zip(self.wings.values(), held, self.wing_bones.values()):
            wing.carry(self.v, self.w, b, on, self.count)
        np.put_along_axis(self.w, np.argsort(self.w, 1)[:, :-4], 0, 1)
        self.w /= self.w.sum(1, keepdims=True)
        trunk = [1, *self.wing_bones.values()]
        self.regions(trunk)
        for s, wing in self.wings.items():
            b = self.wing_bones[s]
            wing.share = self.w[:, b:b + len(wing.bones)].sum(1)
            wing.sample = np.flatnonzero(wing.share > 0.9)[::4]
        n = np.cross(self.v[self.f[:, 1]] - self.v[self.f[:, 0]], self.v[self.f[:, 2]] - self.v[self.f[:, 0]])
        normals = np.zeros_like(self.v)
        for k in range(3):
            np.add.at(normals, self.f[:, k], n)
        normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
        body = np.flatnonzero((np.arange(len(self.v)) < self.count) & (self.only([*trunk, *self.neck, *self.tail, *(b for f in self.leg_bones.values() for b in (f, f + 1))]) > 0.8))[::3]
        costs = []
        for wing, (ids, share) in zip(self.wings.values(), held):
            costs.append(wing.folds(self.v[ids], share, self.v[body], normals[body]))
        fold_alike(self.wings.values(), costs)

    def roots(self, p, d):
        """Both wings, where the ones that came with the mesh started and as long as those were."""
        spine = unit((self.hip - d['neck_joints'][-1]) * [0, 1, 1])
        trunk = p[~(d['LeftWing'] | d['RightWing'])]
        spots = []
        for s, sign in SIDES.items():
            tree = KDTree(int(d[s + 'Wing'].sum()))
            for i, x in enumerate(p[d[s + 'Wing']]):
                tree.insert(x, i)
            tree.balance()
            seam = trunk[[tree.find(x)[2] < 0.02 for x in trunk]] * [sign, 1, 1]
            along = seam @ spine
            low, high = np.percentile(along, [5, 95])
            spots.append(np.median(seam[along < low + 0.6 * (high - low)], 0))
        spot = np.mean(spots, 0) * [0.8, 1, 1]
        reach = [np.percentile(np.linalg.norm(p[d[s + 'Wing']] * [sign, 1, 1] - spot, axis=1), 99.5) for s, sign in SIDES.items()]
        print('wing root', spot.round(3), np.round(spots, 3).tolist(), 'long', np.round(reach, 3))
        return {s: Wing(spot * [sign, 1, 1], sign, float(np.mean(reach)), WINGS[self.kind]) for s, sign in SIDES.items()}

    def edges(self):
        """Where the skin of each wing ends at the body: from the shoulder down the flank."""
        spot = self.wings['Left'].shoulder
        ends = np.array([spot * [0.75, 1, 1], spot + 0.85 * (self.hip - spot)])
        ends[1, 0] = 0.6 * spot[0]
        return [ends * [sign, 1, 1] for sign in SIDES.values()]

    def pose(self, c, steps=None):
        # each beat lifts it
        _, high = beat(c['beat'], c['wing'], c['flap'])
        side, back, up = c['move']
        return super().pose(dict(c, move=(side, back, up - 0.0011 * c['flap'] * high)), steps)

    def bend(self, A, *how):
        # the skin around the shoulders goes along until the wings are placed
        A[list(self.wing_bones.values())] = A[1]
        super().bend(A, *how)

    def trailing(self, poses, loops=False):
        """Counts the beats of the wings, too."""
        return [dict(p, beat=i / BEAT[self.kind] % 1) for i, p in enumerate(super().trailing(lively(self, poses), loops))]

    def finish_pose(self, A, c):
        (up, back, twist, fold, bend), _ = beat(c['beat'], c['wing'], c['flap'])
        # a back that stood up straight lies level in the air, but an open wing stays as it was
        level = turn(-c['level'] * self.lean * (1 - fold) * (1 - c['limp']), 0, 0)
        for s, wing in self.wings.items():
            b = self.wing_bones[s]
            # one that is limp falls until it lies on the ground
            for more in np.arange(-70 * c['limp'], 90, 6):
                A[b:b + len(wing.bones)] = A[1] @ np.array(wing.pose(up + more, back, twist, fold, bend, level, c['limp']))
                low = self.skin(A, wing.sample)[:, 2].min()
                if c.get('hang') or fold > 0.6 or low > -0.01:
                    break
        skin = self.skin(A)
        if not c.get('hang'):
            for s, wing in self.wings.items():
                b = self.wing_bones[s]
                clear_floor(A[b:b + len(wing.bones)], skin, wing.share)
        return skin

def lively(rig, poses):
    """Every beat of the wings goes through the whole body: it rocks, the head stays calm, the tail pumps and the feet dangle, each a little later."""
    out = []
    for i, p in enumerate(poses):
        w, much = 2 * np.pi * i / BEAT[rig.kind], p['air'] * (1 - p['limp']) * p['flap'] / 40
        late = lambda by: much * np.sin(w - by)
        (pitch, *turns), (nod, aside), (chin, look), (up, left), (back, down, wide) = (p[k] for k in ('turn', 'neck', 'head', 'tail', 'leg'))
        out.append(dict(p, turn=(pitch + 4 * late(0.5), *turns), neck=(nod - 5 * late(0.8), aside), head=(chin + 3 * late(1.6), look), tail=(up + 8 * late(1.8), left),
            leg=(back + 0.08 * late(2.2), down + 0.06 * late(1.4), wide), kick=0.07 * much * np.sin(w / 2 + 0.6), toe=p['toe'] + 12 * late(2.8)))
    return out

def animate(rig):
    kind = rig.kind
    b = 2 * np.pi * np.arange(97) / 96
    # it looks around in short jerks
    look = keyed(dict(neck={0:(0,0),10:(0,0),14:(-4,14),34:(-4,14),38:(3,-10),56:(3,-10),60:(-2,4),80:(-2,4),84:(0,0),96:(0,0)}, head={0:(0,0),11:(0,0),14:(0,12),34:(2,10),37:(4,-12),56:(0,-10),59:(0,8),80:(0,6),84:(0,0),96:(0,0)}), REST, 97)
    calm = 1 if kind == 'bird' else 0.7
    idle = [dict(p, move=(0.012 * np.sin(x), 0, 0.006 * np.sin(2 * x)), turn=(1.6 * np.sin(2 * x), 1.5 * np.sin(x - 0.5), 1.5 * np.sin(x)), neck=calm * p['neck'], head=calm * p['head'], tail=(3 * np.sin(2 * x), 5 * np.sin(x)), jaw=0,
        wing=(8, 0, 0, 1 - 0.05 * max(np.sin(3 * x), 0) ** 6)) for p, x in zip(look, b)]
    def walking(t):
        w = 2 * np.pi * t
        # a bird holds its head still while its body moves on, then thrusts it forward
        saw = (2 * t + 0.1) % 1
        thrust = STRIDE[kind]['bob'] * (saw / 0.7 if saw < 0.7 else 1 - step((saw - 0.7) / 0.3))
        return dict(REST, move=(0.02 * np.sin(w), 0, 0.012 * np.cos(2 * w) - 0.015), turn=(1.5 * np.sin(2 * w), 4 * np.cos(w), 4 * np.sin(w)), neck=(14 * (0.5 - thrust), -4 * np.cos(w)), head=(-14 * (0.5 - thrust), 0),
            tail=(2 * np.sin(2 * w), 12 * np.cos(w)), wing=(8 + 2 * np.sin(2 * w), 0, 0, 0.98 - 0.02 * np.sin(2 * w)))
    clips = {'Idle': rig.clip(idle, True), 'Walk': rig.longest_stride(STRIDE[kind], walking)}
    for name, c in {**ACTIONS, **ONLY[kind]}.items():
        poses = keyed(c, {**REST, **c.get('still', {})}, c['end'] + 1)
        clips[name] = rig.clip(rig.reach_down(poses, 30) if name == 'Eat' else poses, name in LOOPS)
    return clips

LOOPS = ('Idle', 'Walk', 'Eat', 'Hover', 'Fly', 'Glide', 'Hang')

def main(folder, kind):
    bpy.ops.wm.open_mainfile(filepath=str(folder / 'mouth.blend'))
    rig = Flyer(folder, kind)
    # the skin of a wing is meant to stretch
    rig.write(folder, animate(rig), LOOPS, (rig.f < rig.count).all(1))
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / 'mouth.blend'))

if __name__ == '__main__':
    folder, kind = sys.argv[sys.argv.index('--') + 1:]
    try:
        main(Path(folder), kind)
    except Reject as reason:
        (Path(folder) / 'reject.txt').write_text(str(reason))
