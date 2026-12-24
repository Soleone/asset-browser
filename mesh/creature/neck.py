"""Let a long neck bend along its whole length: the one joint a rig has for it becomes several, which share its turns.
blender -b -P neck.py -- folder. Changes rigged.npz, the clips and clips.json. A creature with a short neck stays as it is."""
import sys, json, numpy as np
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from clips import turn
from heads import spin
from plant import strain
from reptile import about, unit
from walk import curve
JOINTS = 6
NECK, HEAD = 5, 6
# Degrees (pitch, yaw) that the lower half turns and the upper half turns back, so that a neck coils up and strikes.
COILS = {
 'Bite': {0:(0,0),7:(-34,0),11:(30,0),14:(26,0),28:(0,0)},
 'Eat': {0:(0,0),16:(14,0),58:(14,0),72:(0,0)},
 'Howl': {0:(0,0),12:(-24,0),24:(10,0),50:(10,0),72:(0,0)},
 'Threat': {0:(0,0),12:(-30,0),24:(-34,10),36:(-34,-10),48:(-30,0),64:(0,0)},
 'NeckSwing': {0:(0,0),12:(-10,30),19:(0,-34),26:(0,-16),44:(0,0)},
 'Hit': {0:(0,0),3:(-20,14),9:(8,0),18:(0,0)},
 'Death': {0:(0,0),6:(-30,0),16:(20,0),26:(0,0),48:(0,0)},
}

def shares(d):
    """Joints at even distances along the neck, and how much of the neck's skin each one moves."""
    line = d['neck']
    long = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
    face = long[-1] - np.linalg.norm(line[-1] - d['bind'][HEAD, :3, 3])
    at = np.array([[np.interp(k, long, line[:, i]) for i in range(3)] for k in np.arange(JOINTS) / JOINTS * face])
    v = d['skin_v']
    best, u = np.full(len(v), np.inf), np.zeros(len(v))
    for a, b, start in zip(line, line[1:], long):
        c = b - a
        h = np.clip((v - a) @ c / max(c @ c, 1e-9), 0, 1)
        far = np.linalg.norm(v - a - h[:, None] * c, axis=1)
        closer = far < best
        best[closer], u[closer] = far[closer], (start + h * np.linalg.norm(c))[closer]
    # halfway between two joints the skin follows both
    u = np.clip(u / face * JOINTS - 0.5, 0, JOINTS - 1)
    low = np.minimum(u.astype(int), JOINTS - 2)
    out = np.zeros((len(v), JOINTS))
    out[np.arange(len(v)), low] = 1 - (u - low)
    out[np.arange(len(v)), low + 1] = u - low
    return at, out

def lengthen(d):
    """The same rig with a chain of joints for its neck."""
    at, share = shares(d)
    n = len(d['names'])
    chain = [NECK, *range(n, n + JOINTS - 1)]
    names = [*d['names'], *(f'b_Neck{k + 1}' for k in range(1, JOINTS))]
    parents = np.r_[d['parents'], chain[:-1]]
    parents[HEAD] = chain[-1]
    bind = np.concatenate([d['bind'], np.repeat(d['bind'][None, NECK], JOINTS - 1, 0)]).astype(float)
    bind[chain, :3, 3] = at
    w = np.c_[d['skin_w'], np.zeros((len(share), JOINTS - 1))].astype(float)
    w[:, chain] = d['skin_w'][:, NECK, None] * share
    return dict({k: x for k, x in d.items() if k != 'neck'}, names=np.array(names), parents=parents, bind=bind, skin_w=w), chain

