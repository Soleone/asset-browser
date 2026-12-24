"""Paints the wings of plumage.py: feathers with barbs and a shaft, or skin with folds and scales, in the colors of
the wings that came with the mesh, and joins them to the body."""
import bmesh, bpy, numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from fit import surface_points
from plumage import BOX, COVERTS, ROOT, SHARE, SIZE, cell, feathered, flight, front, skinned, way
from weights import step
from wing import ARM, TIPS
GRID = (48, 20)
# where the wing ends behind the body and further out
REAR = {'feathers': ([0, 0.2, 0.5, 0.75, 0.9, 1.05], [0.40, 0.42, 0.36, 0.30, 0.20, 0.10]), 'skin': ([0, 0.53, 0.75, 0.93, 1.05], [0.47, 0.50, 0.47, 0.33, 0.10])}

def across(kind, a, b):
    """How far a point is on its way from the front edge of the wing to the back edge, 0 to 1."""
    lead = front(a)[0] if kind == 'feathers' else np.interp(a, [0, *ARM['skin'][1:, 0] * [0.5, 1], 1], [-0.03, -0.05, -0.08, 0.05])
    return np.clip((b - lead) / (np.interp(a, *REAR[kind]) - lead), 0, 1)

def pixels(image):
    out = np.empty(len(image.pixels), np.float32)
    image.pixels.foreach_get(out)
    return out.reshape(image.size[1], image.size[0], 4)

def blur(x, sigma):
    for axis in (0, 1):
        r = int(3 * sigma) + 1
        k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
        x = np.apply_along_axis(lambda y: np.convolve(np.pad(y, r, 'edge'), k / k.sum(), 'valid'), axis, x)
    return x

def colors(wings, picture):
    """The colors of the wings that came with the mesh, by how far out and how far back they are."""
    data = wings.data
    data.calc_loop_triangles()
    v = np.array([x.co for x in data.vertices])
    f = np.array([t.vertices[:] for t in data.loop_triangles])
    loops = np.array([t.loops[:] for t in data.loop_triangles])
    uv = np.empty(2 * len(data.loops), np.float32)
    data.uv_layers.active.data.foreach_get('uv', uv)
    # the same random points on the mesh and on its texture
    corner = uv.reshape(-1, 2)[loops].reshape(-1, 2)
    p = surface_points(v, f, 80000)
    both = np.c_[v[f].reshape(-1, 3), corner]
    t = both.reshape(-1, 3, 5)
    r = np.random.default_rng(0)
    area = np.linalg.norm(np.cross(t[:, 1, :3] - t[:, 0, :3], t[:, 2, :3] - t[:, 0, :3]), axis=1)
    i = r.choice(len(t), len(p), p=area / area.sum())
    u, w = np.sqrt(r.random(len(p))), r.random(len(p))
    q = t[i, 0] * (1 - u)[:, None] + t[i, 1] * (u * (1 - w))[:, None] + t[i, 2] * (u * w)[:, None]
    h, wide = picture.shape[:2]
    seen = picture[(q[:, 4] % 1 * h).astype(int) % h, (q[:, 3] % 1 * wide).astype(int) % wide, :3]
    total, count = np.zeros((*GRID, 3)), np.zeros(GRID)
    middle = np.median(v[:, 0])
    for sign in (1, -1):
        on = sign * (q[:, 0] - middle) > 0
        x, c = q[on, :3], seen[on]
        off = abs(x[:, 0] - middle)
        root, tip = x[off < np.percentile(off, 8)].mean(0), x[off > np.percentile(off, 99)].mean(0)
        out = (tip - root) / np.linalg.norm(tip - root)
        back = np.array([0, 1.0, 0]) - out[1] * out
        a = np.clip((x - root) @ out / np.linalg.norm(tip - root), 0, 0.999)
        b = (x - root) @ back
        k = (a * GRID[0]).astype(int)
        for j in range(GRID[0]):
            here = k == j
            if here.sum() < 20:
                continue
            low, high = np.percentile(b[here], [3, 97])
            m = (np.clip((b[here] - low) / (high - low), 0, 0.999) * GRID[1]).astype(int)
            np.add.at(total, (j, m), c[here])
            np.add.at(count, (j, m), 1)
    soft = blur(count, 0.8) + 1e-4
    far = blur(count, 4) + 1e-6
    fine = np.dstack([blur(total[..., k], 0.8) for k in range(3)]) / soft[..., None]
    wide = np.dstack([blur(total[..., k], 4) for k in range(3)]) / far[..., None]
    trust = np.clip(soft / 3, 0, 1)[..., None]
    return fine * trust + wide * (1 - trust)

