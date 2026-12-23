"""Leg weights from anatomy instead of from the Fox's low-poly skin: each bone carries its own muscle, joints bend in a narrow band."""
import numpy as np

def step(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)
unit = lambda x: x / np.linalg.norm(x)

def along(p, joints, radius, sharp):
    """Share of every leg bone for each point. joints: hip..paw plus the ground end; radius: limb radius at each joint."""
    c = [np.ones(len(p))]
    for k in range(1, len(joints) - 1):
        n = unit(unit(joints[k] - joints[k - 1]) + unit(joints[k + 1] - joints[k]))
        band = sharp * radius[k]
        c.append(step(((p - joints[k]) @ n + band) / (2 * band)))
    c = np.minimum.accumulate(np.array(c), 0)
    return (c - np.r_[c[1:], np.zeros((1, len(p)))]).T

def muscle(p, top, mid, reach, side, x0):
    """How far the trunk skin around the top bone follows it: fully at the lower joint, not at all above the upper one."""
    axis = mid - top
    l = np.linalg.norm(axis)
    axis = axis / l
    h = (p - top) @ axis / l
    off = p - top - np.outer(h * l, axis)
    fore = np.abs(off[:, 1])
    up = step((h + 0.35) / 0.75)
    width = reach * (1 + 0.25 * np.clip(h, 0, 1))
    return up * (1 - step((fore - 0.65 * width) / (0.6 * width))) * step(side * (p[:, 0] - x0) /
        (0.35 * abs(top[0] - x0)) - 0.1)
