"""Hand-keyed combat clips on the fitted rig: blender -b -P clips.py -- folder paws|hooves. Starts from the first idle frame, so every clip blends from idle.
Units: degrees, and hip heights for distances. Creature faces -Y. Pitch + is nose down, yaw + is to its left, roll + falls on its left side."""
import sys, json, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from plant import fold_knees, solve, strain, LEGS, WRIST
from walk import curve
TRUNK = {'spine': (3, 4), 'neck': (5,), 'head': (6,), 'tail': (13, 14, 15), 'jaw': (26,)}
# channel -> {frame: value}. Trunk parts take (pitch, yaw, roll) shared over their joints; feet take (side, back, up) from where they stand.
# whip: how far the hind feet swing back from the hock.
CLIPS={
 'Bite':dict(end=26,
  jaw={0:(0,0,0),6:(26,0,0),9:(32,0,0),11:(3,0,0),13:(7,0,0),15:(2,0,0),17:(6,0,0),20:(0,0,0)},
  move={0:(0,0,0),7:(0,.16,-.13),11:(0,-.30,-.10),14:(0,-.26,-.08),26:(0,0,0)},turn={0:(0,0,0),7:(-3,0,0),11:(6,0,0),26:(0,0,0)},
  spine={0:(0,0,0),7:(6,0,0),11:(-8,0,0),26:(0,0,0)},neck={0:(0,0,0),7:(-22,0,0),11:(26,0,0),14:(22,0,8),17:(20,0,-8),26:(0,0,0)},head={0:(0,0,0),7:(12,0,0),10:(-26,0,0),12:(10,0,0),14:(6,10,12),17:(6,-10,-12),26:(0,0,0)},
  tail={0:(0,0,0),7:(12,0,0),12:(-18,0,0),26:(0,0,0)},FL={0:(0,0,0),7:(0,0,0),9:(0,-.16,.12),11:(0,-.32,0),18:(0,-.32,0),22:(0,-.14,.08),25:(0,0,0)}),
 'Swipe':dict(end=28,
  jaw={0:(0,0,0),8:(14,0,0),13:(22,0,0),20:(6,0,0),28:(0,0,0)},
  move={0:(0,0,0),8:(.05,.12,.02),12:(.02,-.12,-.06),16:(.02,-.10,-.06),28:(0,0,0)},turn={0:(0,0,0),8:(-9,-7,4),12:(3,9,-3),16:(3,8,-2),28:(0,0,0)},
  spine={0:(0,0,0),8:(-10,-8,0),12:(5,12,0),16:(4,10,0),28:(0,0,0)},neck={0:(0,0,0),8:(-6,8,0),12:(8,-6,0),28:(0,0,0)},head={0:(0,0,0),8:(10,0,-6),12:(4,-4,6),28:(0,0,0)},
  tail={0:(0,0,0),8:(0,16,0),13:(0,-22,0),28:(0,0,0)},FL={0:(0,0,0),5:(-.12,-.10,.32),8:(-.22,-.26,.62),10:(-.02,-.52,.52),12:(.26,-.44,.20),15:(.22,-.26,.06),18:(.08,-.12,.02),21:(0,0,0)}),
 'Pounce':dict(end=36,
  jaw={0:(0,0,0),9:(4,0,0),15:(26,0,0),21:(30,0,0),24:(4,0,0),36:(0,0,0)},
  move={0:(0,0,0),9:(0,.16,-.30),12:(0,-.04,.02),16:(0,-.10,.46),20:(0,-.08,.34),24:(0,-.10,-.20),27:(0,-.05,-.22),36:(0,0,0)},turn={0:(0,0,0),9:(3,0,0),13:(-26,0,0),17:(-10,0,0),21:(14,0,0),24:(7,0,0),36:(0,0,0)},
  spine={0:(0,0,0),9:(10,0,0),14:(-12,0,0),20:(6,0,0),24:(10,0,0),36:(0,0,0)},neck={0:(0,0,0),9:(-8,0,0),14:(4,0,0),20:(10,0,0),25:(10,0,0),36:(0,0,0)},head={0:(0,0,0),9:(-4,0,0),14:(14,0,0),20:(-14,0,0),24:(4,0,0),36:(0,0,0)},
  tail={0:(0,0,0),9:(-8,0,0),15:(22,0,0),22:(-22,0,0),36:(0,0,0)},
  **{k:{0:(0,0,0),10:(0,0,0),13:(0,-.24,.50),17:(0,-.44,.66),20:(0,-.34,.28),23:(0,-.14,0),28:(0,-.14,0),31:(0,-.06,.07),34:(0,0,0)} for k in('FL','FR')},
  **{k:{0:(0,0,0),13:(0,0,0),16:(0,.34,.32),19:(0,.16,.46),22:(0,-.10,.24),25:(0,-.12,0),30:(0,-.12,0),32:(0,-.06,.06),35:(0,0,0)} for k in('HL','HR')}),
 'Howl':dict(end=72,
  jaw={0:(0,0,0),12:(4,0,0),22:(20,0,0),37:(23,0,0),50:(18,0,0),60:(2,0,0),72:(0,0,0)},
  move={0:(0,0,0),10:(0,.03,-.05),22:(0,.10,-.03),52:(0,.10,-.03),72:(0,0,0)},turn={0:(0,0,0),10:(3,0,0),22:(-5,0,0),52:(-5,0,0),72:(0,0,0)},
  spine={0:(0,0,0),10:(4,0,0),22:(-8,0,0),52:(-8,0,0),72:(0,0,0)},neck={0:(0,0,0),10:(22,0,0),22:(-32,0,0),37:(-35,5,0),52:(-32,-4,0),72:(0,0,0)},head={0:(0,0,0),10:(12,0,0),22:(-28,0,0),30:(-31,0,3),44:(-29,0,-3),52:(-28,0,0),72:(0,0,0)},
  tail={0:(0,0,0),22:(-16,0,0),52:(-14,0,0),72:(0,0,0)}),
 'Hit':dict(end=18,
  jaw={0:(0,0,0),3:(20,0,0),9:(6,0,0),18:(0,0,0)},
  move={0:(0,0,0),3:(.07,.12,-.07),7:(.05,.09,-.09),18:(0,0,0)},turn={0:(0,0,0),3:(-2,-5,5),18:(0,0,0)},
  spine={0:(0,0,0),3:(5,10,0),8:(3,4,0),18:(0,0,0)},neck={0:(0,0,0),3:(-14,26,0),8:(12,8,0),18:(0,0,0)},head={0:(0,0,0),3:(-8,20,14),8:(8,4,-4),18:(0,0,0)},tail={0:(0,0,0),4:(-24,-14,0),18:(0,0,0)}),
 'Death':dict(end=48,
  jaw={0:(0,0,0),4:(24,0,0),14:(8,0,0),30:(12,0,0),48:(11,0,0)},
  move={0:(0,0,0),4:(.02,.10,-.06),11:(.02,.02,-.30),18:(.12,0,-.62),25:(.30,0,-1.2),48:(.30,0,-1.2)},turn={0:(0,0,0),4:(-3,0,-3),11:(9,0,8),18:(4,0,38),25:(0,0,88),28:(0,0,82),32:(0,0,87),48:(0,0,87)},
  spine={0:(0,0,0),4:(-5,0,0),12:(8,4,0),25:(4,4,0),48:(3,3,0)},neck={0:(0,0,0),4:(-24,0,0),12:(16,0,0),25:(4,-10,0),30:(-14,8,0),48:(-16,6,0)},head={0:(0,0,0),4:(-14,0,0),12:(12,0,0),25:(4,-8,0),31:(-16,5,0),48:(-18,4,0)},
  tail={0:(0,0,0),12:(-16,0,0),25:(10,-10,0),34:(-12,8,0),48:(-14,8,0)},loose={0:0,13:0,24:1,48:1}),
 'Eat':dict(end=72,
  move={0:(0,0,0),14:(0,-.02,-.20),60:(0,-.02,-.20),72:(0,0,0)},turn={0:(0,0,0),14:(9,0,0),60:(9,0,0),72:(0,0,0)},
  spine={0:(0,0,0),14:(12,0,0),60:(12,0,0),72:(0,0,0)},neck={0:(0,0,0),14:(48,0,0),24:(52,4,0),36:(47,-3,0),48:(52,-5,0),60:(48,0,0),72:(0,0,0)},head={0:(0,0,0),14:(-8,0,0),24:(0,4,5),36:(-8,0,0),48:(0,-5,-6),60:(-8,0,0),72:(0,0,0)},
  tail={0:(0,0,0),20:(0,7,0),34:(0,-7,0),48:(0,7,0),62:(0,-3,0),72:(0,0,0)},jaw={0:(0,0,0),13:(0,0,0),17:(15,0,0),21:(2,0,0),25:(12,0,0),29:(1,0,0),33:(14,0,0),37:(2,0,0),41:(12,0,0),45:(1,0,0),49:(14,0,0),53:(2,0,0),57:(8,0,0),61:(0,0,0),72:(0,0,0)}),
 'Headbutt':dict(end=30,
  move={0:(0,0,0),9:(0,.20,-.10),13:(0,-.32,-.12),16:(0,-.24,-.09),30:(0,0,0)},turn={0:(0,0,0),9:(-2,0,0),13:(7,0,0),30:(0,0,0)},
  spine={0:(0,0,0),9:(8,0,0),13:(2,0,0),18:(-4,0,0),30:(0,0,0)},neck={0:(0,0,0),9:(26,0,0),13:(20,0,0),18:(-16,0,0),30:(0,0,0)},head={0:(0,0,0),9:(24,0,0),13:(34,0,0),18:(-8,0,0),30:(0,0,0)},
  tail={0:(0,0,0),9:(-10,0,0),14:(20,0,0),30:(0,0,0)},FL={0:(0,0,0),8:(0,0,0),11:(0,-.18,.12),13:(0,-.34,0),20:(0,-.34,0),24:(0,-.15,.08),28:(0,0,0)}),
 'Rear':dict(end=48,
  move={0:(0,0,0),8:(0,.06,-.16),16:(0,.10,-.05),26:(0,.10,-.04),36:(0,.04,-.14),48:(0,0,0)},turn={0:(0,0,0),8:(6,0,0),17:(-40,0,0),26:(-42,0,0),35:(5,0,0),48:(0,0,0)},
  spine={0:(0,0,0),8:(5,0,0),17:(-10,0,0),26:(-12,0,0),36:(5,0,0),48:(0,0,0)},neck={0:(0,0,0),8:(-8,0,0),18:(20,0,0),26:(16,5,0),36:(-6,0,0),48:(0,0,0)},head={0:(0,0,0),18:(18,0,0),24:(10,6,8),29:(16,-6,-8),48:(0,0,0)},
  tail={0:(0,0,0),18:(18,0,0),36:(-12,0,0),48:(0,0,0)},jaw={0:(0,0,0),12:(4,0,0),18:(26,0,0),28:(22,0,0),36:(2,0,0),48:(0,0,0)},
  FL={0:(0,0,0),8:(0,0,0),13:(0,-.05,.60),17:(0,-.02,1.05),21:(0,-.22,1.22),25:(0,.0,1.0),29:(0,-.14,1.0),33:(0,-.12,.30),36:(0,0,0)},
  FR={0:(0,0,0),8:(0,0,0),13:(0,.02,.55),17:(0,-.2,1.12),21:(0,.0,1.0),25:(0,-.22,1.2),29:(0,-.06,.9),33:(0,-.05,.25),36:(0,0,0)}),
}
# Hooves can't swipe or pounce.
HOOVES = {
 'Kick':dict(end=30,
  move={0:(0,0,0),7:(0,-.10,-.06),12:(0,-.22,.02),15:(0,-.20,.04),21:(0,-.08,-.04),30:(0,0,0)},turn={0:(0,0,0),7:(-3,0,0),12:(18,0,0),15:(21,0,0),21:(5,0,0),30:(0,0,0)},
  spine={0:(0,0,0),7:(4,0,0),13:(-6,0,0),21:(3,0,0),30:(0,0,0)},neck={0:(0,0,0),7:(6,0,0),13:(12,8,0),21:(-6,0,0),30:(0,0,0)},head={0:(0,0,0),7:(0,0,0),13:(4,14,6),21:(0,0,0),30:(0,0,0)},
  tail={0:(0,0,0),7:(-8,0,0),14:(34,0,0),22:(-10,0,0),30:(0,0,0)},jaw={0:(0,0,0),10:(4,0,0),14:(14,0,0),22:(0,0,0),30:(0,0,0)},
  whip={0:(0,0,0),7:(0,0,0),10:(20,0,0),13:(88,0,0),15:(95,0,0),18:(45,0,0),22:(0,0,0),30:(0,0,0)},
  HL={0:(0,0,0),6:(0,0,0),10:(0,-.10,.52),13:(0,.46,.84),15:(0,.56,.90),18:(0,.30,.50),22:(0,-.04,.10),24:(0,0,0)},
  HR={0:(0,0,0),6:(0,0,0),10:(0,-.06,.50),13:(0,.40,.78),15:(0,.50,.84),18:(0,.28,.48),23:(0,-.04,.10),25:(0,0,0)}),
}