class Neck:

    def __init__(self, d):
        self.old = np.linalg.inv(d['bind'].astype(float))
        self.d, self.chain = lengthen(d)
        self.inv = np.linalg.inv(self.d['bind'])
        self.at = self.d['bind'][[*self.chain, HEAD], :3, 3]
        w, v = self.d['skin_w'], np.c_[self.d['skin_v'], np.ones(len(d['skin_v']))]
        # the mouth of a dead one hangs open
        self.spare = [0] * (JOINTS - 1) + [0.02]
        # the skin around each joint further up, which must stay above the ground
        self.rings = []
        jaw = [i for i, p in enumerate(self.d['parents']) if p == HEAD]
        for j in [*([k] for k in self.chain[1:]), [HEAD, *jaw]]:
            i = np.flatnonzero(w[:, j].sum(1) > 0.6)
            self.rings.append(v[i[::len(i) // 120 + 1]])

    def bend(self, hold, whole, coil, sway):
        """Every joint's turn. whole: what the one joint did."""
        axis, angle = turned(whole)
        out = []
        for k, at in enumerate(self.at[:-1]):
            half = 1 if k < JOINTS / 2 else -1
            R = turn((half * coil[0] / (JOINTS / 2), half * coil[1] / (JOINTS / 2) + sway[k], 0)) @ spin(axis, angle / JOINTS)
            hold = hold @ about(at, R)
            out.append(hold)
        return out

    def rest(self, chain, much):
        """Joint after joint comes down, or up, until the skin beyond it touches the ground."""
        chain = list(chain)
        for k in range(JOINTS):
            low = lambda R, end: min((self.rings[m] @ (R @ chain[m + 1])[2]).min() - self.spare[m] * much for m in range(k, end))
            a = chain[k][:3, :3] @ self.at[k] + chain[k][:3, 3]
            b = chain[k][:3, :3] @ self.at[k + 1] + chain[k][:3, 3]
            side = unit(np.cross(b - a, [0, 0, 1.0]))
            # nothing further up may be under the ground, but only the next bit has to reach it
            sunk = low(np.eye(4), JOINTS) < 0
            if not sunk and not much:
                continue
            end, lo, hi = (JOINTS, 0, 75) if sunk else (k + 1, -75, 0)
            for _ in range(8):
                mid = 0.5 * (lo + hi)
                lo, hi = (mid, hi) if low(about(a, spin(side, mid)), end) < 0.001 else (lo, mid)
            R = about(a, spin(side, hi * (1 if sunk else much)))
            chain[k:] = [R @ x for x in chain[k:]]
        return chain

    def pose(self, name, M, loops):
        n = len(M)
        A = M @ self.old
        hold, neck = A[:, self.d['parents'][NECK]], A[:, NECK]
        whole = np.linalg.inv(hold) @ neck
        nod = np.linalg.inv(neck) @ A[:, HEAD]
        below = [i for i in range(M.shape[1]) if i != HEAD and self.d['parents'][i] == HEAD]
        coil = curve({f: (*x, 0) for f, x in COILS.get(name, {0:(0, 0), 1:(0, 0)}).items()}, np.arange(n))
        out = np.concatenate([M, np.zeros((n, JOINTS - 1, 4, 4))], 1)
        falls = np.clip((np.arange(n) - 12) / 14, 0, 1) * (name == 'Death')
        wave = 2 * np.pi * np.arange(n) / max(n - 1, 1)
        for f in range(n):
            # a slow wave runs up the neck, and its top swings back as far as its foot swings out
            sway = [3.2 * (np.sin(wave[f] - 0.9 * k) + np.sin(0.9 * k)) * (1 if k < JOINTS / 2 else -1) if loops else 0 for k in range(JOINTS)]
            chain = self.bend(hold[f], whole[f, :3, :3], coil[f], sway)
            top = chain[-1] @ about(self.at[-1], nod[f, :3, :3])
            chain = self.rest([*chain, top], falls[f])
            # laying one bit down can push the head under again
            chain = self.rest(chain, 0)
            for j, x in zip([*self.chain, HEAD], chain):
                out[f, j] = x @ self.d['bind'][j]
            for j in below:
                out[f, j] = chain[-1] @ np.linalg.inv(A[f, HEAD]) @ A[f, j] @ self.d['bind'][j]
        P = np.einsum('vj,fjab,vb->fva', self.d['skin_w'], (out @ self.inv)[:, :, :3], np.c_[self.d['skin_v'], np.ones(len(self.d['skin_v']))], optimize=True)
        return out, P

def turned(R):
    """Axis and degrees of a turn."""
    axis = np.array([R[2, 1] - R[1, 2], R[0, 2] - R[2, 0], R[1, 0] - R[0, 1]])
    size = np.linalg.norm(axis)
    return (axis / size if size > 1e-9 else np.array([1.0, 0, 0])), np.degrees(np.arctan2(size, np.trace(R) - 1))

def main(folder):
    d = dict(np.load(folder / 'rigged.npz'))
    if 'neck' not in d:
        return
    neck = Neck(d)
    report = json.loads((folder / 'clips.json').read_text())
    for name, facts in report.items():
        M, P = neck.pose(name, np.load(folder / f'{name}.npz')['M'].astype(float), facts['loops'])
        np.savez(folder / f'{name}.npz', M=M, P=P)
        facts.update(stretched=round(strain(neck.d, P), 4), lowest_mm=round(float(P[..., 2].min()) * 1000, 1))
        print(name, facts)
    np.savez(folder / 'rigged.npz', **neck.d)
    (folder / 'clips.json').write_text(json.dumps(report))

if __name__ == '__main__':
    main(Path(sys.argv[-1]))
