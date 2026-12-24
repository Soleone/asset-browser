"""Rig and animate a straightened snake or lizard, or the snake half of a naga: blender -b -P reptile.py -- folder snake|lizard|naga.
Both have a spine that bends anywhere from skull to tail tip; a lizard also has four legs that reach out to the side.
Writes rigged.npz, one file per clip (M: joint matrices, P: skin, per frame) and clips.json.
Units: degrees, and body lengths for distances. The creature faces -Y, so its left is +X."""
import sys, json, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from fit import surface_points
from plant import strain
from straighten import carried, flood, limbs, trunk
from walk import curve, tip
from weights import along as bone_shares, step
FPS = 24
LEGS = ('FL', 'FR', 'HL', 'HR')
unit = lambda v: v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)

class Spine:
    """The body as a row of stiff segments, skull first."""

    def __init__(self, d, joints, pivot, steep):
        # whether its front can stand up, past the point where which side is up turns over
        self.steep = steep
        self.y = np.r_[d['y'][0], joints]
        self.length = d['y'][-1] - d['y'][0]
        self.mid = np.interp(self.y, d['y'], d['mid'])
        self.pivot = pivot
        # fine steps along the body, as shares of its length behind the snout
        self.s = np.linspace(0, 1, 401)
        self.at = (self.y - d['y'][0]) / self.length
        self.rest = np.c_[0 * self.y, self.y, self.mid]
        self.straight = self.turned(self.rest, np.zeros(len(joints)))

    def turned(self, joints, roll):
        way = unit(np.diff(joints, axis=0))
        side = unit(np.cross(way, carried(way) if self.steep else [0, 0, 1.0]))
        up = np.cross(side, way)
        c, s = (np.cos(np.radians(roll))[:, None], np.sin(np.radians(roll))[:, None])
        return np.stack([c * side - s * up, way, s * side + c * up], -1)

    def joints(self, theta, phi, anchor):
        """Where the joints are when the body heads theta to its left and rises phi, by the share of its length; anchor keeps its place."""
        t, p = np.radians([theta(self.s), phi(self.s)])
        way = np.c_[np.sin(t) * np.cos(p), np.cos(t) * np.cos(p), -np.sin(p)] * self.length
        c = np.r_[np.zeros((1, 3)), np.cumsum((way[1:] + way[:-1]) / 2 / 400, 0)]
        c -= [np.interp(anchor, self.s, x) for x in c.T]
        out = np.stack([np.interp(self.at, self.s, x) for x in c.T], 1)
        out[:, 1] += (anchor - 0.5) * self.length
        out[:, 2] += self.mid
        return out

    def moved(self, joints, roll=None):
        """What each segment does to the skin it carries."""
        n = len(joints) - 1
        R = self.turned(joints, np.zeros(n) if roll is None else roll) @ self.straight.transpose(0, 2, 1)
        X = np.tile(np.eye(4), (n, 1, 1))
        X[:, :3, :3] = R
        was, now = ((x[1:] + x[:-1]) / 2 for x in (self.rest, joints))
        # the skull turns about the neck
        was[0], now[0] = (self.rest[1], joints[1])
        X[:, :3, 3] = now - np.einsum('nab,nb->na', R, was)
        return X

