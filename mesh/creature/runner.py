"""Give a raptor, tyrannosaur or ostrich that stride.py stood on its feet a rig and its clips: blender -b -P runner.py -- folder raptor|rex|ostrich.
Writes rigged.npz, one file per clip (M: joint matrices, P: skin, per frame) and clips.json.
Units: degrees, and lengths of one leg. The creature faces -Y, so its left is +X."""
import bpy, sys, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from biped import Biped, SIDES
from reptile import about, keyed, turn
from weights import step

# turn: (pitch, yaw, roll) of the hips, pitch + is nose down; chest, neck, head: (pitch, yaw); tail: (up, left).
# arm: (forward, out, elbow, wrist). Left, Right: where that foot is, as (out, back, up, toes down). air, leg, toe, limp: as in flyer.py.
REST = dict(move=(0.0, 0, 0), turn=(0.0, 0, 0), chest=(0.0, 0), neck=(0.0, 0), head=(0.0, 0), jaw=0.0, tail=(0.0, 0), arm=(0.0, 0, 0, 0), air=0.0, leg=(0.1, 0.75, 0), toe=30.0, kick=0.0, level=0.0, limp=0.0,
    Left=(0.0, 0, 0, 0), Right=(0.0, 0, 0, 0))
GAITS = {
 'raptor': {'Walk': dict(frames=26, duty=.62, reach=.80, lift=.22, tuck=55, bob=.022, sway=.035, swing=6, crouch=.03, head=.35),
            'Run': dict(frames=14, duty=.36, reach=.80, lift=.36, tuck=85, bob=-.05, sway=.012, swing=8, crouch=.07, head=.2)},
 'rex': {'Walk': dict(frames=36, duty=.64, reach=.78, lift=.18, tuck=50, bob=.028, sway=.06, swing=6, crouch=.03, head=.5),
         'Run': dict(frames=20, duty=.44, reach=.85, lift=.26, tuck=70, bob=-.045, sway=.03, swing=8, crouch=.06, head=.5)},
 'ostrich': {'Walk': dict(frames=28, duty=.62, reach=.72, lift=.26, tuck=60, bob=.018, sway=.03, swing=5, crouch=.02, head=1),
             'Run': dict(frames=14, duty=.34, reach=.85, lift=.42, tuck=90, bob=-.05, sway=.012, swing=6, crouch=.05, head=.6)},
}
DEATH = dict(end=60, move={0:(0,0,0),5:(-.04,.08,.02),14:(.10,.02,-.22),23:(.32,0,-.72),27:(.34,0,-.66),32:(.35,0,-.72),60:(.35,0,-.72)}, turn={0:(0,0,0),5:(-12,-8,-8),14:(8,6,18),23:(2,10,84),27:(0,10,78),32:(0,10,84),60:(0,10,84)}, chest={0:(0,0),5:(-12,-8),14:(8,8),24:(0,6),60:(4,8)},
  neck={0:(0,0),5:(-26,-18),14:(16,10),23:(-14,34),28:(-10,20),34:(-12,34),60:(-10,34)}, head={0:(0,0),5:(-14,-10),23:(-6,10),30:(-4,0),60:(-2,0)}, jaw={0:0,5:32,14:14,24:26,36:12,60:13}, tail={0:(0,0),5:(20,18),14:(-10,-20),24:(6,40),30:(2,24),40:(0,40),60:(0,40)},
  arm={0:(0,0,0,0),5:(40,20,-20,0),20:(10,14,20,0),34:(-10,4,10,10),60:(-10,4,10,10)}, air={0:0,14:0,23:1,60:1}, leg={0:(.1,.75,0),18:(-.05,.75,0),24:(-.25,.62,.04),34:(-.12,.70,.0),60:(-.10,.72,0)}, toe={0:0,14:0,24:20,36:42,60:44}, kick={0:0,16:0,24:.16,60:.12},
  Right={0:(0,0,0,0),7:(0,0,0,0),14:(-.22,.05,.10,20),60:(-.22,.05,.10,20)})
