"""Run with $MESH_MODELS/trellis2/env/bin/python test/mesh_likeness_test.py. Runs on the CPU."""
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mesh'))
from creature import likeness


def head(eyes=(.1, .1, .1), cheeks=(.8, .6, .5)):
    """An egg with a nose, dark hair on top and two eyes, facing -Y."""
    around, up = np.meshgrid(np.linspace(0, 2 * np.pi, 1600), np.linspace(-1, 1, 1200))
    reach = np.sqrt(1 - up ** 2) * .3
    points = np.stack([reach * np.sin(around), -reach * np.cos(around), up * .45], 2).reshape(-1, 3)
    points[:, 1] -= .08 * np.exp(-((points[:, 0] / .03) ** 2 + (points[:, 2] / .06) ** 2)) * (points[:, 1] < 0)
    colors = np.tile(cheeks, (len(points), 1))
    colors[points[:, 2] > .25] = [.2, .15, .1]
    for side in (-.1, .1):
        colors[(np.hypot(points[:, 0] - side, points[:, 2] - .1) < .035) & (points[:, 1] < 0)] = eyes
    return torch.tensor(points, dtype=torch.float32), torch.tensor(colors, dtype=torch.float32)


turned = (.4, .2, .3)
picture = likeness.seen(*head(), turned, 1024)[0]
found = likeness.find_view(*head(), picture)
assert abs(found[0] - turned[0]) < .1 and abs(found[1] - turned[1]) < .1, found

off = {name: likeness.difference(*made, found, picture, (.1, .1, .8)) for name, made in
       {'same': head(), 'white eyes': head(eyes=(.9, .9, .9)), 'green': head(cheeks=(.5, .8, .5))}.items()}
assert off['same'] < off['white eyes'] and off['same'] < off['green'], off
lost = {name: likeness.missing(*made, found, picture, (.1, .1, .8)) for name, made in
        {'same': head(), 'no eyes': head(eyes=(.8, .6, .5)), 'white eyes': head(eyes=(.95, .95, .95))}.items()}
assert lost['same'] < .1 and lost['same'] < min(lost['no eyes'], lost['white eyes']) - .1, lost
print('ok')