def turn(pyr):
    p, y, r = np.radians(pyr)
    c, s = (np.cos, np.sin)
    return np.array([[c(y), -s(y), 0], [s(y), c(y), 0], [0, 0, 1]]) @ np.array([[1, 0, 0], [0, c(p), -s(p)],
        [0, s(p), c(p)]]) @ np.array([[c(r), 0, s(r)], [0, 1, 0], [-s(r), 0, c(r)]])

def between(A, B, w):
    u, _, v = np.linalg.svd((1 - w) * A + w * B)
    return u @ v

def spin(M, ids, R, o):
    M[ids, :3, :3] = R @ M[ids, :3, :3]
    M[ids, :3, 3] = (M[ids, :3, 3] - o) @ R.T + o

def settle(M, joints, below, lowest):
    """Bend a chain up or down in its own vertical planes until its skin just touches the floor."""

    def bent(a):
        D = M.copy()
        t = np.radians(a / len(joints))
        for j, (o, e) in zip(joints, [(j, j + 1) for j in joints[:-1]] + [joints[-2:]]):
            n = D[e, :3, 3] - D[o, :3, 3]
            k = np.cross([0, 0, 1], n)
            k /= np.linalg.norm(k)
            K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
            spin(D, below[j], np.eye(3) + np.sin(t) * K + (1 - np.cos(t)) * K @ K, D[j, :3, 3].copy())
        return D
    lo, hi = (-110.0, 110.0)
    for _ in range(10):
        a = (lo + hi) / 2
        if lowest(bent(a)) > 0.002:
            lo = a
        else:
            hi = a
    return (bent, lo)

