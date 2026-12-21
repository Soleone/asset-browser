"""Matched skeleton projections, not a mesh or readability test. Run after gesture_score.py."""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from gesture_score import FINGERS, measure

FONT = ImageFont.truetype('DejaVuSans.ttf', 15)
STAGES = ['native', 'neutral', 'wrist', 'arms', 'published']
COLORS = ['#fbbf24', '#63d3e7', '#99a9c2', '#cb94f2']


def panel(draw, frame, x, y, m):
    # Front and right profile at fixed world scale. Detail follows the right wrist.
    def project(p, center, side=False, zoom=125):
        return (x + center + (-p[1] if side else p[0]) * zoom, y + 239 - p[2] * zoom)

    for offset, profile in [(72, False), (226, True)]:
        for side in ('l', 'r'):
            for chain in [('pelvis', 'thigh', 'calf', 'foot', 'ball'), ('pelvis', 'head'),
                          ('head', 'upperarm', 'lowerarm', 'hand', 'middle_01', 'middle_03')]:
                points = [frame[k if k in frame else k + '_' + side] for k in chain]
                color = '#49d5bf' if side == 'r' and 'hand' in chain else '#8799b2'
                draw.line([project(p, offset, profile) for p in points], color, 3)
    for i, finger in enumerate(FINGERS):
        points = [frame['hand_r']] + [frame[f'{finger}_0{j}_r'] for j in (1, 2, 3)]
        draw.line([(x + 416 - (p[1] - points[0][1]) * 630, y + 130 - (p[2] - points[0][2]) * 630)
                   for p in points], COLORS[i], 3)
    draw.text((x + 12, y + 255), f"Wrist bend {m['bend']:.0f}°     Palm error {m['palm']:.0f}°     Reach error {m['reach']:.0f}°", font=FONT)


def sheet(folder, name):
    image = Image.new('RGB', (1700, 1570), '#101723')
    draw = ImageDraw.Draw(image)
    draw.text((14, 10), f'{folder.name} / {name}     Front     |     Profile     |     Right hand profile (index gold, no thumb)     •     Opponent to right in profile', font=FONT)
    for row, stage in enumerate(STAGES):
        y = 58 + row * 300
        draw.text((10, y + 120), stage.title(), font=FONT)
        with np.load(folder / f'{name}-{stage}.npz') as data:
            tracks = dict(data)
        metrics = measure(tracks, 'r')
        for col, i in enumerate([20, 40, min(60, len(tracks['head']) - 1)]):
            x = 110 + col * 530
            if row == 0:
                draw.text((x, 35), f'Frame {i}    {i / 30:.2f} s', font=FONT)
            draw.rectangle((x, y, x + 525, y + 290), '#1b2637')
            panel(draw, {k: v[i] for k, v in tracks.items()}, x, y, {k: metrics[k][i] for k in ('bend', 'palm', 'reach')})
    image.save(folder / f'{name}.png')


if __name__ == '__main__':
    for folder in map(Path, sys.argv[1:]):
        for name in json.loads((folder / 'evidence.json').read_text())['reports']:
            sheet(folder, name)
