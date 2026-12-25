"""Colors as brightness and hue (OKLab), and giving a mesh the colors of its picture: the mesh models mostly come
out darker, and drift to other hues."""
import numpy as np

LMS = np.array([[.4122214708, .2119034982, .0883024619], [.5363325363, .6806995451, .2817188376],
                [.0514459929, .1073969566, .6299787005]])
LAB = np.array([[.2104542553, 1.9779984951, .0259040371], [.793617785, -2.428592205, .7827717662],
                [-.0040720468, .4505937099, -.808675766]])
# Pictures and meshes are compared at this many cells across. Finer than this they never line up.
CELLS = 96


def oklab(srgb):
    linear = np.where(srgb <= .04045, srgb / 12.92, ((srgb + .055) / 1.055) ** 2.4)
    return np.cbrt(linear @ LMS) @ LAB


def from_oklab(lab):
    linear = np.clip((lab @ np.linalg.inv(LAB)) ** 3 @ np.linalg.inv(LMS), 0, 1)
    return np.where(linear <= .0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - .055)


def seen_from(points, yaw, pitch):
    """The cell and the nearness of every point for someone who stands in front of the mesh, turned by yaw and
    looking down by pitch. The mesh fills the grid."""
    right = np.array([np.cos(yaw), np.sin(yaw), 0])
    away = np.array([-np.sin(yaw) * np.cos(pitch), np.cos(yaw) * np.cos(pitch), -np.sin(pitch)])
    across = points @ np.stack([right, np.cross(right, away)], 1)
    low, high = across.min(0), across.max(0)
    column, up = ((across - (low + high) / 2) / (high - low).max() * (CELLS - 1) + CELLS / 2).astype(int).T
    return (CELLS - 1 - up).clip(0, CELLS - 1) * CELLS + column, points @ away


def average(cells, values):
    """The mean of the values in every cell, and which cells have any."""
    count = np.bincount(cells, minlength=CELLS * CELLS)
    sums = np.stack([np.bincount(cells, column, CELLS * CELLS) for column in values.T], 1)
    return sums / np.maximum(count, 1)[:, None], count > 0


def chroma(lab):
    return np.hypot(*lab[:, 1:].T)


def framed(picture):
    """A cutout (0 to 1, RGBA, top row first) on the same grid: the color of every cell, and which cells it covers."""
    rows, columns = np.nonzero(picture[:, :, 3] > .8)
    middle, size = [(axis.min() + axis.max()) / 2 for axis in (rows, columns)], max(np.ptp(rows), np.ptp(columns))
    row, column = (((axis - center) / size * (CELLS - 1) + CELLS / 2).astype(int) for axis, center in zip((rows, columns), middle))
    return average(row * CELLS + column, oklab(picture[rows, columns, :3]))


def lined_up(points, lab, colors, covered):
    """How much mesh and picture overlap from the view where they match best, with the mesh's color in every cell."""
    def look(yaw, pitch):
        cells, depth = seen_from(points, yaw, pitch)
        nearest = np.full(CELLS * CELLS, np.inf)
        np.minimum.at(nearest, cells, depth)
        front = depth < nearest[cells] + .03
        ours, has = average(cells[front], lab[front])
        both = has & covered
        overlap = both.sum() / (has | covered).sum()
        # Many things have the same outline from several sides. Light and dark tell them apart.
        alike = np.corrcoef(ours[both, 0], colors[both, 0])[0, 1] if both.sum() > 50 else 0
        return overlap + .3 * alike, overlap, ours, both
    views = [(yaw, pitch) for pitch in (0, .2, .4, .65) for yaw in np.radians(range(-75, 76, 15))]
    best = max(views, key=lambda view: look(*view)[0])
    near = [(best[0] + yaw, best[1] + pitch) for yaw in np.radians((-8, -4, 0, 4, 8)) for pitch in (-.1, 0, .1)]
    return max((look(*view) for view in near), key=lambda found: found[0])[1:]