def make(c, base, d, below, parts, hooves):
    trunk, core, torso, face, tail, limbs = parts
    H = base[2, 2, 3]
    n = c['end'] + 1
    t = np.arange(n)
    zero = {0: (0, 0, 0), 1: (0, 0, 0)}
    ch = {k: curve(c.get(k, zero), t - (2 if k == 'tail' else 0)) for k in ('move', 'turn', 'whip', *TRUNK, *LEGS)}
    loose = curve(c.get('loose', {0: 0, 1: 0}), t)[:, 0]
    inv = np.linalg.inv(d['bind'])
    rest = np.c_[d['skin_v'], np.ones(len(d['skin_v']))]
    W = d['skin_w'] / d['skin_w'].sum(1, keepdims=True)
    skin = lambda M, i: np.einsum('vj,jab,vb->va', W[i], M @ inv, rest[i], optimize=True)[:, :3]
    out = []
    miss = np.zeros(n)
    for f in t:
        M = base.copy()
        for part, js in TRUNK.items():
            for j in js:
                spin(M, below[j], turn(ch[part][f] / len(js)), M[j, :3, 3].copy())
        spin(M, below[2], turn(ch['turn'][f]), M[2, :3, 3].copy())
        M[below[2], :3, 3] += ch['move'][f] * H
        w = loose[f]
        low = (1 - w) * skin(M, trunk)[:, 2].min() + w * skin(M, core)[:, 2].min()
        M[below[2], 2, 3] += max(-low, 0)
        # the body follows its planted paws when they would be out of reach
        for _ in range(12):
            pull = np.zeros(3)
            for p, l in LEGS.items():
                if loose[f] > 0 or ch[p][f][2] > 0.001:
                    continue
                A = M[l[0], :3, 3]
                r = base[l[2], :3, 3] + ch[p][f] * H - A
                d_ = np.linalg.norm(r)
                full = 0.985 * (np.linalg.norm(M[l[1], :3, 3] - A) + np.linalg.norm(M[l[2], :3, 3] - M[l[1], :3, 3]))
                pull += r / d_ * max(d_ - full, 0) * 0.6
            M[below[2], :3, 3] += pull
        # a deep crouch must not push elbows or knees through the floor
        for again in range(12):
            stood = M.copy()
            miss[f] = 0
            for p, l in LEGS.items():
                hung = M[l[2]].copy()
                toe = M[l[3]].copy()
                goal = base[l[2], :3, 3] + ch[p][f] * H
                w = loose[f]
                lying = hung[:3, 3] + 0.12 * (M[l[0], :3, 3] - hung[:3, 3])
                lying[2] = (0.05 if p[1] == 'L' else 0.16) * H
                air = np.clip(ch[p][f][2] / 0.5, 0, 1)
                R = between(base[l[2], :3, :3], hung[:3, :3], max(w, 0.7 * air))
                if p[0] == 'H':
                    R = turn(ch['whip'][f]) @ R
                spun = R @ base[l[2], :3, :3].T
                want = (1 - w) * goal + w * lying
                M[l[2], :3, :3] = R
                if l[3] != l[2]:
                    M[l[3], :3, :3] = spun @ base[l[3], :3, :3]
                    M[l[3], :3, 3] = M[l[2], :3, 3] + spun @ (base[l[3], :3, 3] - base[l[2], :3, 3])
                N, e = solve(M[None], l, (want - M[l[2], :3, 3])[None])
                M = N[0]
                if w == 0 and ch[p][f][2] < 0.001:
                    miss[f] = max(miss[f], e[0])
            if hooves and loose[f] == 0:
                M = fold_knees(M[None], {p: ch[p][f:f + 1, 2] for p in ('FL', 'FR')}, base)[0]
            sunk = -skin(M, limbs)[:, 2].min()
            if sunk < 0.001 or loose[f] > 0 or again == 11:
                break
            M = stood
            M[below[2], 2, 3] += 1.5 * sunk
        if loose[f] > 0:
            # a fallen body rests on its side, not on its head or tail
            M[below[2], 2, 3] += max(-skin(M, torso)[:, 2].min(), 0)
            # head and tail then settle around it
            for joints, part in (((5, 6), face), ((13, 14, 15), tail)):
                bent, a = settle(M, joints, below, lambda D: skin(D, part)[:, 2].min())
                M = bent(a * loose[f])
            M[below[2], 2, 3] += max(-skin(M, slice(None))[:, 2].min(), 0)
        elif len(tail) and skin(M, tail)[:, 2].min() < 0:
            bent, a = settle(M, (13, 14, 15), below, lambda D: skin(D, tail)[:, 2].min())
            M = bent(a)
        out.append(M)
    out = np.array(out)
    P = np.array([skin(M, slice(None)) for M in out])
    return (out, P, miss)

