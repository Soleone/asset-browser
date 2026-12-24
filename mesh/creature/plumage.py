"""Builds the feathers or the skin of a wing around the bones of wing.py, and paints them in the colors of the wings that came with
the mesh. Those are one lumpy sheet, which neither folds nor looks right from above."""
import numpy as np
from weights import step
from wing import ARM, PRIMARIES, SECONDARIES, TIPS, bones
# The share of the texture the wings get, beside what the body has.
SIZE = 2048
way = lambda angle: np.stack([np.cos(np.radians(angle)), np.sin(np.radians(angle))], -1)

class Mesh:
    """Sheets of points: where they are (out, back, up, in wing lengths), where in the texture, and which bones hold them."""

    def __init__(self, kind):
        self.names = [b[0] for b in bones(kind)]
        self.p, self.uv, self.w, self.f, self.n = [], [], [], [], 0
        self.rim = None

    def hold(self, shape, **shares):
        w = np.zeros((*shape, 1 + len(self.names)))
        for name, share in shares.items():
            w[..., 0 if name == 'Body' else 1 + self.names.index(name)] = share
        return w

    def sheet(self, p, uv, w, up=True):
        m, n = p.shape[:2]
        i = np.arange(m * n).reshape(m, n) + self.n
        a, b, c, d = i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]
        f = np.stack([np.stack([a, b, c], -1), np.stack([a, c, d], -1)]).reshape(-1, 3)
        self.f.append(f if up else f[:, ::-1])
        for old, new in ((self.p, p), (self.uv, uv), (self.w, w)):
            old.append(np.broadcast_to(new, (m, n, new.shape[-1])).reshape(m * n, -1))
        self.n += m * n
        return i

    def shoulder(self, ring, first, onto, uv):
        """The skin between the body and the first ring of the arm, whose points are the ones from first on. It widens towards the body, and each part of it goes along with the arm as far as it is out.
        onto: the nearest places on the body; uv: where in the texture, by how far out and how far around."""
        aside = ring - ring.mean(0)
        aside[:, 0] = 0
        aside /= np.linalg.norm(aside, axis=1, keepdims=True)
        # it reaches further back than forward, and there it runs down under the feathers
        behind = np.maximum(aside[:, 1:2], 0)
        # looked for from outside, or it lands on the spikes of a back
        rim = onto(ring * [0, 1, 1] + [0.06, 0, 0] + aside * (0.06 + 0.05 * behind) - behind * [0, 0, 0.03])
        corner = np.c_[np.minimum(rim[:, 0].mean() + 0.02, ring[:, 0] - 0.03), ring[:, 1:]] - behind * [0, 0, 0.03]
        t = np.linspace(0, 1, 8)[:, None]
        p = ((1 - t) ** 2)[..., None] * rim + (2 * t * (1 - t))[..., None] * corner + (t ** 2)[..., None] * ring
        turn = np.linspace(0, 1, len(ring))
        hold = self.hold((len(t), 1), Body=1 - step(t / 0.6), UpperArm=step((t - 0.35) / 0.65))
        hold[..., 1 + self.names.index('Shoulder')] = 1 - hold.sum(-1)
        i = self.sheet(p[:-1], np.stack(np.broadcast_arrays(*uv(t, turn)), -1)[:-1], hold[:-1], False)
        self.rim, last, arm = i[0], i[-1], np.arange(len(ring)) + first
        self.f.append(np.concatenate([np.stack([last[:-1], arm[1:], arm[:-1]], -1), np.stack([last[:-1], last[1:], arm[1:]], -1)]))

    def done(self):
        """Points, places in the texture, holds, triangles, and which points lie on the body."""
        return *(np.concatenate(x) for x in (self.p, self.uv, self.w, self.f)), self.rim

# Where each part is in the texture, from 0 to 1: left, bottom, width, height.
BOX = {'feathers': dict(flight=(0, 0, 1, 0.5), coverts=(0, 0.5, 1, 0.25), arm=(0, 0.75, 1, 0.25)), 'skin': dict(skin=(0, 0, 1, 0.64), arm=(0, 0.64, 1, 0.36))}