def compared(points, mesh, picture):
    """Colors of the mesh, and those of the picture where they line up, how well they do, and a function from brightness
    in the mesh to brightness in the picture. points are the mesh's vertices, facing -Y, and mesh their colors. picture
    is the cutout they were made from."""
    some = np.random.default_rng(0).permutation(len(points))[:80_000]
    points = points[some] / np.ptp(points[some], 0).max()
    lab = oklab(mesh[some])
    colors, covered = framed(picture)
    overlap, shown, both = lined_up(points, lab, colors, covered)

    # The darkest of the mesh becomes as dark as the darkest of the picture, and so on up.
    # Slopes are limited so that no detail is flattened or blown up.
    steps = np.linspace(.03, .97, 9)
    ours, theirs = shown[both], colors[both]
    dark, target = np.quantile(ours[:, 0], steps), np.quantile(theirs[:, 0], steps)
    knots = np.linspace(0, 1, 101)
    slope = np.clip(np.diff(np.interp(knots, dark, target)), .006, .02)
    light = np.concatenate([[0], np.cumsum(slope)])
    light += (target - np.interp(dark, knots, light)).mean()
    return lab, ours, theirs, overlap, lambda brightness: np.interp(brightness, knots, light)


def tinting(points, mesh, picture):
    """Like matching, for a mesh whose paint is good apart from its tints: gold too green, skin too red. Every tint is
    turned and strengthened as one, so lines, scales and wear stay as they were painted."""
    _, ours, theirs, _, lighten = compared(points, mesh, picture)
    tint = lambda lab: (lab[:, 1] + 1j * lab[:, 2]) / (lab[:, 0] + .08)
    mine, wanted = tint(ours), tint(theirs)
    # Far from alike means that they show different things.
    pair = (abs(mine) > .02) & (abs(wanted) > .02) & (abs(np.angle(wanted * mine.conj())) < np.pi / 4)
    mine, wanted = mine[pair], wanted[pair]

    def match(srgb):
        codes, back = np.unique((srgb * 63).round().astype(int) @ [1, 64, 4096], return_inverse=True)
        some = tint(oklab(np.stack([codes % 64, codes // 64 % 64, codes // 4096], 1) / 63))
        change = np.concatenate([
            (near @ (wanted / mine / abs(wanted / mine)) + 5) / (near.sum(1) + 5) * (near @ abs(wanted) + .5) / (near @ abs(mine) + .5)
            for part in np.array_split(some, len(some) // 5000 + 1)
            for near in [np.exp(-abs(part[:, None] - mine) ** 2 / (2 * .05 ** 2))]])
        lab = oklab(srgb)
        turned = tint(lab) * change[back.reshape(-1)]
        light = lighten(lab[:, 0])
        return from_oklab(np.stack([light, turned.real * (light + .08), turned.imag * (light + .08)], 1))
    return match


def matching(points, mesh, picture):
    """A function that turns colors of the mesh into the picture's, learned from where the two line up."""
    lab, ours, theirs, overlap, lighten = compared(points, mesh, picture)
    # How far each color is from what it lands on in the picture, as far as they line up. Where they don't,
    # they show other parts, whose averages say nothing. The most vivid color is about the same in both.
    trust = np.clip((overlap - .7) / .15, 0, 1)
    average_strength = chroma(theirs).mean() / max(chroma(ours).mean(), 1e-3)
    vivid = [np.quantile(chroma(some), .95) for some in (oklab(picture[picture[:, :, 3] > .8][:, :3]), lab)]
    strength = np.clip(trust * average_strength + (1 - trust) * vivid[0] / max(vivid[1], 1e-3), .6, 1.6)

    def shift(lab):
        near = np.exp(-(((lab[:, None] - ours) * [1, 2, 2]) ** 2).sum(2) / (2 * .035 ** 2))
        return trust * near @ (theirs - ours * strength)[:, 1:] / (near.sum(1)[:, None] + 5)
    # Averages are paler than what they are made of.
    hues = ours[:, 1:] * strength + shift(ours)
    spread = np.clip(theirs[:, 1:].std(0).max() / max(hues.std(0).max(), 1e-3), 1, 1.4) ** trust
    center = hues.mean(0)

    def match(srgb):
        # Colors this close move alike.
        codes, back = np.unique((srgb * 63).round().astype(int) @ [1, 64, 4096], return_inverse=True)
        some = oklab(np.stack([codes % 64, codes // 64 % 64, codes // 4096], 1) / 63)
        shifts = np.concatenate([shift(part) for part in np.array_split(some, len(some) // 5000 + 1)])
        lab = oklab(srgb)
        lab[:, 1:] = (lab[:, 1:] * strength + shifts[back.reshape(-1)] - center) * spread + center
        lab[:, 0] = lighten(lab[:, 0])
        return from_oklab(lab)
    return match