ACTIONS = {
 'Eat': dict(end=72, move={0:(0,0,0),14:(0,.06,-.10),60:(0,.06,-.10),72:(0,0,0)}, turn={0:(0,0,0),14:(22,0,0),60:(22,0,0),72:(0,0,0)}, chest={0:(0,0),14:(16,0),24:(16,5),36:(18,-5),60:(16,0),72:(0,0)}, neck={0:(0,0),14:(30,0),20:(40,4),26:(28,4),32:(40,0),38:(28,-5),44:(40,-6),50:(22,-6),58:(30,0),72:(0,0)},
  head={0:(0,0),14:(8,0),20:(16,8),26:(0,-8),32:(16,0),38:(0,10),44:(16,-8),50:(-8,6),60:(6,0),72:(0,0)}, jaw={0:0,16:0,19:22,22:2,30:20,33:2,42:20,45:2,50:12,53:0,56:10,59:0,72:0}, tail={0:(0,0),16:(10,0),30:(12,10),46:(12,-10),60:(10,0),72:(0,0)}, arm={0:(0,0,0,0),14:(-10,2,16,0),60:(-10,2,16,0),72:(0,0,0,0)}),
 'Bite': dict(end=28, move={0:(0,0,0),7:(0,.12,-.05),12:(0,-.24,-.05),15:(0,-.22,-.05),28:(0,0,0)}, turn={0:(0,0,0),7:(-8,0,0),12:(8,0,0),15:(7,0,0),28:(0,0,0)}, chest={0:(0,0),7:(-10,0),12:(12,0),15:(10,4),28:(0,0)}, neck={0:(0,0),7:(-24,0),12:(20,0),15:(18,10),19:(18,-10),28:(0,0)},
  head={0:(0,0),7:(2,0),11:(-16,0),15:(4,12),19:(4,-12),28:(0,0)}, jaw={0:0,6:12,11:42,13:2,19:2,28:0}, tail={0:(0,0),7:(-8,0),13:(14,0),28:(0,0)}, arm={0:(0,0,0,0),7:(-14,4,20,0),12:(24,8,-10,0),20:(6,2,6,0),28:(0,0,0,0)}),
 'Threat': dict(end=72, move={0:(0,0,0),12:(0,.05,-.04),22:(0,-.05,-.02),54:(0,-.05,-.02),72:(0,0,0)}, turn={0:(0,0,0),12:(6,0,0),22:(-10,0,0),38:(-8,4,2),50:(-10,-3,-2),72:(0,0,0)}, chest={0:(0,0),12:(10,0),22:(-12,0),38:(-10,6),50:(-12,-6),72:(0,0)}, neck={0:(0,0),12:(20,0),22:(-6,0),38:(-2,10),50:(-6,-10),58:(0,0),72:(0,0)},
  head={0:(0,0),12:(10,0),22:(-10,0),30:(-6,5),38:(-10,8),46:(-6,-5),52:(-10,-8),60:(0,0),72:(0,0)}, jaw={0:0,14:4,22:40,28:36,34:42,40:36,46:42,54:30,60:2,72:0}, tail={0:(0,0),12:(10,0),22:(-8,0),34:(4,18),48:(4,-18),60:(0,6),72:(0,0)}, arm={0:(0,0,0,0),12:(-20,0,20,0),22:(34,24,-24,-14),36:(28,20,-14,6),50:(34,24,-24,-14),72:(0,0,0,0)}),
 'Hit': dict(end=20, move={0:(0,0,0),3:(.05,.15,-.07),9:(.02,.07,-.03),20:(0,0,0)}, turn={0:(0,0,0),3:(-6,-10,8),9:(3,4,-2),20:(0,0,0)}, chest={0:(0,0),3:(-10,-12),9:(5,5),20:(0,0)}, neck={0:(0,0),4:(-22,-18),10:(8,8),20:(0,0)}, head={0:(0,0),4:(-10,-14),10:(4,4),20:(0,0)}, jaw={0:0,3:28,10:6,20:0}, tail={0:(0,0),4:(14,-22),11:(-4,12),20:(0,0)}, arm={0:(0,0,0,0),4:(30,20,-20,0),12:(-6,0,8,0),20:(0,0,0,0)}),
 'Death': DEATH,
}
# a foot that strikes forward while the body leans back over the other one
KICK = dict(end=32, move={0:(0,0,0),6:(.10,.03,-.05),14:(.12,.02,.0),19:(.12,.04,-.02),32:(0,0,0)}, turn={0:(0,0,0),6:(4,4,5),13:(-20,-4,7),17:(-16,-6,6),32:(0,0,0)}, chest={0:(0,0),13:(-4,4),32:(0,0)}, neck={0:(0,0),6:(6,0),13:(10,4),32:(0,0)}, head={0:(0,0),13:(8,0),32:(0,0)}, jaw={0:0,8:4,13:26,20:6,32:0}, tail={0:(0,0),6:(-4,-6),13:(-10,10),20:(4,4),32:(0,0)},
  arm={0:(0,0,0,0),6:(-10,6,14,0),13:(30,26,-10,0),22:(4,6,6,0),32:(0,0,0,0)}, Right={0:(0,0,0,0),3:(0,.08,.04,20),8:(-.05,-.02,.48,30),13:(-.05,-.78,.66,-35),16:(-.05,-.80,.54,-10),22:(-.02,-.30,.22,10),28:(0,0,0,0),32:(0,0,0,0)})