def flight():
    """The long feathers from the tip of the wing to the body: where each starts, its angle, length and width, and the two bones that hold it with the share of the second."""
    shoulder, elbow, wrist, hand = ARM['feathers']
    out = []
    lengths = (0.31, 0.37, 0.395, 0.395, 0.385, 0.37, 0.355, 0.345, 0.335, 0.33)
    for k, t in enumerate(np.linspace(0, 1, 10)):
        x = t * (PRIMARIES - 1)
        i = min(int(x), PRIMARIES - 2)
        out.append((hand + t * (wrist - hand), 4 + 68 * t, lengths[k], 0.05 + 0.006 * t, (f'Primary{i + 1}', f'Primary{i + 2}', x - i), k < 6))
    for t in (np.arange(12) + 0.7) / 12.2:
        x = t * (SECONDARIES - 1)
        i = min(int(x), SECONDARIES - 2)
        out.append((wrist + t * (elbow - wrist), 75 + 15 * t, 0.33 - 0.01 * t, 0.058, (f'Secondary{i + 1}', f'Secondary{i + 2}', x - i), False))
    for t in (np.arange(6) + 0.6) / 6:
        out.append((elbow + t * (shoulder - elbow), 91 + 6 * t, 0.33 - 0.03 * t, 0.066, (f'Secondary{SECONDARIES}', 'Tertial', min(2 * t, 1)), False))
    return out
# The shorter feathers over the start of the long ones, three rows above and one below: length, how far ahead they start, how high
# they lie, and how light they are.
COVERTS = ((0.52, 0.012, 0.007, 1.0), (0.36, 0.018, 0.014, 1.08), (0.25, 0.030, 0.029, 1.14), (0.42, 0.012, -0.007, 0.9))
# how much higher each feather lies than the one outside of it
LAYER = 0.0022
# how far out the arm comes out of the shoulder, and which share of the texture of the arm that has
ROOT, SHARE = 0.11, 0.25

def height(a):
    """How high the feathers lie that far out from the shoulder."""
    f = flight()
    return np.interp(a, [x[0][0] for x in f][::-1], LAYER * np.arange(len(f))[::-1])

def feather(mesh, start, angle, long, wide, lift, box, hold, slot=False, curl=0.05, rows=7):
    """One feather: a thin leaf with a ridge along the middle, closed on both sides. slot: narrow towards its tip."""
    u = np.r_[np.linspace(0, 0.82, rows - 3), 0.92, 0.98, 1]
    half = 0.5 * wide * np.interp(u, [0, 0.1, 0.25, 0.82, 0.92, 0.98, 1], [0.25, 0.7, 1, 1, 0.8, 0.42, 0.06])
    if slot:
        half *= 1 - 0.42 * step((u - 0.4) / 0.25)
    # the front half of a feather is the narrow one
    side = np.array([-0.75, 0, 1.25])
    d, across = way(angle), way(angle + 90)
    flat = start + long * u[:, None, None] * d + (half[:, None] * side)[..., None] * across
    # its front edge lies on the one outside of it, and its end curves down
    z = lift - 0.10 * half[:, None] * side - curl * long * u[:, None] ** 2
    ridge = np.array([0, 1, 0]) * 0.05 * half[:, None]
    x, y, w, h = box
    uv = np.stack(np.broadcast_arrays(x + w * (0.5 + 0.46 * side * (half / half.max())[:, None] / 1.25), (y + h * (0.02 + 0.96 * u))[:, None]), -1)
    for up in (1, 0):
        mesh.sheet(np.dstack([flat, z + ridge * (1 if up else -0.4)]), uv, hold, bool(up))

def cell(box, k, n):
    x, y, w, h = box
    return x + w * k / n, y, w / n, h

def front(a):
    """The front edge of a feathered wing, and the line along which its long feathers start."""
    joints = ARM['feathers']
    return np.interp(a, [-0.04, 0.10, 0.45, 0.56, 0.66], [-0.032, -0.045, -0.068, -0.05, -0.004]), np.interp(a, [0, *joints[1:, 0]], [0.02, *joints[1:, 1]])

