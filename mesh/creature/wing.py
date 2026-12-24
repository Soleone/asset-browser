"""A wing with an arm inside and feathers or skin behind it, that beats, bends and folds. For birds, bats and dragons.
Seen from above it is flat: a is how far a point is out from the shoulder towards the tip of the wing, b how far back."""
import numpy as np
from mathutils.kdtree import KDTree
from reptile import unit
from weights import step
FINGERS = 4
BONES = ('UpperArm', 'ForeArm', *(f'Finger{k + 1}{end}' for k in range(FINGERS) for end in ('', 'Tip')), 'Fan')
# Where each part points when the wing is folded, in degrees from straight out (0) to straight back (90): the upper arm,
# the lower arm, the fingers from the front one, and the fan at the elbow.
FOLDED = {'feathers': (72, -48, 82, 80, 78, 75, 70), 'skin': (62, -58, 84, 92, 100, 108, 112)}

def turn_about(axis, degrees):
    x, y, z = unit(axis)
    K = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    a = np.radians(degrees)
    return np.eye(3) + np.sin(a) * K + (1 - np.cos(a)) * K @ K

def about(o, R):
    M = np.eye(4)
    M[:3, :3] = R
    M[:3, 3] = o - R @ o
    return M

class Wing:

    def __init__(self, q, sign, start, kind):
        """q: the points of the wing at rest. start: how far from the middle of the body it begins."""
        self.sign, self.start, self.kind = (sign, start, kind)
        off = q - np.median(q[sign * q[:, 0] < start + 0.045], 0)
        self.normal = np.linalg.svd(off - off.mean(0), full_matrices=False)[2][2]
        far = np.linalg.norm(off, axis=1)
        way = off[far > np.percentile(far, 99.5)].mean(0)
        self.out = unit(way - self.normal * (way @ self.normal))
        self.back = np.cross(self.normal, self.out)

        def thick(q, x):
            """Where the middle of each strip is, and how thick the wing is there."""
            k = np.floor(x / 0.02).astype(int)
            strips = [q[k == j] for j in np.unique(k) if (k == j).sum() > 5]
            return np.array([np.median(z, 0) for z in strips]), np.array([np.ptp(np.percentile(z @ self.normal, [5, 95])) for z in strips])
        # the arm is in the thick edge, in front
        a = off @ self.out
        side = 0
        for lo in np.arange(0.25, 0.7, 0.05):
            piece = q[abs(a / a.max() - lo) < 0.03]
            spots, h = thick(piece, piece @ self.back)
            b = spots @ self.back
            side += np.polyfit(b[1:-1], h[1:-1], 1)[0]
        self.back *= -np.sign(side)
        self.normal = np.cross(self.out, self.back) * sign
        inner = q[sign * q[:, 0] < start + 0.045]
        spots, h = thick(inner, inner @ self.back)
        self.shoulder = spots[h[:max(len(h) * 45 // 100, 1)].argmax()]
        self.shoulder[0] = sign * (start + 0.01)
        off = q - self.shoulder
        self.frame = np.stack([self.out, self.back, self.normal], -1)
        a, b, _ = (off @ self.frame).T
        self.long = a.max()
        bins = np.linspace(0, self.long, 41)
        edge = np.array([np.percentile(b[(a >= lo) & (a < hi)], 2) if ((a >= lo) & (a < hi)).sum() > 3 else np.nan for lo, hi in zip(bins, bins[1:])])
        mid = (bins[1:] + bins[:-1]) / 2
        edge = np.interp(mid, mid[np.isfinite(edge)], edge[np.isfinite(edge)])
        hand = (mid > 0.3 * self.long) & (mid < 0.62 * self.long)
        i = np.flatnonzero(hand)[edge[hand].argmin()]
        self.wrist = np.array([mid[i], edge[i] + 0.025 * self.long])
        j = i // 2
        self.elbow = np.array([mid[j], max(edge[j] + 0.07 * self.long, self.wrist[1] / 2 + 0.05 * self.long)])
        tip = np.array([self.long, b[a > 0.985 * self.long].mean()])

        def end(root, angle):
            """The farthest point of the wing in that direction."""
            to = np.c_[a, b] - root
            r = np.linalg.norm(to, axis=1)
            near = abs((np.degrees(np.arctan2(to[:, 1], to[:, 0])) - angle + 180) % 360 - 180) < 6
            r = np.percentile(r[near], 99) if near.sum() > 5 else 0.2 * self.long
            return root + max(r, 0.12 * self.long) * np.array([np.cos(np.radians(angle)), np.sin(np.radians(angle))])
        first = np.degrees(np.arctan2(*(tip - self.wrist)[::-1]))
        # each bone behind the arm: where it starts and ends
        self.rays = [(self.wrist, tip), *((self.wrist, end(self.wrist, first + (92 - first) * k / (FINGERS - 1))) for k in range(1, FINGERS)), (self.elbow, end(self.elbow, 92))]
        self.angle = np.array([np.degrees(np.arctan2(*(e - s)[::-1])) for s, e in [(np.zeros(2), self.elbow), (self.elbow, self.wrist), *self.rays]])
        # leave the front edge of the body where it is
        self.body_ray = (np.zeros(2), np.array([0, 1.0]))

    def at(self, place):
        return self.shoulder + self.frame[:, :2] @ place

    def bind(self):
        """Where each bone is at rest, and which of them holds it: -1 is the body."""
        starts = [np.zeros(2), self.elbow]
        ends = [self.elbow, self.wrist]
        holds = [-1, 0]
        for root, end in self.rays[:-1]:
            starts += [root, (root + end) / 2]
            ends += [end, end]
            holds += [1, len(holds)]
        starts.append(self.elbow)
        ends.append(self.rays[-1][1])
        holds.append(0)
        out = []
        for s, e in zip(starts, ends):
            m = np.eye(4)
            y = unit(self.frame[:, :2] @ (e - s))
            x = unit(np.cross(y, self.normal))
            m[:3, :3] = np.stack([x, y, np.cross(x, y)], -1)
            m[:3, 3] = self.at(s)
            out.append(m)
        return out, holds

    def shares(self, v):
        """How much of each point of the wing follows each bone, with the body first."""
        a, b, _ = ((v - self.shoulder) @ self.frame).T
        q = np.c_[a, b]
        w = np.zeros((len(v), 1 + len(BONES)))

        def side(ray):
            s, e = ray
            d = unit(e - s)
            return d[0] * (q[:, 1] - s[1]) - d[1] * (q[:, 0] - s[0])
        rays = [*self.rays, self.body_ray]
        off = np.array([side(r) for r in rays])
        # how far each point is on its way from one ray to the next one
        place = np.zeros(len(v))
        for k in range(len(rays) - 1):
            t = np.clip(off[k], 0, None) / np.maximum(np.clip(off[k], 0, None) + np.clip(-off[k + 1], 0, None), 1e-9)
            place = np.where((off[k] > 0) & (place >= k), k + t, place)
        # behind the elbow, and in front of the body, the skin belongs to the last ones
        lo = np.minimum(place.astype(int), len(rays) - 2)
        t = place - lo
        t = np.where(self.kind == 'feathers', step(t), t)
        for k in range(len(rays)):
            share = np.where(lo == k, 1 - t, 0) + np.where(lo + 1 == k, t, 0)
            if k == len(rays) - 1:
                w[:, 0] += share
            elif k == FINGERS:
                w[:, len(BONES)] += share
            else:
                s, e = rays[k]
                u = (q - s) @ unit(e - s) / np.linalg.norm(e - s)
                bent = step((u - 0.35) / 0.3)
                w[:, 3 + 2 * k] += share * (1 - bent)
                w[:, 4 + 2 * k] += share * bent
        # the arm itself is stiff
        arm = np.zeros((len(v), 2))
        gap = np.full(len(v), 9.0)
        for k, (s, e) in enumerate(((np.zeros(2), self.elbow), (self.elbow, self.wrist))):
            d = e - s
            u = np.clip((q - s) @ d / (d @ d), 0, 1)
            r = np.linalg.norm(q - s - u[:, None] * d, axis=1)
            # what is in front of the arm belongs to it
            r = np.where((side((s, e)) < 0) & (u > 0) & (u < 1), 0.3 * r, r)
            arm[:, k] = 1 / np.maximum(r, 1e-3) ** 3
            gap = np.minimum(gap, r)
        arm /= arm.sum(1, keepdims=True)
        on = 1 - step((gap - 0.025 * self.long) / (0.09 * self.long))
        # past the wrist is the hand
        on *= 1 - step(((q - self.wrist) @ unit(self.wrist - self.elbow) + 0.03 * self.long) / (0.06 * self.long))
        w *= 1 - on[:, None]
        w[:, 1:3] += on[:, None] * arm
        held = step((self.sign * v[:, 0] - self.start) / 0.07)
        w *= held[:, None]
        w[:, 0] += 1 - held
        return w

    def pose(self, up, back, twist, fold, bend):
        """The turn of each bone while the body stands still. up: how far the wing points up; back: how far it is swept;
        twist: how far its front edge is up; fold: 0 is open, 1 folded; bend: how far the hand hangs behind the beat.
        A folded wing lies on its side against the body, as deep as the last search allowed."""
        s = self.sign
        goal = np.array([up, back, twist]) * (1 - fold) + np.array(self.folded) * fold
        u, k, t = np.radians(goal)
        out = np.array([s * np.cos(u) * np.cos(k), np.cos(u) * np.sin(k), np.sin(u)])
        top = np.array([-s * np.sin(u), 0, np.cos(u)])
        behind = unit(np.cross(top, out)) * s
        frame = turn_about(out, -s * goal[2]) @ np.stack([out, behind, np.cross(out, behind) * s], -1)
        rest = self.frame
        target = np.array(FOLDED[self.kind])
        spin = fold * (target - self.angle)
        R = []
        for i, a in enumerate(spin):
            c, z = np.cos(np.radians(a)), np.sin(np.radians(a))
            flat = np.array([[c, -z, 0], [z, c, 0], [0, 0, 1]])
            k = i - 2
            drop = -bend * (1 if 0 <= k < FINGERS else 0.35 if i == 1 or k == FINGERS else 0)
            c, z = np.cos(np.radians(drop)), np.sin(np.radians(drop))
            hang = np.array([[c, 0, -z], [0, 1, 0], [z, 0, c]])
            # folded feathers lie on top of each other
            c, z = np.cos(np.radians(1.6 * fold * (k - 1.5) * (k >= 0))), np.sin(np.radians(1.6 * fold * (k - 1.5) * (k >= 0)))
            over = np.array([[1, 0, 0], [0, c, -z], [0, z, c]])
            R.append((frame @ hang @ over @ flat @ rest.T, frame @ hang @ hang @ over @ flat @ rest.T))
        out = []
        A = [about(self.shoulder, R[0][0])]
        # a folded wing moves in towards the body
        A[0][0, 3] -= s * fold * self.tuck
        elbow = A[0][:3, :3] @ self.at(self.elbow) + A[0][:3, 3]
        put = lambda turned, rest_, now: np.block([[turned, (now - turned @ rest_)[:, None]], [np.zeros(3), 1]])
        A.append(put(R[1][0], self.at(self.elbow), elbow))
        wrist = A[1][:3, :3] @ self.at(self.wrist) + A[1][:3, 3]
        for k, (root, end) in enumerate(self.rays[:-1]):
            A.append(put(R[2 + k][0], self.at(root), wrist))
            middle = self.at((root + end) / 2)
            A.append(put(R[2 + k][1], middle, A[-1][:3, :3] @ middle + A[-1][:3, 3]))
        A.append(put(R[-1][0], self.at(self.elbow), elbow))
        return A

    def folds(self, v, w, body, normals):
        """How well each way to fold keeps the wing out of the body and close to it: (up, back, twist), how far in, and a cost."""
        ids = np.flatnonzero(w[:, 0] < 0.05)
        ids = ids[::len(ids) // 220 + 1]
        q, w = v[ids], w[ids]
        near = KDTree(len(body))
        for i, x in enumerate(body):
            near.insert(x, i)
        near.balance()
        costs = {}
        ups = range(-80, -39, 10) if self.kind == 'feathers' else range(50, 91, 10)
        for up in ups:
            for back in range(-10, 21, 6):
                for twist, self.tuck in ((a, b) for a in (-20, -10, 0, 10, 20) for b in (0, 0.02, 0.04)):
                    self.folded = (up, back, twist)
                    A = np.array([np.eye(4), *self.pose(0, 0, 0, 1, 0)])
                    P = np.einsum('vj,jab,vb->va', w, A[:, :3], np.c_[q, np.ones(len(q))])
                    inside, off = 0, 0
                    for x in P:
                        c, i, d = near.find(x)
                        depth = (np.array(c) - x) @ normals[i]
                        inside += max(depth + 0.006, 0) if d < 0.12 else 0
                        off += d
                    over = np.maximum(0.01 - self.sign * P[:, 0], 0).sum()
                    low = np.maximum(0.05 - P[:, 2], 0).sum()
                    costs[self.folded, self.tuck] = 12 * inside + 0.6 * off + 8 * over + 10 * low
        return costs

def fold_alike(wings, costs):
    """Both wings fold the way that suits them best together."""
    best = min(costs[0], key=lambda k: sum(c[k] for c in costs))
    for wing in wings:
        wing.folded, wing.tuck = best
    print('folds', best, [round(float(c[best]), 1) for c in costs])