TAIL_WHIP = dict(end=36, turn={0:(0,0,0),11:(3,14,0),17:(2,-22,0),22:(2,-18,0),36:(0,0,0)}, chest={0:(0,0),11:(0,8),17:(0,-14),36:(0,0)}, neck={0:(0,0),11:(-6,-12),17:(-4,22),36:(0,0)}, head={0:(0,0),17:(0,14),36:(0,0)}, jaw={0:0,14:18,24:0,36:0}, tail={0:(0,0),11:(6,-55),16:(8,45),19:(8,95),24:(6,45),36:(0,0)}, arm={0:(0,0,0,0),12:(-10,4,10,0),18:(10,16,0,0),36:(0,0,0,0)})
ONLY = {
 'raptor': {
  'Kick': KICK, 'TailWhip': TAIL_WHIP,
  'Pounce': dict(end=44, move={0:(0,0,0),9:(0,.16,-.26),13:(0,-.05,.12),20:(0,-.35,.62),27:(0,-.28,.10),30:(0,-.22,-.24),44:(0,0,0)}, turn={0:(0,0,0),9:(8,0,0),14:(-22,0,0),20:(-26,0,0),28:(2,0,0),31:(8,0,0),44:(0,0,0)}, chest={0:(0,0),9:(8,0),16:(-10,0),28:(10,0),44:(0,0)}, neck={0:(0,0),9:(-18,0),16:(8,0),22:(16,0),30:(18,0),44:(0,0)}, head={0:(0,0),9:(4,0),18:(4,0),44:(0,0)},
   jaw={0:0,10:4,16:34,26:30,32:6,44:0}, tail={0:(0,0),9:(14,0),17:(-22,0),30:(16,0),44:(0,0)}, arm={0:(0,0,0,0),9:(-24,4,26,0),16:(58,26,-30,-20),25:(50,16,-20,14),32:(6,2,10,0),44:(0,0,0,0)}, air={0:0,11:0,14:1,25:1,28:0,44:0}, leg={0:(.1,.75,0),13:(.25,.95,0),19:(-.55,.60,.05),24:(-.50,.72,.03),28:(0,.85,0),44:(0,.85,0)}, toe={0:0,13:55,18:-30,23:20,28:0,44:0}),
 },
 'rex': {
  'TailWhip': TAIL_WHIP,
  'Stomp': dict(end=44, move={0:(0,0,0),10:(.16,.04,.0),18:(.17,.03,.02),22:(.02,-.08,-.10),27:(0,-.05,-.05),44:(0,0,0)}, turn={0:(0,0,0),10:(-8,3,7),18:(-12,4,9),22:(7,-2,-3),28:(2,0,0),44:(0,0,0)}, chest={0:(0,0),18:(-8,0),22:(10,0),30:(0,0),44:(0,0)}, neck={0:(0,0),10:(-6,0),18:(-10,-6),22:(16,0),44:(0,0)}, head={0:(0,0),18:(14,-8),23:(4,0),44:(0,0)}, jaw={0:0,16:6,22:30,30:14,44:0},
   tail={0:(0,0),18:(10,8),23:(-12,0),30:(6,0),44:(0,0)}, arm={0:(0,0,0,0),18:(20,10,0,0),23:(-14,0,14,0),44:(0,0,0,0)}, Right={0:(0,0,0,0),4:(0,.03,.03,10),12:(-.02,-.10,.42,20),18:(0,-.30,.48,-12),22:(0,-.24,0,0),34:(0,-.24,0,0),37:(0,-.10,.07,10),41:(0,0,0,0),44:(0,0,0,0)}),
 },
 'ostrich': {'Kick': KICK},
}
LOOPS = ('Idle', 'Walk', 'Run', 'Eat')

class Runner(Biped):

    def __init__(self, folder):
        super().__init__(folder)
        self.long = np.mean([self.leg_long(j) for j in self.legs.values()])
        self.skeleton(self.hip * [0, 1, 1], chest=True)
        self.arms = {s: self.limb(s, ('UpperArm', 'LowerArm', 'Hand'), self.chest, self.parts[s + 'Arm']) for s in SIDES if s + 'Arm' in self.parts}
        self.bind = np.array(self.binds)
        self.weigh()
        self.regions([1, self.chest])

    def bend(self, A, c, *lifts):
        super().bend(A, c, *lifts)
        forward, out, elbow, wrist = c['arm']
        for s, b in self.arms.items():
            hold = A[self.chest]
            for k, R in enumerate((turn(-forward, 0, -SIDES[s] * out), turn(-elbow, 0, 0), turn(-wrist, 0, 0))):
                hold = A[b + k] = hold @ about(self.bind[b + k, :3, 3], R)