def feathered(onto):
    mesh, boxes = Mesh('feathers'), BOX['feathers']
    all_ = flight()
    for k, (start, angle, long, wide, (one, two, t), slot) in enumerate(all_):
        hold = mesh.hold((1, 1), **{one: 1 - t}) + mesh.hold((1, 1), **{two: t})
        z = LAYER * k
        feather(mesh, start, angle, long, wide, z, cell(boxes['flight'], k, len(all_)), hold, slot)
        for row, (size, ahead, lift, _) in enumerate(COVERTS):
            feather(mesh, start - ahead * way(angle), angle, size * long, 1.04 * wide, z + lift * min(1, 0.45 + 0.05 * k, 0.3 + start[0] / 0.15), cell(boxes['coverts'], 4 * k + row, 4 * len(all_)), hold, rows=5, curl=0.08)
    # the arm inside its small feathers: a ring across the wing at each place along it
    a = np.array([ROOT, 0.16, 0.21, 0.26, 0.31, 0.36, 0.41, 0.45, 0.49, 0.54, 0.59, 0.64, 0.665])
    lead, line = front(a)
    back = line + np.interp(a, [0, 0.45, 0.66], [0.075, 0.05, 0.015])
    thick = np.interp(a, [ROOT, 0.21, 0.45, 0.60, 0.665], [0.043, 0.036, 0.024, 0.014, 0.002])
    turn = np.linspace(0, 2 * np.pi, 13)
    # a round front edge and a thin back edge that stays under the feathers
    chord = 0.5 - 0.5 * np.cos(turn)
    bulge = np.where(turn <= np.pi, 1, -0.75) * 1.7 * np.sqrt(chord) * (1 - chord) ** 0.9
    b = lead[:, None] + chord * (back - lead)[:, None]
    p = np.dstack([np.broadcast_to(a[:, None], b.shape), b, height(a)[:, None] + 0.004 + bulge * thick[:, None] - 0.022 * chord ** 3])
    x, y, w, h = boxes['arm']
    uv = np.stack(np.broadcast_arrays(x + w * (SHARE + (0.99 - SHARE) * (a - ROOT) / np.ptp(a))[:, None], y + h * (0.02 + 0.96 * turn / (2 * np.pi))), -1)
    elbow, wrist = ARM['feathers'][1:3]
    # the skin in front of the elbow bends over a wider stretch than the elbow itself
    room = 0.05 + 0.6 * np.clip(elbow[1] - b, 0, None)
    fore = step((p[..., 0] - elbow[0]) / (2 * room) + 0.5)
    hand = step((p[..., 0] - wrist[0]) / 0.09 + 0.5)
    i = mesh.sheet(p, uv, mesh.hold(b.shape, UpperArm=1 - fore, ForeArm=fore * (1 - hand), Hand=fore * hand), False)
    mesh.shoulder(p[0], i[0, 0], onto, lambda t, turn: (x + w * SHARE * t, y + h * (0.02 + 0.96 * turn)))
    return mesh.done()

def tube(mesh, line, thick, box, hold, flat=1.0, sides=9, low=0.02):
    """A limb around a line of points: (out, back, up). low: where in its part of the texture it starts."""
    d = np.gradient(line, axis=0)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    aside = np.cross(np.array([0, 0, 1.0]), d)
    aside /= np.linalg.norm(aside, axis=1, keepdims=True)
    over = np.cross(d, aside)
    turn = np.linspace(0, 2 * np.pi, sides)
    r = np.array(thick)[:, None, None]
    p = line[:, None] + r * (np.cos(turn)[:, None] * aside[:, None] + flat * np.sin(turn)[:, None] * over[:, None])
    x, y, w, h = box
    along = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
    uv = np.stack(np.broadcast_arrays((x + w * (0.05 + 0.9 * turn / (2 * np.pi))), (y + h * (low + (0.98 - low) * along / along[-1]))[:, None]), -1)
    return p, mesh.sheet(p, uv, hold, False)

BEND = 0.035

def ray(k, u):
    """A point on a finger or on the ray at the elbow, that far along."""
    joints = ARM['skin']
    start = joints[2] if k < 4 else joints[1]
    d = TIPS[k] - start
    # fingers bow forward and down
    bow = 0.10 * np.sin(np.pi * u) * (1 if k < 4 else 0.5)
    q = start + u[..., None] * d + bow[..., None] * np.array([d[1], -d[0]]) * (1 if k else 0.6)
    return np.concatenate([q, (-BEND * u ** 2)[..., None]], -1)

def on_ray(mesh, k, u):
    if k == 4:
        return mesh.hold(u.shape, Fan=1)
    bent = step((u - 0.35) / 0.3)
    return mesh.hold(u.shape, **{f'Finger{k + 1}': 1 - bent, f'Finger{k + 1}Tip': bent})

def limb(k):
    """The parts of a skin wing with a tube of their own, in their place in the texture."""
    return cell(BOX['skin']['arm'], k, 8)

