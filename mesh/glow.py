"""Which parts of a mesh glow. No mesh model says so, but glowing parts are nearly always painted in colors of their own,
so a glow is chosen by color: from the few main colors of the mesh, the brightest unless someone picks others."""
import numpy as np

from tones import oklab

# How much a difference in hue counts over one in brightness: amber eyes are another color than bone, shaded bone isn't.
HUE = 2


def told_apart(srgb):
    return oklab(srgb) * [1, HUE, HUE]


def to_hex(srgb):
    return "#" + "".join(f"{round(float(c) * 255):02x}" for c in srgb)


def from_hex(color):
    return np.array([int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)])


def palette(srgb, count=10):
    """The main colors of these points as hex, most common first."""
    points = srgb[np.random.default_rng(0).permutation(len(srgb))[:20000]]
    lab = told_apart(points)
    # Each center starts at the color furthest from the others, so a small bright part gets its own.
    centers = [np.median(lab, axis=0)]
    while len(centers) < count:
        centers.append(lab[np.min([((lab - c) ** 2).sum(1) for c in centers], axis=0).argmax()])
    centers = np.array(centers)
    for _ in range(12):
        nearest = ((lab[:, None] - centers) ** 2).sum(2).argmin(1)
        centers = np.array([lab[nearest == i].mean(0) if (nearest == i).any() else c for i, c in enumerate(centers)])
    sizes = np.bincount(nearest, minlength=count)
    colors = [to_hex(points[nearest == i].mean(0)) for i in np.argsort(-sizes) if sizes[i] >= len(points) * .0005]
    return list(dict.fromkeys(colors))


def standout(srgb, colors):
    """The light color whose hue is furthest from these, when it is too rare for the palette, like that of two small eyes."""
    levels = (np.clip(srgb, 0, 1) * 255).round().astype(np.uint32) @ np.array([65536, 256, 1], np.uint32)
    levels, texels = np.unique(levels, return_counts=True)
    shades = np.stack([levels >> 16, levels >> 8 & 255, levels & 255], 1) / 255
    lab, centers = told_apart(shades), told_apart(np.array([from_hex(c) for c in colors]))
    hue = lab[:, 1:]
    away = np.min([np.linalg.norm(hue - center, axis=1) for center in centers[:, 1:]], axis=0)
    away[lab[:, 0] < np.median(centers[:, 0])] = 0
    alike = (away > .12) & (np.linalg.norm(hue - hue[away.argmax()], axis=1) < .25)
    # Less than this is a stray speck.
    if texels[alike].sum() < texels.sum() * 5e-6:
        return []
    return [to_hex(np.average(shades[alike], axis=0, weights=texels[alike]))]


def brightest(colors):
    lab = told_apart(np.array([from_hex(c) for c in colors]))
    strength = lab[:, 0] + .5 / HUE * np.hypot(lab[:, 1], lab[:, 2])
    return [c for c, s in zip(colors, strength) if s >= strength.max() - .2]


def mask(srgb, colors, glowing):
    """1 where a texel is closest to a glowing color, 0 where it is closest to another one, soft in between. A glowing
    color can also be one that is too rare to be among the main ones."""
    colors = [*colors, *(color for color in glowing if color not in colors)]
    centers = told_apart(np.array([from_hex(c) for c in colors]))
    chosen = {int(((centers - told_apart(from_hex(c)[None])) ** 2).sum(1).argmin()) for c in glowing}
    others = [i for i in range(len(colors)) if i not in chosen]
    if not others:
        return np.ones(len(srgb), np.float32)
    lab = told_apart(srgb)
    near, far = (np.min([np.sqrt(((lab - centers[i]) ** 2).sum(1)) for i in group], axis=0) for group in (chosen, others))
    edge = np.clip((far - near) / np.maximum(far + near, 1e-6) + .5, 0, 1)
    return (edge * edge * (3 - 2 * edge)).astype(np.float32)