def find_legs(v, f, d):
    """Shoulder, elbow, wrist and toe tip of each leg, and how thick the leg is there. Left is +X."""
    p = surface_points(v, f, 60000)
    wide = trunk(p, d['y'], d['half'], d['belly'])
    legs = {}
    for name, leg in zip(('FL', 'HL', 'FR', 'HR'), limbs(p, wide), strict=True):
        q = p[leg]
        feet = q[q[:, 2] < 0.03]
        toe = feet[np.argmin(feet[:, 1])]
        # from the toes up the leg, through its middle
        cells, inv = np.unique(np.floor(q / 0.014).astype(int), axis=0, return_inverse=True)
        d_ = flood(cells, int(abs(cells - np.floor(toe / 0.014)).sum(1).argmin()))[inv.ravel()]
        reach = np.percentile(d_[np.isfinite(d_)], 99)
        line = np.array([toe, *(q[(d_ >= a) & (d_ < a + 2)].mean(0) for a in np.arange(1, reach - 1, 2))])[::-1]
        inside = np.interp(line[0, 1], d['y'], d['half'])
        u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
        at = lambda k: np.array([np.interp(k * u[-1], u, c) for c in line.T])
        low = next((x for x in np.linspace(0.4, 0.9, 50) if at(x)[2] < 0.3 * line[0, 2]), 0.8)
        wrist = at(low)
        # the elbow is where the leg is farthest from a straight line
        way = unit(wrist - line[0])
        ks = np.linspace(0.15, low - 0.12, 40)
        elbow = at(ks[int(np.argmax([np.linalg.norm(np.cross(at(k) - line[0], way)) for k in ks]))])
        shoulder = np.array([np.sign(line[0, 0]) * 0.55 * inside, line[0, 1], line[0, 2]])
        near = lambda c: np.median(np.sort(np.linalg.norm(q - c, axis=1))[:len(q) // 20])
        legs[name] = (np.array([shoulder, elbow, wrist, toe]), np.array([near(line[0]), near(elbow), near(wrist), near(wrist)]))
    return legs

def bend_leg(rest, hip, wrist):
    """Turns for the upper and lower leg that bring the wrist there, bending the way the leg bends at rest."""
    A, B, C = rest[:3]
    l1, l2 = (np.linalg.norm(B - A), np.linalg.norm(C - B))
    r = wrist - hip
    want = np.linalg.norm(r)
    d = np.clip(want, abs(l1 - l2) * 1.01, 0.998 * (l1 + l2))
    n0, n = (unit(C - A), unit(r))
    # the smallest turn from the old direction of the leg to the new one takes the elbow along
    x = np.cross(n0, n)
    K = np.array([[0, -x[2], x[1]], [x[2], 0, -x[0]], [-x[1], x[0], 0]])
    T = np.eye(3) + K + K @ K / (1 + n0 @ n)
    out = T @ (B - A)
    out = unit(out - n * (out @ n))
    x = (l1 ** 2 - l2 ** 2 + d ** 2) / (2 * d)
    E = hip + n * x + out * np.sqrt(max(l1 ** 2 - x ** 2, 0))
    W = hip + n * d
    side0, side = (np.cross(n0, unit(B - A - n0 * ((B - A) @ n0))), np.cross(n, out))
    frame = lambda u, s: np.stack([u, s, np.cross(u, s)], -1)
    return ([frame(unit(b - a), side) @ frame(unit(b0 - a0), side0).T for a, b, a0, b0 in ((hip, E, A, B), (E, W, B, C))],
        E, W, max(want - d, 0))

# channel -> {frame: value}, over the idle pose. wave: how curvy the snake lies; front: how straight its front half is;
# coil: how tight the neck is folded, ready to strike; rise: how steeply the front third stands up;
# head: pitch (+ is down) and yaw (+ is to its left); lean: sway of the raised part; roll: how far it has turned on its back.
SNAKE = {
 'Strike': dict(end=34, coil={0:0,10:62,13:66,16:-6,19:0,34:0}, front={0:0,10:0,13:0,16:1,19:.95,34:0}, rise={0:14,10:34,13:36,16:9,19:10,34:14},
  head={0:(0,0),10:(-6,0),13:(-14,0),16:(-10,0),19:(6,0),34:(0,0)}, jaw={0:0,11:4,14:46,16:52,18:6,34:0}),
 'Rear': dict(end=72, coil={0:0,14:10,58:10,72:0}, front={0:0,14:.7,58:.7,72:0}, rise={0:14,14:66,20:70,52:70,58:62,72:14},
  head={0:(0,0),14:(6,0),24:(4,10),36:(4,-10),48:(4,8),58:(4,0),72:(0,0)}, lean={0:0,14:0,24:16,36:-16,48:14,60:0,72:0}, jaw={0:0,16:0,22:20,30:14,40:22,54:8,62:0,72:0}),
 'Hit': dict(end=20, coil={0:0,4:46,9:26,20:0}, rise={0:14,4:30,20:14}, head={0:(0,0),3:(-18,26),8:(6,-8),20:(0,0)}, jaw={0:0,3:26,10:8,20:0}),
 'Eat': dict(end=72, front={0:0,12:.4,60:.4,72:0}, rise={0:14,12:3,60:3,72:14}, coil={0:0,18:0,26:16,34:0,42:16,50:0,72:0},
  head={0:(0,0),12:(10,0),20:(4,9),28:(8,-9),36:(4,9),44:(8,-9),52:(4,6),60:(8,0),72:(0,0)}, jaw={0:0,10:0,16:38,22:14,28:36,34:14,40:36,46:14,52:32,60:0,72:0}),
 'Death': dict(end=60, wave={0:1,8:1.35,16:.8,24:1.25,32:.9,44:.8,60:.8}, turn={0:0,8:.25,16:-.2,24:.15,34:0,60:0}, coil={0:0,6:44,14:-34,22:26,32:0,60:0}, rise={0:14,6:30,14:8,22:14,32:0,60:0},
  head={0:(0,0),6:(-20,20),14:(10,-24),22:(-8,12),34:(0,0),60:(0,0)}, roll={0:0,18:0,38:172,42:180,60:180}, jaw={0:0,6:34,16:10,24:30,40:16,60:18}),
}
# How the raised front of a naga helps while the human half attacks. human.py moves the rest. turn: how far it heads to its left.
NAGA = {
 'Slash': dict(end=36, rise={0:84,9:98,13:62,18:64,36:84}, turn={0:0,9:-10,13:12,18:10,36:0}, lean={0:0,9:-6,13:5,36:0}),
 'Thrust': dict(end=32, rise={0:84,9:102,13:52,17:55,32:84}, turn={0:0,9:-6,13:4,32:0}),
 'Shoot': dict(end=56, rise={0:84,14:90,41:91,44:95,56:84}),
 'Throw': dict(end=36, rise={0:84,11:104,15:58,19:60,36:84}, turn={0:0,11:-8,15:8,36:0}),
 'Cast': dict(end=52, rise={0:84,14:94,24:99,29:66,38:69,52:84}),
 'Threat': dict(end=60, rise={0:84,8:74,16:98,44:97,60:84}, lean={0:0,16:0,24:10,34:-10,44:6,60:0}, wave={0:1,16:1.15,44:1.15,60:1}),
 'Hit': dict(end=18, rise={0:84,3:102,9:80,18:84}, turn={0:0,3:16,9:-3,18:0}, lean={0:0,3:8,9:-2,18:0}),
 'Death': dict(end=54, rise={0:84,5:100,12:92,22:24,27:0,54:0}, lean={0:0,5:-6,12:8,24:0,54:0}, turn={0:0,12:8,24:16,54:16}, wave={0:1,8:1.2,20:.85,30:1.05,40:.9,54:.9}),
}
# move: (side, back, up); turn: (pitch, yaw, roll) of the whole body, pitch + is nose down; bend: how far the trunk curves
# to its left; tail: (up, left), growing towards its tip; loose: how far the legs have let go of the ground.
LIZARD = {
 'Bite': dict(end=26, move={0:(0,0,0),7:(0,.035,-.012),11:(0,-.06,-.008),15:(0,-.05,-.008),26:(0,0,0)}, neck={0:(0,0),7:(-16,0),11:(6,0),15:(4,12),19:(4,-12),26:(0,0)},
  head={0:(0,0),7:(-6,0),10:(-14,0),12:(6,0),15:(2,14),19:(2,-14),26:(0,0)}, jaw={0:0,6:16,10:36,12:3,15:7,19:3,26:0}, tail={0:(0,0),7:(6,14),12:(2,-18),26:(0,0)}),
 'TailWhip': dict(end=30, turn={0:(0,0,0),9:(0,10,0),14:(0,-14,0),18:(0,-10,0),30:(0,0,0)}, bend={0:0,9:-26,14:34,18:26,30:0}, neck={0:(0,0),9:(-4,-14),14:(-4,20),30:(0,0)},
  head={0:(0,0),9:(0,-10),14:(0,16),30:(0,0)}, tail={0:(0,0),9:(5,-75),13:(7,40),16:(5,105),20:(4,60),30:(0,0)}, jaw={0:0,12:12,22:0,30:0}),
 'Threat': dict(end=60, move={0:(0,0,0),9:(0,0,.035),18:(0,0,-.03),26:(0,0,.035),34:(0,0,-.03),42:(0,0,.03),60:(0,0,0)}, turn={0:(0,0,0),9:(-7,0,0),18:(-3,0,0),26:(-8,0,0),34:(-3,0,0),42:(-7,0,0),60:(0,0,0)},
  neck={0:(0,0),9:(-16,0),46:(-16,0),60:(0,0)}, head={0:(0,0),9:(4,0),46:(2,0),60:(0,0)}, jaw={0:0,8:0,14:34,44:36,54:4,60:0}, tail={0:(0,0),12:(14,30),24:(14,-30),36:(14,30),48:(8,-10),60:(0,0)}),
 'Eat': dict(end=72, move={0:(0,0,0),12:(0,-.01,-.012),60:(0,-.01,-.012),72:(0,0,0)}, turn={0:(0,0,0),12:(5,0,0),60:(5,0,0),72:(0,0,0)}, neck={0:(0,0),12:(20,0),24:(17,8),38:(20,-8),52:(17,5),60:(20,0),72:(0,0)},
  head={0:(0,0),12:(8,0),20:(-14,0),26:(8,6),38:(-14,0),44:(8,-6),60:(6,0),72:(0,0)}, jaw={0:0,12:0,16:24,21:2,26:18,30:2,36:24,40:2,46:18,50:2,56:12,60:0,72:0}, tail={0:(0,0),20:(0,16),40:(0,-16),60:(0,10),72:(0,0)}),
 'Hit': dict(end=18, move={0:(0,0,0),3:(.02,.045,-.02),18:(0,0,0)}, turn={0:(0,0,0),3:(-4,-10,6),18:(0,0,0)}, bend={0:0,3:26,9:-8,18:0}, neck={0:(0,0),3:(-14,22),9:(4,-6),18:(0,0)}, jaw={0:0,3:26,10:6,18:0}, tail={0:(0,0),4:(12,-50),11:(4,20),18:(0,0)}),
 'Death': dict(end=48, move={0:(0,0,0),5:(0,.02,.02),13:(.05,0,.05),22:(.09,0,-.02),48:(.09,0,-.02)}, turn={0:(0,0,0),5:(-6,-6,-10),13:(0,0,-95),21:(0,0,-186),26:(0,0,-176),31:(0,0,-180),48:(0,0,-180)},
  bend={0:0,5:-24,14:26,24:-14,34:10,48:10}, neck={0:(0,0),5:(-18,16),22:(0,-14),34:(0,8),48:(0,8)}, jaw={0:0,5:32,22:16,48:18}, tail={0:(0,0),6:(16,60),16:(0,-70),26:(0,50),36:(0,-24),48:(0,-20)}, loose={0:0,7:0,14:1,48:1}),
}
GAITS = {'Walk': dict(frames=26, reach=.105, duty=.64, lift=.045, bend=17, wag=26), 'Run': dict(frames=12, reach=.15, duty=.42, lift=.06, bend=26, wag=34)}

class Rig:

    def __init__(self, folder, kind):
        d = np.load(folder / 'spine.npz')
        if kind == 'naga':
            # it has no head of its own
            mesh = dict(np.load(folder / 'shape.npz'), hinge=d['head'], jaw=0)
            self.raised = float(d['raised'])
        else:
            mesh = np.load(folder / 'mouth.npz')
        self.v, self.f = (mesh['v'].astype(float), mesh['f'])
        self.kind = kind
        neck, end = (d['head'][1], d['y'][-1])
        self.legs = {}
        if kind != 'lizard':
            joints = np.linspace(neck, end, 25)
            pivot = 10
            names = ['Head' if kind == 'snake' else 'Body00', *(f'Body{i + 1:02d}' for i in range(24))]
        else:
            self.legs = find_legs(mesh['closed_v'], mesh['closed_f'], d)
            front, hind = (np.mean([self.legs[n][0][0, 1] for n in LEGS if n[0] == end_]) for end_ in 'FH')
            joints = np.r_[neck, np.linspace(front, hind, 5), np.linspace(hind, end, 10)[1:]]
            pivot = 5
            names = ['Head', 'Neck', 'Spine04', 'Spine03', 'Spine02', 'Spine01', *(f'Tail{i + 1:02d}' for i in range(9))]
        self.spine = Spine(d, joints, pivot, kind == 'naga')
        n = len(names)
        # segments in front of the pivot hang from the one behind them, the others from the one in front
        self.names = ['Root', *names, 'Jaw']
        self.par = [-1, *(i + 2 if i < pivot + 1 else 0 if i == pivot + 1 else i for i in range(n)), 1]
        r = self.spine.rest
        bind = np.tile(np.eye(4), (n + 2, 1, 1))
        for i in range(n):
            ahead = i < pivot + 1
            bind[i + 1, :3, 3] = r[i + 1] if ahead else r[i]
            if ahead:
                bind[i + 1, :3, :3] = np.diag([-1.0, -1, 1])
        bind[-1, :3, :3] = np.diag([-1.0, -1, 1])
        bind[-1, :3, 3] = mesh['hinge']
        self.jaw = n + 1
        self.count = n
        self.bones = {}
        for name, (j, _) in self.legs.items():
            s = {'L': 'Left', 'R': 'Right'}[name[1]]
            self.bones[name] = len(self.names)
            parts = ('UpperArm', 'ForeArm', 'Hand') if name[0] == 'F' else ('Thigh', 'Shin', 'Foot')
            hold = self.names.index('Spine04' if name[0] == 'F' else 'Spine01')
            for k, part in enumerate(parts):
                self.par.append(hold if k == 0 else len(self.names) - 1)
                self.names.append(s + part)
                m = np.eye(4)
                y = unit(j[k + 1] - j[k])
                x = unit(np.cross(y, [0, 0, 1.0]))
                m[:3, :3] = np.stack([x, y, np.cross(x, y)], -1)
                m[:3, 3] = j[k]
                bind = np.concatenate([bind, m[None]])
        self.bind = bind
        self.weigh(mesh['jaw'], d)
        self.foot = {name: self.v[self.w[:, b + 2] > 0.5] for name, b in self.bones.items()}

    def weigh(self, jaw, d):
        v, y = (self.v, self.spine.y)
        w = np.zeros((len(v), len(self.names)))
        # each joint bends the skin half a segment to both sides
        size = np.diff(y)
        size[0] = size[1]
        behind = [np.ones(len(v))]
        for i in range(1, len(y) - 1):
            r = 0.55 * min(size[i - 1], size[i])
            behind.append(step((v[:, 1] - y[i] + r) / (2 * r)))
        behind = np.minimum.accumulate(np.array(behind + [np.zeros(len(v))]), 0)
        w[:, 1:self.count + 1] = (behind[:-1] - behind[1:]).T
        w[:, self.jaw] = w[:, 1] * jaw
        w[:, 1] *= 1 - jaw
        half = np.interp(v[:, 1], d['y'], d['half'])
        under = trunk(v, d['y'], d['half'], d['belly']) < half
        wide = np.maximum(half, 0.004)
        lines = {}
        for name, (j, _) in self.legs.items():
            line = np.inf * np.ones(len(v))
            for a, b in zip(j, j[1:]):
                h = np.clip((v - a) @ (b - a) / ((b - a) @ (b - a)), 0, 1)
                line = np.minimum(line, np.linalg.norm(v - a - h[:, None] * (b - a), axis=1))
            lines[name] = line
        nearest = np.min([*lines.values(), np.full(len(v), np.inf)], 0)
        for name, (j, rad) in self.legs.items():
            side = 1 if name[1] == 'L' else -1
            line = lines[name]
            out = side * v[:, 0] / wide
            # next to the trunk only the leg itself counts, further out everything on this side
            near = 1.3 * rad[0] + 0.1 * step((out - 1.3) / 0.4)
            g = step((out - 0.75) / 0.45) * step((near - line) / (0.4 * rad[0]))
            # what stands on the ground beside the body is a foot
            g = np.maximum(g, step((0.045 - v[:, 2]) / 0.02) * step((out - 1.05) / 0.15))
            other = [np.linalg.norm(v - o[1], axis=1) for m, (o, _) in self.legs.items() if m != name and m[1] == name[1]][0]
            g = g * (np.linalg.norm(v - j[1], axis=1) < other)
            # below the belly there are only legs
            g = np.where(under, line == nearest, g)
            b = self.bones[name]
            w *= 1 - g[:, None]
            share = bone_shares(v, j, rad, 0.5)
            sole = step((0.8 * j[2, 2] - v[:, 2]) / (0.4 * j[2, 2]))[:, None]
            w[:, b:b + 3] += g[:, None] * ((1 - sole) * share + sole * [0, 0, 1])
        top = np.argsort(w, 1)[:, :-4]
        np.put_along_axis(w, top, 0, 1)
        self.w = w / w.sum(1, keepdims=True)
        # which skin rests on which segment
        self.held = [np.flatnonzero(self.w[:, i + 1] + (self.w[:, self.jaw] if i == 0 else 0) > 0.5) for i in range(self.count)]

    def finish(self, X, jaw, head=(0, 0)):
        """Every bone's transform from the segments': turns the skull and opens the jaw."""
        n = self.count
        A = np.tile(np.eye(4), (len(self.names), 1, 1))
        A[1:n + 1] = X
        A[1] = A[1] @ about(self.bind[1, :3, 3], turn(head[0], head[1], 0))
        A[self.jaw] = A[1] @ about(self.bind[self.jaw, :3, 3], turn(jaw, 0, 0))
        return A

    def skin(self, A, ids=slice(None)):
        v = np.c_[self.v[ids], np.ones(len(self.v[ids]))]
        return np.einsum('vj,jab,vb->va', self.w[ids], A, v, optimize=True)[:, :3]

def turn(pitch, yaw, roll):
    """Pitch + is nose down, yaw + is to its left, roll + falls on its left side."""
    p, y, r = np.radians([pitch, yaw, roll])
    c, s = (np.cos, np.sin)
    return np.array([[c(y), -s(y), 0], [s(y), c(y), 0], [0, 0, 1]]) @ np.array([[1, 0, 0], [0, c(p), -s(p)],
        [0, s(p), c(p)]]) @ np.array([[c(r), 0, s(r)], [0, 1, 0], [-s(r), 0, c(r)]])

def about(o, R):
    m = np.eye(4)
    m[:3, :3] = R
    m[:3, 3] = o - R @ o
    return m

def lay(rig, joints, roll, jaw, head, rests):
    """Puts the snake on the ground: resting parts touch it, the others stay above it."""
    for _ in range(4):
        A = rig.finish(rig.spine.moved(joints, roll), jaw, head)
        P = rig.skin(A)
        low = np.array([P[i, 2].min() if len(i) else 0 for i in rig.held])
        up = np.where(rests, -low, np.maximum(-low, 0))
        ends = np.stack([np.r_[up[:1], up], np.r_[up, up[-1:]]])
        up = np.where(np.r_[rests[:1], rests] & np.r_[rests, rests[-1:]], ends.mean(0), ends.max(0))
        joints = joints + np.c_[0 * up, 0 * up, up]
    return (A, P)

# The snake lies in curves of this many degrees, this share of its length long.
CURVE, WAVE, START = (52, 0.46, 0.21)

def snake_pose(rig, c):
    s0 = rig.spine.at[1]

    def theta(s):
        calm = step((s - 0.6 * s0) / 0.16)
        lie = CURVE * c['wave'] * np.sin(2 * np.pi * (START - s / WAVE)) * calm
        lie *= 1 - c['front'] * (1 - step((s - 0.38) / 0.2))
        neck = step((s - s0) / 0.05) * (1 - step((s - 0.3) / 0.1))
        return lie + c['coil'] * neck * np.sin(2 * np.pi * (s - s0) / 0.2) + 25 * c['turn'] * step((0.6 - s) / 0.4)

    def phi(s):
        # a steeper front stands on more of its body, and the skull stays level
        reach = 0.1 + 0.2 * step((c['rise'] - 20) / 45)
        return c['rise'] * step((s - 0.5 * s0) / (0.9 * s0)) * (1 - step((s - s0 - 0.35 * reach) / (0.65 * reach)))
    j = rig.spine.joints(theta, phi, 0.55)
    h = j[:, 2] - rig.spine.mid
    j[:, 2] -= h.min()
    h -= h.min()
    j[:, 0] += np.sin(np.radians(c['lean'])) * h
    # the roll runs through the body from the front
    at = np.linspace(0, 1, rig.count)
    roll = 180 * step((c['roll'] / 180 * 1.5 - at * 0.5))
    rests = (h[1:] + h[:-1]) / 2 < 0.012
    return lay(rig, j, roll, c['jaw'], c['head'], rests)

def slither(rig, frames, bend, raised):
    """The whole body follows the track of its head, so nothing slides sideways."""
    sp = rig.spine
    u = np.linspace(-1.5, 2.5, 4001)
    heading = np.radians(bend * np.sin(2 * np.pi * u / WAVE))
    way = -np.c_[np.sin(heading), np.cos(heading)] * sp.length
    track = np.r_[np.zeros((1, 2)), np.cumsum((way[1:] + way[:-1]) / 2 * (u[1] - u[0]), 0)]
    # swings evenly to both sides of its path
    at = lambda q: np.stack([np.interp(q, u, c) for c in track.T], 1)
    one = at(np.linspace(0, WAVE, 200))
    centre = (one[:, 0].max() + one[:, 0].min()) / 2
    travel = (at(np.array([0.0])) - at(np.array([WAVE])))[0, 1]
    out = []
    for f in range(frames):
        head = WAVE * f / frames
        xy = at(head - sp.at)
        base = at(np.array([-0.5]))[0, 1]
        j = np.c_[xy[:, 0] - centre, xy[:, 1] - base + travel * f / frames, sp.mid]
        lift = raised * sp.length * (1 - step(sp.at / 0.16))
        if rig.kind == 'naga':
            # its front stands on the track, and leans into where it goes
            phi = np.radians(upright(rig, sp.s, raised))
            total = lambda x: np.r_[0, np.cumsum((x[1:] + x[:-1]) / 2) / 400]
            ahead, high = (np.interp(sp.at, sp.s, total(k(phi))) for k in (np.cos, np.sin))
            xy = at(head - ahead)
            lift = (high[-1] - high) * sp.length
            j[:, :2] = np.c_[xy[:, 0] - centre, xy[:, 1] - base + travel * f / frames]
            j[:, 2] += lift
            out.append(lay(rig, j, faced(j), 0, (0, 0), lift[1:] < 0.004))
            continue
        j[:, 2] += lift
        # the skull looks where the snake is going, and stays level
        yaw = np.degrees(np.arctan2(*(j[1] - j[0])[:2]))
        pitch = np.degrees(np.arctan2(lift[0] - lift[1], np.linalg.norm(j[1] - j[0])))
        out.append(lay(rig, j, None, 0, (pitch, 0.75 * yaw), lift[1:] < 0.004))
    A, P = (np.array(x) for x in zip(*out))
    return (A, P, travel * FPS / frames, sideways(sp, A, travel / frames))

def sideways(sp, A, step_):
    """The farthest a resting part moves across its own direction in one frame, in millimeters."""
    k = np.arange(4, len(sp.y) - 2)
    p = np.einsum('fnab,nb->fna', A[:, k + 1], np.c_[(sp.rest[k] + sp.rest[k + 1]) / 2, np.ones(len(k))])[..., :2]
    way = unit(np.einsum('fnab,b->fna', A[:, k + 1, :3, :3], [0, 1.0, 0])[..., :2])
    way = unit(way + np.roll(way, -1, 0))
    move = np.roll(p, -1, 0) - p - [0, step_]
    return float(abs(move[..., 0] * way[..., 1] - move[..., 1] * way[..., 0]).max() * 1000)

def upright(rig, s, rise):
    """How steeply each part of a naga rises whose front stands up."""
    bend = 0.18
    return rise * (1 - step((s - max(rig.raised - 0.5 * bend, 0.02)) / bend))

def faced(joints):
    """How far each part of a raised front turns about itself, so that its upper end faces where the naga goes."""
    way = unit(np.diff(joints, axis=0))
    side = np.cross(way, carried(way))
    return np.degrees(np.arctan2(side[:, 1], side[:, 0])) * step((-way[:, 2] - 0.3) / 0.6)

def naga_pose(rig, c):
    def theta(s):
        return CURVE * c['wave'] * np.sin(2 * np.pi * (START - s / WAVE)) * step((s - rig.raised) / 0.2) + c['turn'] * step((rig.raised + 0.1 - s) / 0.1)
    j = rig.spine.joints(theta, lambda s: upright(rig, s, c['rise']), 0.6)
    h = j[:, 2] - rig.spine.mid
    j[:, 2] -= h.min()
    h -= h.min()
    j[:, 0] += np.sin(np.radians(c['lean'])) * h
    return lay(rig, j, None, 0, (0, 0), (h[1:] + h[:-1]) / 2 < 0.012)

def lizard_pose(rig, c, feet=None):
    """feet: where each foot is from its place at rest, as (side, back, up) in body lengths, and its pitch."""
    sp = rig.spine
    L = sp.length
    hip, front = (sp.at[6], sp.at[2])
    pitch, yaw, roll = c['turn']

    def theta(s):
        k = np.clip((s - front) / (hip - front), 0, 1)
        trunk = c['bend'] * (1 - 2 * k) / 2
        tail = np.clip((s - hip) / (1 - hip), 0, 1)
        return -yaw + trunk - c['neck'][1] * step((front - s) / 0.05) + c['tail'][1] * tail ** 0.7 + c.get('wag', lambda t: 0)(tail) * step(tail / 0.2)

    def phi(s):
        tail = np.clip((s - hip) / (1 - hip), 0, 1)
        return -pitch - c['neck'][0] * step((front - s) / 0.05) - c['tail'][0] * step(tail / 0.5)
    j = sp.joints(theta, phi, (hip + front) / 2)
    j += np.array(c['move']) * L
    X = sp.moved(j)
    if roll:
        o = (j[2] + j[6]) / 2
        X = about(o, turn(0, 0, roll)) @ X
    A = rig.finish(X, c['jaw'], c['head'])
    if roll:
        A[:rig.jaw + 1, 2, 3] += max(-rig.skin(A, rig.trunk)[:, 2].min(), 0)
    if not c.get('loose', 0):
        # a low belly doesn't sink into the ground
        A[:rig.jaw + 1, 2, 3] += max(-rig.skin(A, rig.belly)[:, 2].min(), 0)
    # the body follows its planted feet when they would be out of reach
    for _ in range(0 if c.get('loose', 0) else 16):
        pull = np.zeros(3)
        for name, (rest, _) in rig.legs.items():
            side, back, up, _ = feet[name] if feet else (0, 0, 0, 0)
            if up == 0:
                hold = A[rig.par[rig.bones[name]]]
                r = rest[2] + np.array([side, back, 0]) * L - hold[:3, :3] @ rest[0] - hold[:3, 3]
                full = np.linalg.norm(rest[1] - rest[0]) + np.linalg.norm(rest[2] - rest[1])
                pull += 0.5 * unit(r) * max(np.linalg.norm(r) - 0.985 * full, 0)
        A[:rig.jaw + 1, :3, 3] += pull
    miss = 0
    for name, (rest, _) in rig.legs.items():
        b = rig.bones[name]
        hold = A[rig.par[b]]
        side, back, up, tipped = feet[name] if feet else (0, 0, 0, 0)
        at = rest[2] + np.array([side * (1 if name[1] == 'L' else -1), back, up]) * L
        R = turn(tipped, 0, 0)
        # the toes of a tipped foot stay out of the ground
        at[2] += max(-((rig.foot[name] - rest[2]) @ R.T)[:, 2].min() - at[2], 0)
        if w := c.get('loose', 0):
            # a dead leg falls in towards the body
            limp = rest[2] + 0.35 * (rest[0] - rest[2]) + [0, 0, -0.3 * rest[2, 2]]
            limp = hold[:3, :3] @ limp + hold[:3, 3]
            at = (1 - w) * at + w * limp
            u, _, vt = np.linalg.svd((1 - w) * R + w * hold[:3, :3])
            R = u @ vt
        root = hold[:3, :3] @ rest[0] + hold[:3, 3]
        turns, elbow, wrist, off = bend_leg(rest, root, at)
        for k, (T, was, now) in enumerate(((turns[0], rest[0], root), (turns[1], rest[1], elbow), (R, rest[2], wrist))):
            A[b + k, :3, :3] = T
            A[b + k, :3, 3] = now - T @ was
        if not c.get('loose', 0) and up == 0:
            miss = max(miss, off)
    P = rig.skin(A)
    if low := max(-P[:, 2].min() - 0.002, 0) if c.get('loose', 0) else 0:
        A[:, 2, 3] += low
        P[:, 2] += low
    return (A, P, miss)

def clear(rig, c):
    """The same pose with the head and tail bent up just far enough to stay out of the ground."""
    ends = {'neck': (rig.held[0], -1), 'tail': (np.concatenate(rig.held[rig.spine.pivot + 1:]), 1)}
    if c['loose']:
        return c
    for part, (ids, way) in ends.items():
        lo, hi = (0.0, 48.0)
        first = c[part]
        for i in range(8):
            a = 0 if i == 0 else (lo + hi) / 2
            c = dict(c, **{part: (first[0] + way * a, first[1])})
            if lizard_pose(rig, c)[1][ids, 2].min() > -0.002:
                if i == 0:
                    break
                hi = a
            else:
                lo = a
        else:
            c = dict(c, **{part: (first[0] + way * hi, first[1])})
    return c

def lizard_gait(rig, G, reach):
    """Diagonal legs step together while the trunk bends towards the front foot that reaches."""
    n, duty = (G['frames'], G['duty'])
    A, P, miss = ([], [], 0)
    for f in range(n):
        t = f / n
        feet = {}
        for name in LEGS:
            # a foot lands at phase 0
            phase = (t + (0 if name in ('FL', 'HR') else 0.5)) % 1
            if phase < duty:
                feet[name] = (0, reach * (phase / duty - 0.5), 0, 0)
            else:
                u = (phase - duty) / (1 - duty)
                slow = reach / duty * (1 - duty)
                back = reach * (0.5 - (3 * u * u - 2 * u ** 3)) + slow * (u * (1 - u) ** 2 + u * u * (u - 1))
                feet[name] = (0.012 * np.sin(np.pi * u), back, G['lift'] * np.sin(np.pi * u ** 0.85) ** 1.3, 32 * np.sin(np.pi * u) * (1 - u))
        w = 2 * np.pi * t
        c = dict(move=(0, 0, 0.004 * np.cos(2 * w)), turn=(0, 0, 0), bend=2 * G['bend'] * np.cos(w), neck=(0, 0.75 * G['bend'] * np.cos(w)),
            head=(0, 0), jaw=0, tail=(2, 0), wag=lambda k: -G['wag'] * np.cos(w - 2 * np.pi * 0.8 * k) * (0.6 + 0.6 * k))
        a, p, m = lizard_pose(rig, c, feet)
        miss = max(miss, m)
        A.append(a)
        P.append(p)
    return (np.array(A), np.array(P), reach * rig.spine.length / duty * FPS / n, miss)

def keyed(c, idle, n):
    """Every channel for each frame: its own keys, or what the idle pose has."""
    t = np.arange(n)
    ch = {k: curve(c[k], t) if k in c else np.tile(np.atleast_1d(v).astype(float), (n, 1)) for k, v in idle.items()}
    return [{k: x[f] if x.shape[1] > 1 else float(x[f, 0]) for k, x in ch.items()} for f in t]

def main(folder, kind):
    try:
        rig = Rig(folder, kind)
    except ValueError as reason:
        (folder / 'reject.txt').write_text(str(reason))
        return
    clips = {}
    n = 72
    breath = 2 * np.pi * np.arange(n + 1) / n
    if kind == 'naga':
        idle = dict(wave=1.0, rise=84.0, lean=0.0, turn=0.0)
        rest = [dict(idle, rise=84 + 1.5 * np.sin(2 * b), lean=2.5 * np.sin(b)) for b in breath]
        clips['Idle'] = (*zip(*(naga_pose(rig, c) for c in rest)), 0, 0)
        clips['Slither'] = slither(rig, 30, 42, 78)
        clips['Dash'] = slither(rig, 14, 34, 66)
        for name, c in NAGA.items():
            clips[name] = (*zip(*(naga_pose(rig, k) for k in keyed(c, idle, c['end'] + 1))), 0, 0)
    elif kind == 'snake':
        idle = dict(wave=1.0, front=0.0, coil=0.0, rise=14.0, head=(0.0, 0.0), lean=0.0, roll=0.0, turn=0.0, jaw=0.0)
        rest = [dict(idle, rise=14 + 2.5 * (1 - np.cos(b)), lean=7 * np.sin(b), head=(0, 5 * np.sin(b))) for b in breath]
        clips['Idle'] = (*zip(*(snake_pose(rig, c) for c in rest)), 0, 0)
        clips['Slither'] = slither(rig, 30, 46, 0.03)
        clips['Dash'] = slither(rig, 14, 38, 0.05)
        for name, c in SNAKE.items():
            clips[name] = (*zip(*(snake_pose(rig, k) for k in keyed(c, idle, c['end'] + 1))), 0, 0)
    else:
        rig.trunk = np.flatnonzero(rig.w[:, 1:rig.jaw + 1].sum(1) > 0.6)
        rig.belly = np.flatnonzero(rig.w[:, 3:7].sum(1) > 0.9)
        idle = dict(move=(0.0, 0, 0), turn=(0.0, 0, 0), bend=0.0, neck=(0.0, 0), head=(0.0, 0), jaw=0.0, tail=(0.0, 0), loose=0.0)
        rest = [dict(idle, move=(0, 0, -0.004 * (1 - np.cos(b))), neck=(2 * np.cos(b) - 2, 7 * np.sin(b)), head=(0, 4 * np.sin(b)), tail=(0, -9 * np.sin(b))) for b in breath]
        still = lambda frames: (*(x := list(zip(*frames)))[:2], 0, max(x[2]))
        clips['Idle'] = still([lizard_pose(rig, c) for c in rest])
        for name, G in GAITS.items():
            # the longest step the legs can make
            for k in (1, 0.88, 0.76, 0.64, 0.52, 0.4):
                clips[name] = lizard_gait(rig, G, k * G['reach'])
                if clips[name][3] < 0.0005:
                    break
        for name, c in LIZARD.items():
            clips[name] = still([lizard_pose(rig, clear(rig, k)) for k in keyed(c, idle, c['end'] + 1)])
    d = dict(names=np.array(rig.names), parents=np.array(rig.par), bind=rig.bind, skin_v=rig.v, skin_f=rig.f, skin_w=rig.w, fused=np.zeros((0, 3), int))
    np.savez(folder / 'rigged.npz', **d)
    report = {}
    for name, (A, P, speed, off) in clips.items():
        P = np.array(P)
        np.savez(folder / f'{name}.npz', M=np.array(A) @ rig.bind, P=P)
        report[name] = dict(frames=len(P), loops=name in ('Idle', 'Eat', 'Slither', 'Dash', 'Walk', 'Run'), metres_per_second=round(float(speed), 3),
            slip_mm=round(float(off) * (1000 if kind == 'lizard' else 1), 2), stretched=round(strain(d, P), 4), lowest_mm=round(float(P[..., 2].min()) * 1000, 1))
        print(name, report[name])
    (folder / 'clips.json').write_text(json.dumps(report))

if __name__ == '__main__':
    folder, kind = sys.argv[sys.argv.index('--') + 1:]
    main(Path(folder), kind)