def skinned(body_line, onto):
    """body_line: where the skin ends at the body, from the shoulder back, as (out, back, up)."""
    mesh = Mesh('skin')
    shoulder, elbow, wrist = ARM['skin']
    x, y, w, h = BOX['skin']['skin']
    lay = lambda p: np.stack([x + w * (0.05 + 0.93 * p[..., 0]), y + h * (0.16 + 0.82 * p[..., 1] / 0.56)], -1)
    def both(p, flat, hold):
        for up in (1, 0):
            mesh.sheet(p + [0, 0, 0.0012 if up else -0.0012], lay(flat), hold, bool(up))
    u, t = np.linspace(0, 1, 11), np.linspace(0, 1, 9)
    for k in range(5):
        # the edge of the skin runs in an arch from the end of one finger to the next
        uu = u[:, None] * (1 - (0.20 if k < 4 else 0.26) * np.sin(np.pi * t) ** 0.8)
        mix = t[None, :, None]
        if k < 4:
            p = (1 - mix) * ray(k, uu) + mix * ray(k + 1, uu)
            web = np.sin(np.pi * t) ** 1.0 * np.ones_like(uu)
            p = p + (0.05 * web * uu * np.linalg.norm(TIPS[k] - TIPS[k + 1]) * 2)[..., None] * [0, 0, 1]
            hold = (1 - web[..., None]) * np.where(mix < 0.5, on_ray(mesh, k, uu), on_ray(mesh, k + 1, uu)) + web[..., None] * mesh.hold((1, 1), **{f'Web{k + 1}': 1})
            both(p, p, hold)
        else:
            far = np.array([0.0, 0.46, 0])
            start, end = body_line
            q = (1 - mix) * ray(4, uu) + mix * (uu[..., None] * far)
            p = (1 - mix) * ray(4, uu) + mix * (start + uu[..., None] * (end - start))
            near = step(t * 1.15 - 0.05) * np.ones_like(uu)
            # beside the arm it moves with the arm
            arm = (1 - step(uu / 0.25)) * (1 - near)
            both(p, q, mesh.hold(uu.shape, UpperArm=arm, Fan=(1 - near) * (1 - arm / np.maximum(1 - near, 1e-9)), Body=near))
    # the skin in front of the elbow
    s = np.linspace(0, 1, 9)[:, None]
    arm = np.where(s < 0.55, shoulder + s / 0.55 * (elbow - shoulder), elbow + (s - 0.55) / 0.45 * (wrist - elbow))
    edge = wrist * s + np.array([0, -0.035]) * np.sin(np.pi * s) ** 0.7 * (1 - 0.6 * s)
    across = np.linspace(0, 1, 5)[None, :, None]
    q = (1 - across) * arm[:, None] + across * edge[:, None]
    q = np.dstack([q, np.zeros(q.shape[:2])])
    fore = step((s - 0.5) / (0.12 + 0.8 * across[..., 0]) + 0.5)
    both(q[:, ::-1], q[:, ::-1], mesh.hold(fore.shape, UpperArm=1 - fore, ForeArm=fore)[:, ::-1])
    # arm, fingers and claws
    s = np.r_[0.3, np.linspace(0.4, 1, 7)]
    line = np.c_[shoulder + s[:, None] * (elbow - shoulder), np.zeros(len(s))]
    bend = step((s - 0.9) / 0.2)[:, None]
    p, i = tube(mesh, line, np.interp(s, [0.3, 0.45, 0.85, 1], [0.042, 0.036, 0.022, 0.024]), limb(0), mesh.hold((len(s), 1), UpperArm=1 - bend, ForeArm=bend), sides=13, low=SHARE)
    x, y, w, h = limb(0)
    mesh.shoulder(p[0], i[0, 0], onto, lambda t, turn: (x + w * (0.05 + 0.9 * turn), y + h * SHARE * t))
    s = np.linspace(0, 1, 9)
    line = np.c_[elbow + s[:, None] * (wrist - elbow), np.zeros(9)]
    bend = step((0.1 - s) / 0.2)[:, None]
    tube(mesh, line, np.interp(s, [0, 0.25, 0.8, 0.95, 1], [0.024, 0.029, 0.018, 0.022, 0.018]), limb(1), mesh.hold((9, 1), UpperArm=bend, ForeArm=1 - bend))
    for k in range(5):
        s = np.r_[np.linspace(0, 1, 9), 1.05]
        line = ray(k, s) + [0, 0, 0.002]
        thick = np.interp(s, [0, 0.05, 0.42, 0.5, 0.58, 0.97, 1.05], [0.017, 0.014, 0.0095, 0.0115, 0.0085, 0.005, 0.0004]) * (1 if k < 4 else 0.7)
        tube(mesh, line, thick, limb(2 + k), on_ray(mesh, k, s)[:, None], sides=7)
    # a claw on the wrist
    s = np.linspace(0, 1, 6)
    line = np.c_[wrist[0] + 0.035 * s ** 1.2, wrist[1] - 0.085 * s, 0.004 - 0.03 * s ** 2]
    tube(mesh, line, 0.016 * (1 - s) ** 0.8 + 0.0004, limb(7), mesh.hold((6, 1), ForeArm=1), sides=7)
    return mesh.done()