def gait(G, t):
    """What the rest of the body does while the feet walk: the left one touches down at t = 0."""
    w, mid = 2 * np.pi * t, 2 * np.pi * (t - G['duty'] / 2)
    twice, turns, late = np.cos(2 * mid), np.cos(w), np.cos(w - 0.9)
    # a bird holds its head still while its body moves on, then thrusts it forward
    saw = (2 * t + 0.1) % 1
    thrust = 0.5 - (saw / 0.7 if saw < 0.7 else 1 - step((saw - 0.7) / 0.3))
    fast = G['duty'] < 0.5
    nod = 2.5 * np.sin(2 * mid - 0.6) * (1.6 if fast else 1)
    bird = G['head'] * 10 * thrust
    return dict(REST, move=(G['sway'] * np.cos(mid), 0, G['bob'] * twice - G['crouch']), turn=((5 if fast else 0) + nod, -G['swing'] * turns, 40 * G['sway'] * np.cos(mid)), chest=(-0.7 * nod, 0.9 * G['swing'] * late),
        neck=((-4 if fast else 0) + bird - 0.5 * nod, 0.5 * G['swing'] * turns), head=(-bird, -0.3 * G['swing'] * late), tail=(3 * np.sin(2 * mid - 1.2), 3 * G['swing'] * np.cos(w - 0.6)),
        arm=((-8 if fast else 0) + 5 * np.sin(2 * mid), 2, (18 if fast else 4) + 6 * np.sin(2 * mid - 0.8), 5 * np.sin(2 * mid - 1.6)))

def lie_down(rig, poses):
    """A body on its side lets its neck and its tail sink sideways until they lie on the ground."""
    last = lambda k, key: rig.pose(rig.trailing([dict(p, **{key: (p[key][0], k * p[key][1])}) for p in poses])[-1])[0]
    for key, ids in (('neck', rig.front), ('tail', rig.rear[-1] if rig.tail else [])):
        if len(ids):
            k = next((k for k in np.arange(0, 2.6, 0.2) if rig.skin(last(k, key), ids)[:, 2].min() < 0.02), 1)
            poses = [dict(p, **{key: (p[key][0], k * p[key][1])}) for p in poses]
    return poses

def animate(rig, kind):
    b = 2 * np.pi * np.arange(97) / 96
    look = keyed(dict(neck={0:(0,0),12:(0,0),18:(-6,16),38:(-6,14),46:(4,-14),62:(4,-14),70:(8,4),82:(8,4),90:(0,0),96:(0,0)}, head={0:(0,0),12:(0,0),17:(0,16),30:(-4,10),38:(4,14),44:(4,-16),54:(-6,-10),62:(0,-14),69:(6,8),82:(4,4),90:(0,0),96:(0,0)}, jaw={0:0,66:0,72:7,78:2,82:6,88:0,96:0}), REST, 97)
    idle = [dict(p, move=(0.03 * np.sin(x), 0, 0.012 * np.sin(2 * x) - 0.015), turn=(1.2 * np.sin(2 * x), 1.5 * np.sin(x - 0.5), 1.8 * np.sin(x)), chest=(-1.8 * np.sin(2 * x - 0.5), 0.25 * p['neck'][1]), tail=(3 * np.sin(2 * x), 11 * np.sin(x - 0.4)),
        arm=(3 * np.sin(2 * x), 0, 7 * np.sin(2 * x - 0.6), 9 * np.sin(3 * x))) for p, x in zip(look, b)]
    clips = {'Idle': rig.clip(idle, True)}
    for name, G in GAITS[kind].items():
        clips[name] = rig.longest_stride(G, lambda t: gait(G, t))
    for name, c in {**ACTIONS, **ONLY[kind]}.items():
        poses = keyed(c, REST, c['end'] + 1)
        if name == 'Eat':
            poses = rig.reach_down(poses, 32)
        elif name == 'Death':
            poses = lie_down(rig, poses)
        clips[name] = rig.clip(poses, name in LOOPS)
    return clips

if __name__ == '__main__':
    folder, kind = sys.argv[sys.argv.index('--') + 1:]
    folder = Path(folder)
    bpy.ops.wm.open_mainfile(filepath=str(folder / 'mouth.blend'))
    rig = Runner(folder)
    rig.write(folder, animate(rig, kind), LOOPS, slice(None))
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / 'mouth.blend'))