def anatomy(d):
    """What hangs from each joint, and which skin belongs to which part of the body."""
    par = d['parents']
    N = len(par)

    def under(j):
        s = {j}
        grown = True
        while grown:
            grown = [k for k in range(N) if par[k] in s and k not in s]
            s |= set(grown)
        return sorted(s)
    below = {j: under(j) for j in (2, 3, 4, 5, 6, 13, 14, 15, 26)}
    legs = [i for l in LEGS.values() for i in l] + list(WRIST.values())
    face = np.flatnonzero(d['skin_w'][:, [5, 6, 26]].sum(1) > 0.6)
    w = d['skin_w']
    tail = np.flatnonzero(w[:, 13:16].sum(1) > 0.6)
    ends = np.ones(len(w), bool)
    ends[face] = ends[tail] = False
    loin = w[:, legs].sum(1) < 0.05
    parts = (np.flatnonzero(loin), np.flatnonzero(loin & ends), np.flatnonzero(ends), face, tail,
        np.flatnonzero(w[:, [7, 8, 24, 10, 11, 25, 16, 17, 18, 20, 21, 22]].sum(1) > 0.5))
    return below, parts

def main(folder, hooves):
    d = np.load(folder / 'rigged.npz')
    base = np.load(folder / 'Idle.npz')['M'][0].astype(float)
    report = json.loads((folder / 'clips.json').read_text())
    below, parts = anatomy(d)
    clips = {k: c for k, c in CLIPS.items() if k not in ('Swipe', 'Pounce')} | HOOVES if hooves else CLIPS
    for name, c in clips.items():
        M, P, miss = make(c, base, d, below, parts, hooves)
        np.savez(folder / f'{name}.npz', M=M, P=P)
        report[name] = dict(frames=len(M), loops=name == 'Eat', metres_per_second=0, slip_mm=round(float(miss.max()), 2),
            stretched=round(strain(d, P), 4), lowest_mm=round(float(P[..., 2].min()) * 1000, 1))
        print(name, report[name])
    (folder / 'clips.json').write_text(json.dumps(report))

if __name__ == '__main__':
    folder, feet = sys.argv[sys.argv.index('--') + 1:]
    main(Path(folder), feet == 'hooves')
