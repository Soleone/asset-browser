"""The round of a creature's back, and what is left of its old wings pressed onto it."""
import numpy as np

def rounds(p, front, middle):
    """The round of the back, with its spine at x = middle, at each place from the front of the wings to the tail: (place, its middle from side to side and up, half its width, half its height)."""
    out = []
    for y in np.arange(front, p[:, 1].max(), 0.02):
        near = abs(p[:, 1] - y - 0.01) < 0.03
        spine = p[near & (abs(p[:, 0] - middle) < 0.02), 2]
        if len(spine) < 10:
            continue
        top, half = (np.percentile(spine, 98), np.ptp(np.percentile(spine, [2, 98])) / 2)
        flank = p[near & (abs(p[:, 2] - top + half) < 0.03), 0] - middle
        sides = [abs(flank[sign * flank > 0]) for sign in (1, -1)]
        if min(len(x) for x in sides) < 3:
            continue
        # what is left of a wing widens only its own side
        out.append((y + 0.01, middle, top - half, min(np.percentile(x, 90) for x in sides), half))
    out = np.array(out)
    # The same piece of wing left on both sides looks like a wide back, but only for a short stretch.
    usual = [np.median(out[abs(out[:, 0] - y) < 0.2, 3]) for y in out[:, 0]]
    out[:, 3] = np.minimum(out[:, 3], 1.15 * np.array(usual))
    return out

def sticks_out(p, shape):
    """How far each point is from the middle of the body, where its round back is 1, and that middle. Points outside of that stretch or well below its middle are 0."""
    y, *rest = shape.T
    aside, up, wide, half = (np.interp(p[:, 1], y, x) for x in rest)
    high = (p[:, 2] - up) / half
    off = np.hypot((p[:, 0] - aside) / wide, np.maximum(high, 0))
    return np.where((high > -0.6) & (p[:, 1] >= y[0] - 0.01) & (p[:, 1] <= y[-1]), off, 0), np.c_[aside, p[:, 1], np.minimum(p[:, 2], up)]

def shave(q, shape, root):
    """Presses what is left of the wings onto the back. The spikes along its middle stay."""
    off, core = sticks_out(q, shape)
    stub = (off > 1.12) & (abs(q[:, 0] - core[:, 0]) > 0.03) & (q[:, 1] < root)
    return np.where(stub[:, None], core + (q - core) * ((1.12 + 0.05 * np.tanh(off - 1.12)) / np.maximum(off, 1))[:, None], q)