def look_up(grid, a, c):
    x, y = np.clip(a, 0, 1) * (GRID[0] - 1), np.clip(c, 0, 1) * (GRID[1] - 1)
    i, j = np.minimum(x.astype(int), GRID[0] - 2), np.minimum(y.astype(int), GRID[1] - 2)
    s, t = (x - i)[..., None], (y - j)[..., None]
    return (1 - s) * ((1 - t) * grid[i, j] + t * grid[i, j + 1]) + s * ((1 - t) * grid[i + 1, j] + t * grid[i + 1, j + 1])

def streaks(r, x):
    """Smooth noise along a line, 0 to 1."""
    table = r.random(4096)
    i = np.floor(x).astype(int)
    t = step(x - i)
    return (1 - t) * table[i % 4096] + t * table[(i + 1) % 4096]

def patch(box):
    """The rows and columns of a part of the texture, and how far each pixel is across and up it."""
    x, y, w, h = (np.array(box) * SIZE).round().astype(int)
    u, v = np.meshgrid((np.arange(w) + 0.5) / w, (np.arange(h) + 0.5) / h)
    return np.s_[y:y + h, x:x + w], u, v

def one_feather(r, grid, start, angle, long, wide, shape, shade=1.0):
    """Color, height and shadow of a feather that fills its box."""
    u, v = shape
    x, y = (u - 0.5) / 0.46 * 1.25, (v - 0.02) / 0.96
    x = np.where(x < 0, x / 0.75, x / 1.25)
    at = np.array(start) + (long * y)[..., None] * way(angle) + (0.5 * wide * x)[..., None] * way(angle + 90)
    c = look_up(grid, at[..., 0], across('feathers', *np.moveaxis(at, -1, 0)))
    ratio = long / wide
    barbs = y * ratio - 0.55 * abs(x)
    fine, coarse = streaks(r, barbs * 26 + 900), streaks(r, barbs * 3.1 + 500 + 7 * (x > 0))
    shaft = np.exp(-(x / (0.09 * (1.15 - y))) ** 2)
    edge = step((abs(x) - 0.72) / 0.28)
    light = (0.86 + 0.24 * fine) * (0.88 + 0.26 * coarse) * (1 - 0.42 * edge) * (1 - 0.38 * step((y - 0.6) / 0.4)) * (0.80 + 0.20 * step(y / 0.3))
    c = c * (light * shade / light.mean())[..., None]
    c += (0.35 * shaft * (1 - 0.6 * y))[..., None] * (0.25 + 0.75 * c.max(-1, keepdims=True) - c)
    return c, 0.6 * shaft + 0.16 * fine + 0.25 * coarse - 0.35 * edge, 1 - 0.35 * edge

def small(r, u, v, rows, columns):
    """Rows of small overlapping feathers or scales whose tips point up v: the light on them, and their height."""
    y = v * rows
    best, light = np.zeros_like(u), np.zeros_like(u)
    for back in (1, 0):
        k = np.floor(y) - back
        x = u * columns + 0.5 * (k % 2)
        j = np.floor(x)
        along, aside = (y - k) / 2, 2 * (x - j) - 1
        inside = along < 1 - 0.42 * abs(aside) ** 2.2
        tone = np.modf(np.sin(j * 12.99 + k * 78.23) * 43758.5)[0] % 1
        h = along - 0.35 * aside ** 2
        # the lower row lies on top
        use = inside if back else (~(best > 0)) & inside
        best = np.where(use, 0.3 + h, best)
        light = np.where(use, 0.72 + 0.34 * along + 0.16 * tone, light)
    return np.where(light == 0, 0.7, light), best

