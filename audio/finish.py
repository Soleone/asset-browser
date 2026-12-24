"""Makes a generated take ready for a game."""
import numpy as np

QUIET = 10 ** (-50 / 20)  # against the peak
LOUDNESS, CEILING = 10 ** (-20 / 20), 10 ** (-1 / 20)


def finish(audio, rate, mono):
    """Cuts the silence around a sound, so it plays when it is triggered, and makes its loudest moment as loud as that
    of every other sound. audio is samples by channels."""
    if mono:
        audio = audio.mean(1, keepdims=True)
    peak = np.abs(audio).max()
    if not 0 < peak < np.inf:
        raise RuntimeError("The model returned empty or invalid audio.")
    loud = np.flatnonzero(np.abs(audio).max(1) > peak * QUIET)
    before, after = int(.005 * rate), int(.05 * rate)
    start, end = max(loud[0] - before, 0), min(loud[-1] + after, len(audio))
    faded = audio[start:end].copy()
    # Cuts in the middle of a sound would click.
    for cut, samples in ((start > 0, before), (end < len(audio), after)):
        samples = min(samples, len(faded))
        if cut:
            faded[:samples] *= np.linspace(0, 1, samples)[:, None]
        faded = faded[::-1]
    window = min(int(.4 * rate), len(faded))
    power = np.concatenate([[0], np.cumsum((faded ** 2).mean(1), dtype=np.float64)])
    loudest = np.sqrt((power[window:] - power[:-window]).max() / window)
    return faded * min(LOUDNESS / loudest, CEILING / np.abs(faded).max())
