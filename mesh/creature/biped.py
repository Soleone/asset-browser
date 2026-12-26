"""The rig of a body on two legs: root, body, neck, head, jaw, tail and legs, with feet that stay where they stand.
flyer.py adds wings, runner.py a chest and arms. The creature faces -Y, so its left is +X."""
import json, numpy as np
from mathutils.kdtree import KDTree
from plant import strain
from reptile import about, bend_leg, turn, unit
from weights import along as bone_shares, soften, step
FPS = 24
SIDES = {'Left': 1, 'Right': -1}
OTHER = {'Left': 'Right', 'Right': 'Left'}

class Biped:
    # what the neck and the front limbs hang from
    chest = 1
    arms = {}

    def __init__(self, folder):
        self.mesh, d = np.load(folder / 'mouth.npz'), dict(np.load(folder / 'parts.npz'))
        self.v, self.f = (self.mesh['v'].astype(float), self.mesh['f'])
        p = d['p']
        tree = KDTree(len(p))
        for i, x in enumerate(p):
            tree.insert(x, i)
        tree.balance()
        self.near = np.array([[i for _, i, _ in tree.find_n(x, 6)] for x in self.v])
        self.legs = {s: d[s + 'Leg'] for s in SIDES}
        self.hip = np.mean([j[0] for j in self.legs.values()], 0)
        self.parts = d

    def skeleton(self, middle, chest=False):
        """middle: where the body turns when nothing stands on the ground. chest: the last joint of the neck is one in the body."""
        d = self.parts
        bind = np.tile(np.eye(4), (2, 1, 1))
        bind[1, :3, 3] = middle
        self.names, self.par, self.binds = (['Root', 'Body'], [-1, 0], list(bind))
        J = d['neck_joints']
        if chest:
            self.chest = self.add('Chest', 1, J[-1], J[-2] - J[-1])
            J = J[:-1]
        n = len(J) - 1
        self.neck = []
        for k in range(n, 0, -1):
            self.neck.append(self.add(f'Neck{n - k + 1}', self.neck[-1] if self.neck else self.chest, J[k], J[k - 1] - J[k]))
        self.head = self.add('Head', self.neck[-1], J[0], d['snout'] - J[0])
        self.jaw = self.add('Jaw', self.head, self.mesh['hinge'], d['snout'] - self.mesh['hinge'])
        T = d['tail_joints']
        self.tail = []
        for k in range(len(T) - 1):
            self.tail.append(self.add(f'Tail{k + 1}', self.tail[-1] if self.tail else 1, T[k], T[k + 1] - T[k]))
        self.leg_bones = {s: self.limb(s, ('Thigh', 'Shin', 'Foot', 'Toes'), 1, j) for s, j in self.legs.items()}
        # how steep its back is as it stands, compared to a bird
        self.lean = np.degrees(np.arctan2(J[-1][2] - self.hip[2], self.hip[1] - J[-1][1])) - 12
        # how much each joint of its tail has to turn to stream out behind it when its back is level
        rise = [np.degrees(np.arctan2(d[2], np.hypot(*d[:2]))) for d in np.diff(T, axis=0)]
        self.trail = np.diff([0, *(-0.85 * (self.lean + np.array(rise)))])
        # where a curved tail points, seen from above
        self.tail_side = [np.degrees(np.arctan2(-d[0], abs(d[1]) + 0.01)) for d in np.diff(T, axis=0)]
        # splayed feet come closer together, and the body sinks until its legs are bent
        self.stance = {}
        self.sink = 0
        for s, j in self.legs.items():
            long, wide = (self.leg_long(j), abs(j[3][0]))
            self.stance[s] = -max(wide - max(1.15 * abs(j[0][0]), 0.6 * wide, 0.07), 0) / long
            flat = np.hypot(wide + self.stance[s] * long - abs(j[0][0]), j[3][1] - j[0][1])
            self.sink = max(self.sink, j[0][2] - j[3][2] - np.sqrt((0.93 * long) ** 2 - flat ** 2))

    def add(self, name, parent, at, way):
        m = np.eye(4)
        y = unit(way)
        x = unit(np.cross(y, [0, 0, 1.0]) if abs(y[2]) < 0.99 else np.array([1.0, 0, 0]))
        m[:3, :3] = np.stack([x, y, np.cross(x, y)], -1)
        m[:3, 3] = at
        self.names.append(name)
        self.par.append(parent)
        self.binds.append(m)
        return len(self.names) - 1

    def limb(self, side, names, parent, joints):
        """One bone from each joint to the next. Returns the first."""
        first = len(self.names)
        for k, name in enumerate(names):
            parent = self.add(side + name, parent, joints[k], joints[k + 1] - joints[k])
        return first

    def weigh(self):
        v, d, near = self.v, self.parts, self.near
        w = np.zeros((len(v), len(self.names)))
        w[:, 1] = 1
        away = lambda key: d[key][near].mean(1)
        for bones, dist, joints, wide in (([*[self.chest] * (self.chest > 1), *self.neck, self.head], away('ahead'), d['neck'][::-1], d['neck_wide'][::-1]), (self.tail, away('rear'), d['tail'], d['tail_wide'])):
            share = np.ones(len(v))
            hold = 1
            for b, at, r in zip(bones, joints, wide):
                share = np.minimum(share, step((at - dist) / (2.2 * r) + 0.5))
                w[:, b] = share
                w[:, hold] -= share
                hold = b
        np.clip(w, 0, 1, w)
        for s, b in self.leg_bones.items():
            joints, wide = (self.legs[s], d[s + 'LegWide'])
            far = away(s + 'LegAway')
            on = step((d[s + 'LegTop'] - far) / (2.5 * wide[0]) + 0.35)
            # long toes end as far from the middle of the foot as the hip
            on = np.where((v[:, 2] < joints[2][2]) & (far < 1.6 * d[s + 'LegTop']), 1, on)
            # The two halves of the body do not pull at each other's leg. A toe may cross the middle, but is nearer to its own foot.
            half = step(SIDES[s] * v[:, 0] / 0.03 + 0.2)
            own = step((away(OTHER[s] + 'LegAway') - far) / 0.04 + 0.5)
            on *= np.where(v[:, 2] < joints[1][2], own, half)
            w *= 1 - on[:, None]
            shares = bone_shares(v, joints, np.maximum(wide, 0.008), 1.1)
            # the toe that points back lies on the ground with the others
            flat = step((joints[3][2] + 0.012 - v[:, 2]) / 0.02)[:, None]
            shares = shares * (1 - flat) + flat * [0, 0, 0, 1]
            w[:, b:b + 4] += on[:, None] * shares
        for s, b in self.arms.items():
            joints, wide = (d[s + 'Arm'], d[s + 'ArmWide'])
            on = step((d[s + 'ArmTop'] - away(s + 'ArmAway')) / (3 * wide[0]) + 0.5)
            w *= 1 - on[:, None]
            w[:, b:b + 3] += on[:, None] * bone_shares(v, joints, np.maximum(wide, 0.006), 1.1)
        soften(self.v, self.f, w)
        w[:, self.jaw] = w[:, self.head] * self.mesh['jaw']
        w[:, self.head] *= 1 - self.mesh['jaw']
        np.put_along_axis(w, np.argsort(w, 1)[:, :-4], 0, 1)
        self.w = w / w.sum(1, keepdims=True)

    def regions(self, trunk):
        """Which points of the skin are the body, held by these bones, its front, its tail and its toes."""
        self.trunk = np.flatnonzero(self.only(trunk) > 0.9)[::2]
        self.front = np.flatnonzero(self.only([*self.neck, self.head, self.jaw]) > 0.6)[::2]
        self.rear = [np.flatnonzero(self.only([b]) > 0.5)[::2] for b in self.tail]
        self.ends = np.concatenate([self.front, *self.rear])
        self.toes = {s: np.flatnonzero(self.only([b + 3]) > 0.5) for s, b in self.leg_bones.items()}

    def only(self, bones):
        return self.w[:, bones].sum(1)

    def skin(self, A, ids=slice(None)):
        T = (self.w[ids] @ A[:, :3].reshape(len(A), 12)).reshape(-1, 3, 4)
        return np.einsum('vab,vb->va', T[..., :3], self.v[ids]) + T[..., 3]

    def pose(self, c, steps=None):
        """steps: how far each foot is from its place, as (out, back, up, toes down). Returns the joints, the skin and how far a foot misses its place."""
        A = np.tile(np.eye(4), (len(self.names), 1, 1))
        pitch, yaw, roll = c['turn']
        pitch += c['level'] * self.lean
        middle = self.bind[1, :3, 3]
        pivot = c['air'] * middle + (1 - c['air']) * np.array([0, *self.hip[1:]])
        A[1] = about(pivot, turn(0, yaw, 0) @ turn(pitch, 0, 0) @ turn(0, 0, roll))
        A[1, :3, 3] += np.array(c['move']) * self.long
        A[1, 2, 3] -= (1 - c['air']) * self.sink
        self.bend(A, c, 0, np.zeros(len(self.tail)))
        upper = [i for i in range(1, len(self.names)) if not any(b <= i < b + 4 for b in self.leg_bones.values())]
        place = {}
        for s, j in self.legs.items():
            out, back, up, _ = steps[s] if steps else (0, 0, 0, 0)
            sign, long = (1 if s == 'Left' else -1, self.leg_long(j))
            place[s] = j[3] + np.array([sign * (out + self.stance[s]), back, up]) * long
        if c.get('hang'):
            feet = np.mean([A[1, :3, :3] @ (j[0] + self.leg_long(j) * np.array([0, 0, -c['leg'][1]])) + A[1, :3, 3] for j in self.legs.values()], 0)
            A[upper, :3, 3] -= feet
        else:
            for _ in range(12):
                A[upper, 2, 3] += max(-self.skin(A, self.trunk)[:, 2].min(), 0)
                pull = np.zeros(3)
                for s, j in self.legs.items():
                    if c['air'] == 0 and not (steps and steps[s][2]):
                        r = place[s] - A[1, :3, :3] @ j[0] - A[1, :3, 3]
                        pull += 0.5 * unit(r) * max(np.linalg.norm(r) - 0.96 * self.leg_long(j), 0)
                A[upper, :3, 3] += pull
                if not pull.any():
                    break
            # neither its beak nor its tail goes into the ground
            lift, lifts = 0, np.zeros(len(self.tail))
            while lift < 84 and self.skin(A, self.front)[:, 2].min() < -0.004:
                lift += 6
                self.bend(A, c, lift, lifts)
            self.lay_tail(A, c, lift, lifts)
            A[upper, 2, 3] += max(-0.004 - self.skin(A, self.ends)[:, 2].min(), 0)
        miss = 0
        for s, j in self.legs.items():
            sign, b, long = (1 if s == 'Left' else -1, self.leg_bones[s], self.leg_long(j))
            back, down, out = c['leg']
            hip = A[1, :3, :3] @ j[0] + A[1, :3, 3]
            hung = A[1, :3, :3] @ (j[0] + long * np.array([sign * out, back + sign * c.get('kick', 0), -down])) + A[1, :3, 3]
            goal = (1 - c['air']) * place[s] + c['air'] * hung
            tilt = steps[s][3] if steps else 0
            toes = c['air'] * c['toe'] + (1 - c['air']) * tilt
            near = np.linalg.norm(goal - hip) / np.linalg.norm(j[3] - j[0])
            fold = np.clip((1 - near) * 95, -12, 55) * (1 - c['air']) + c['air'] * (np.clip((1 - near) * 95, -12, 60) - 0.35 * c['toe'])
            u, _, x = np.linalg.svd((1 - c['air']) * np.eye(3) + c['air'] * A[1, :3, :3])
            R = u @ x
            toe = R @ turn(toes, 0, 0)
            for _ in range(4):
                # it stands up on its toes when its leg is too short
                for more in range(0, 80, 5):
                    foot = R @ turn(-fold + 0.6 * tilt + more, 0, 0)
                    heel = goal + foot @ (j[2] - j[3])
                    if np.linalg.norm(heel - hip) < 0.995 * (np.linalg.norm(j[1] - j[0]) + np.linalg.norm(j[2] - j[1])):
                        break
                (thigh, shin), knee, ankle, off = bend_leg(j[:3], hip, heel)
                ball = ankle + foot @ (j[3] - j[2])
                for k, (T, was, now) in enumerate(((thigh, j[0], hip), (shin, j[1], knee), (foot, j[2], ankle), (toe, j[3], ball))):
                    A[b + k, :3, :3] = T
                    A[b + k, :3, 3] = now - T @ was
                low = 0 if c.get('hang') else -self.skin(A, self.toes[s])[:, 2].min() - 0.004
                if low < 0.001:
                    break
                goal[2] += low
            if c['air'] == 0 and not (steps and steps[s][2]):
                miss = max(miss, off)
        P = self.finish_pose(A, c)
        if c['air'] and not c.get('hang'):
            # it lies on the ground, not in it
            low = max(-0.004 - P[:, 2].min(), 0)
            A[1:, 2, 3] += low
            P[:, 2] += low
        return A, P, miss

    def lay_tail(self, A, c, lift, lifts):
        """Lifts each joint of the tail just out of the ground. A limp tail hangs down until it lies there."""
        def clear(k, up):
            lifts[k:] = up
            self.bend(A, c, lift, lifts)
            return self.skin(A, self.rear[k])[:, 2].min() >= -0.004
        for k in range(len(self.tail)):
            up = -90 * c['limp']
            if not len(self.rear[k]) or clear(k, up):
                continue
            while up < 84 and not clear(k, up + 6):
                up += 6
            low, high = up, up + 6
            for _ in range(3):
                mid = 0.5 * (low + high)
                low, high = (low, mid) if clear(k, mid) else (mid, high)
            clear(k, high)
        # no sharp bend where it starts to rise
        for k in range(len(self.tail) - 2, -1, -1):
            lifts[k] = max(lifts[k], lifts[k + 1] - 20)
        self.bend(A, c, lift, lifts)

    def bend(self, A, c, lift, lifts):
        """Chest, neck, head, jaw and tail. lift, lifts: how much higher the neck and each joint of the tail are held than asked for."""
        hold = self.chest
        if hold > 1:
            A[hold] = A[1] @ about(self.bind[hold, :3, 3], turn(*c['chest'], 0))
        for k, b in enumerate(self.neck):
            p, y = c['necks'][k]
            p -= 0.5 * c['level'] * self.lean + lift
            A[b] = A[hold] @ about(self.bind[b, :3, 3], turn(p / len(self.neck), y / len(self.neck), 0))
            hold = b
        A[self.head] = A[hold] @ about(self.bind[self.head, :3, 3], turn(c['head'][0] - 0.4 * c['level'] * self.lean, c['head'][1], 0))
        A[self.jaw] = A[self.head] @ about(self.bind[self.jaw, :3, 3], turn(c['jaw'], 0, 0))
        hold = 1
        for k, b in enumerate(self.tail):
            up, left = c['tails'][k]
            up = up / len(self.tail) + c['level'] * self.trail[k] + lifts[k] - (lifts[k - 1] if k else 0)
            side = self.tail_side[k]
            A[b] = A[hold] @ about(self.bind[b, :3, 3], turn(0, side - left / len(self.tail), 0) @ turn(up, 0, 0) @ turn(0, -side, 0))
            hold = b

    def finish_pose(self, A, c):
        """Skin the final pose, placing wings on bodies that have them."""
        return self.skin(A)

    def leg_long(self, j):
        return np.linalg.norm(j[1] - j[0]) + np.linalg.norm(j[2] - j[1]) + np.linalg.norm(j[3] - j[2])

    def trailing(self, poses, loops=False):
        """Each joint of the neck and the tail follows a little later than the one before it."""
        n = np.arange(len(poses))
        last = len(poses) - 1
        before = lambda x, k: x[(n - k) % last if loops else np.maximum(n - k, 0)]
        neck, tail = (np.array([p[key] for p in poses], float) for key in ('neck', 'tail'))
        pitch = np.array([p['turn'][0] for p in poses], float)
        yaw = np.array([p['turn'][1] for p in poses], float)
        necks = np.stack([before(neck, min(k, 2)) for k in range(len(self.neck))], 1)
        # a long tail drags behind the turns of the body
        drag = lambda k: 0.8 * np.stack([before(pitch, k) - before(pitch, k + 4), before(yaw, k + 4) - before(yaw, k)], 1) * min(len(self.tail) / 6, 1)
        tails = np.stack([before(tail, k) + np.clip(drag(k), -60, 60) for k in range(max(len(self.tail), 1))], 1)
        return [dict(p, necks=a, tails=b) for p, a, b in zip(poses, necks, tails)]

    def clip(self, poses, loops=False):
        """The joints and the skin for each frame, no speed, and how far a foot misses its place."""
        A, P, miss = zip(*(self.pose(p, {s: p[s] for s in SIDES} if 'Left' in p else None) for p in self.trailing(poses, loops)))
        return A, P, 0, max(miss)

    def stride(self, G, reach, body):
        """One step of each foot. G: its frames, duty (the share of the time a foot stands), lift, and tuck, how far a lifted foot hangs its toes.
        body: the pose of everything else at a share of the clip."""
        frames, duty, n = ([], G['duty'], G['frames'])
        long = np.mean([self.leg_long(j) for j in self.legs.values()])
        for f in range(n + 1):
            steps, t = ({}, f / n)
            for s in SIDES:
                phase = (t + 0.5 * (s == 'Right')) % 1
                if phase < duty:
                    steps[s] = (0, reach * (phase / duty - 0.5), 0, 0)
                else:
                    u = (phase - duty) / (1 - duty)
                    slow = reach / duty * (1 - duty)
                    back = reach * (0.5 - (3 * u * u - 2 * u ** 3)) + slow * (u * (1 - u) ** 2 + u * u * (u - 1))
                    steps[s] = (0, back, max(G['lift'] * np.sin(np.pi * u ** 0.85) ** 1.3, 1e-6), G['tuck'] * np.sin(np.pi * u) ** 1.2 * (1 - u))
            frames.append((body(t), steps))
        done = [self.pose(c, s) for c, s in zip(self.trailing([c for c, _ in frames], True), [s for _, s in frames])][:-1]
        A, P, miss = zip(*done)
        return A, P, reach * long / duty * FPS / n, max(miss)

    def longest_stride(self, G, body):
        """As long as its legs allow."""
        for k in (1, 0.88, 0.76, 0.64, 0.52, 0.4, 0.28):
            clip = self.stride(G, k * G['reach'], body)
            if clip[3] < 0.001:
                break
        return clip

    def reach_down(self, poses, at):
        """Bends the creature just as far as its snout needs to touch the ground in the frame at."""
        down = max(poses, key=lambda p: p['neck'][0])['neck'][0]
        bent = lambda k, sink=0: [dict(p, move=(p['move'][0], p['move'][1], p['move'][2] - sink * p['neck'][0] / down), turn=(k * p['turn'][0], *p['turn'][1:]), neck=(k * p['neck'][0], p['neck'][1]), head=(k * p['head'][0], p['head'][1])) for p in poses]
        front = np.flatnonzero(self.w[:, self.head] > 0.9)
        def low(k):
            A, P, _ = self.pose(self.trailing(bent(*k))[at])
            return self.skin(A, front)[:, 2].min(), P[:, 2].min()
        # a short neck needs bent legs too
        tries = [(k, 0) for k in np.arange(0.3, 1.1, 0.1)] + [(1, sink) for sink in np.arange(0.04, 0.4, 0.04)]
        for k, more in zip(tries, tries[1:]):
            # or as far as its body allows
            if low(k)[0] < 0.015 or low(more)[1] < -0.02:
                break
        print('eats with', k)
        return bent(*k)

    def write(self, folder, clips, loops, face):
        """Saves the rig and the clips. face: the triangles whose stretching counts."""
        d = dict(names=np.array(self.names), parents=np.array(self.par), bind=self.bind, skin_v=self.v, skin_f=self.f, skin_w=self.w, fused=np.zeros((0, 3), int))
        np.savez(folder / 'rigged.npz', **d)
        rest, report = (dict(d, skin_f=self.f[face]), {})
        for name, (A, P, speed, off) in clips.items():
            P = np.array(P)
            np.savez(folder / f'{name}.npz', M=np.array(A) @ self.bind, P=P)
            report[name] = dict(frames=len(P), loops=name in loops, metres_per_second=round(float(speed), 3),
                slip_mm=round(float(off) * 1000, 2), stretched=round(strain(rest, P), 4), lowest_mm=round(float(P[..., 2].min()) * 1000, 1))
            print(name, report[name])
        (folder / 'clips.json').write_text(json.dumps(report))