def paint(kind, grid, rim):
    """Color, height, roughness and shadow of the wings, each SIZE pixels wide and high. rim: the colors of the body around the shoulder."""
    r = np.random.default_rng(3)
    color, height, shadow = np.zeros((SIZE, SIZE, 3)), np.zeros((SIZE, SIZE)), np.ones((SIZE, SIZE))
    boxes = BOX[kind]
    around = lambda turn: np.stack([np.interp(turn, np.linspace(0, 1, len(rim)), x) for x in rim.T], -1)
    if kind == 'feathers':
        all_ = flight()
        for k, (start, angle, long, wide, *_) in enumerate(all_):
            parts = [(cell(boxes['flight'], k, len(all_)), 1, 1.0)] + [(cell(boxes['coverts'], 4 * k + row, 4 * len(all_)), size, shade) for row, (size, _, _, shade) in enumerate(COVERTS)]
            for box, size, shade in parts:
                on, u, v = patch(box)
                color[on], height[on], shadow[on] = one_feather(r, grid, start, angle, size * long, wide, (u, v), shade * (0.88 + 0.24 * r.random()))
        on, u, v = patch(boxes['arm'])
        a = ROOT + (0.665 - ROOT) * (u - SHARE) / (0.99 - SHARE)
        turn = (v - 0.02) / 0.96
        chord = 0.5 - 0.5 * np.cos(2 * np.pi * turn)
        # from the color of the body to its own
        own = step(u / SHARE)[..., None]
        # both sides run from the front edge to the back one
        light, h = small(r, u, np.where(v < 0.5, 2 * v, 2 - 2 * v), 9, 44)
        light = 1 + (light / light.mean() * (0.95 + 0.1 * r.random(u.shape)) - 1) * (0.6 + 0.4 * own[..., 0])
        color[on] = (own * look_up(grid, a, 0.38 * chord) + (1 - own) * around(turn)) * light[..., None]
        height[on] = 1.2 * h * (0.4 + 0.6 * own[..., 0])
        shadow[on] = 0.6 + 0.4 * np.clip(light, 0, 1)
        return color, height, np.full((SIZE, SIZE), 0.62), shadow
    on, u, v = patch(boxes['skin'])
    a, b = (u - 0.05) / 0.93, (v - 0.16) / 0.82 * 0.56
    c = look_up(grid, a, across('skin', a, b))
    # folds that run along the fingers, and blotches
    wrist = ARM['skin'][2]
    turn = np.degrees(np.arctan2(b - wrist[1], a - wrist[0]))
    far = np.hypot(a - wrist[0], b - wrist[1])
    spots = blur(r.random((SIZE // 8, SIZE // 8)), 2.2)
    spots = (spots - spots.min()) / np.ptp(spots)
    big = lambda s, x, y: s[(np.clip(y, 0, 0.999) * s.shape[0]).astype(int), (np.clip(x, 0, 0.999) * s.shape[1]).astype(int)]
    wave = blur(np.kron(spots, np.ones((2, 2))), 1.5)
    drift = big(wave, u, v)
    folds = streaks(r, turn / 3.2 + 6 * drift + 300)
    rays = np.array([np.degrees(np.arctan2(*(t - wrist)[::-1])) for t in TIPS[:4]])
    beside = np.min([abs(turn - x) for x in rays], 0) * np.radians(1) * far
    light = (0.80 + 0.22 * folds) * (0.70 + 0.55 * step((drift - 0.2) / 0.5)) * (1 - 0.28 * np.exp(-(beside / 0.02) ** 2))
    color[on] = c * (light / light.mean())[..., None]
    height[on] = 0.9 * folds + 0.6 * drift
    shadow[on] = 1 - 0.25 * np.exp(-(beside / 0.02) ** 2)
    on, u, v = patch(boxes['arm'])
    # the limbs have the color of the front edge
    part = np.floor(u * 8).astype(int)
    a = np.select([part == 0, part == 1, part < 7], [0.075 + 0.175 * (v - SHARE) / (1 - SHARE), 0.25 + 0.22 * v, 0.47 + 0.5 * v], 0.47)
    light, h = small(r, u * 8 % 1, v, 60, 9)
    c = look_up(grid, a, np.full_like(a, 0.06))
    own = np.where(part == 0, step(v / SHARE), 1)
    c = own[..., None] * c + (1 - own[..., None]) * around((u * 8 % 1 - 0.05) / 0.9)
    light = 1 + (light / light.mean() - 1) * (0.4 + 0.6 * own)
    horn = np.where(part == 7, step(v / 0.35), np.where((part > 1) & (part < 6), step((v - 0.93) / 0.03), 0))[..., None]
    c = c * light[..., None]
    color[on] = (1 - horn) * c + horn * (0.12 + 0.10 * v[..., None]) * np.array([1.0, 0.92, 0.8])
    height[on] = h * (0.4 + 0.6 * own) * (1 - horn[..., 0])
    return color, height, np.full((SIZE, SIZE), 0.55), shadow

def bumps(height, strength):
    dy, dx = np.gradient(height)
    n = np.dstack([-strength * dx, -strength * dy, np.ones_like(height)])
    return n / np.linalg.norm(n, axis=-1, keepdims=True) * 0.5 + 0.5

def behind(material, socket):
    """The picture that feeds an input of a material, through whatever lies between."""
    for link in next(x for x in material.node_tree.nodes if x.type == 'BSDF_PRINCIPLED').inputs[socket].links:
        node = link.from_node
        while node.type != 'TEX_IMAGE':
            node = next(l.from_node for i in node.inputs for l in i.links if l.from_node.type != 'VALUE')
        return node.image

def dress(material, wings, kind, rim):
    """Paints the wings to the right of what the body's textures hold. The body's share of each becomes the left half."""
    base = behind(material, 'Base Color')
    grid = colors(wings, pixels(base))
    color, height, rough, shadow = paint(kind, grid, rim)
    one = np.ones((SIZE, SIZE))
    looks = {base: color}
    if image := behind(material, 'Normal'):
        looks[image] = bumps(height, 5.0)
    if image := behind(material, 'Roughness'):
        looks[image] = np.dstack([shadow, rough, 0 * one])
    for image in {n.image for n in material.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image}:
        old = pixels(image)
        h, w = old.shape[:2]
        look = looks.get(image, np.zeros((SIZE, SIZE, 3)))
        # a smaller texture takes every so manieth pixel
        k = (np.arange(h) * SIZE // h, np.arange(w) * SIZE // w)
        both = np.concatenate([old, np.dstack([look[np.ix_(*k)], np.ones((h, w))])], 1).astype(np.float32)
        new = bpy.data.images.new('wide', 2 * w, h, alpha=True)
        new.colorspace_settings.name = image.colorspace_settings.name
        new.pixels.foreach_set(np.clip(both, 0, 1).ravel())
        new.pack()
        name = image.name
        image.user_remap(new)
        bpy.data.images.remove(image)
        new.name = name

class Skin:
    """The body the wings grow from."""

    def __init__(self, bm, picture):
        bm.faces.ensure_lookup_table()
        self.tree, self.bm, self.picture = BVHTree.FromBMesh(bm), bm, picture

    def nearest(self, points):
        """The nearest places on the body, just under its skin."""
        return np.array([at - 0.003 * normal for at, normal, *_ in map(self.tree.find_nearest, points)])

    def colors(self, points):
        """The color there, evened out a little."""
        uv, (h, w) = self.bm.loops.layers.uv.active, self.picture.shape[:2]
        out = []
        for x in points:
            loops = self.bm.faces[self.tree.find_nearest(x)[2]].loops
            x, y = sum((l[uv].uv for l in loops), Vector((0, 0))) / len(loops)
            x, y = int(x % 1 * w), int(y % 1 * h)
            out.append(np.median(self.picture[max(y - 6, 0):y + 7, max(x - 6, 0):x + 7, :3], (0, 1)))
        return np.array(out)

def grow(body, sides, body_lines):
    """Joins new wings to the body, for each side of wing.py. The wings that came with the mesh are the object Wings, which goes.
    Returns the points and triangles of the whole, and for each side its points and how much each bone holds them, the body first."""
    wings, material, kind = bpy.data.objects['Wings'], body.data.materials[0], sides[0].kind
    bm = bmesh.new()
    bm.from_mesh(body.data)
    skin = Skin(bm, pixels(behind(material, 'Base Color')))
    parts, rims = [], []
    for wing, line in zip(sides, body_lines):
        to = lambda x: (x - wing.shoulder) @ wing.frame / wing.long
        back = lambda x: wing.shoulder + wing.long * x @ wing.frame.T
        onto = lambda x: to(skin.nearest(back(x)))
        p, at, w, f, rim = feathered(onto) if kind == 'feathers' else skinned(to(line), onto)
        parts.append((back(p), at, w, f if wing.sign > 0 else f[:, ::-1]))
        rims.append(skin.colors(back(p[rim])))
    dress(material, wings, kind, np.mean(rims, 0))
    bpy.data.objects.remove(wings)
    uv = bm.loops.layers.uv.active
    for face in bm.faces:
        for loop in face.loops:
            loop[uv].uv.x *= 0.5
    held = []
    for p, at, w, f in parts:
        first = len(bm.verts)
        new = [bm.verts.new(x) for x in p]
        for t in f:
            face = bm.faces.new([new[i] for i in t])
            face.smooth = True
            for loop, i in zip(face.loops, t):
                loop[uv].uv = (0.5 + 0.5 * at[i, 0], at[i, 1])
        held.append((np.arange(first, first + len(p)), w))
    bm.to_mesh(body.data)
    bm.free()
    body.data.calc_loop_triangles()
    return np.array([x.co for x in body.data.vertices], float), np.array([t.vertices[:] for t in body.data.loop_triangles]), held
