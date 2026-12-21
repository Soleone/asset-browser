"""Orthographic contact sheet and registered silhouette overlays from Blender samples."""
from functools import partial
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from surface import tile

out = Path(sys.argv[1])
data = np.load(out / 'views.npz')
faces = data['faces']
width, height = 330, 205
font = ImageFont.truetype('DejaVuSans.ttf', 16)
background = '#141923'
variants = [key for key in data.files if key not in ('faces', 'times')]
# One slightly elevated side view, framed once across all variants.
camera = np.array([[.22, .15, 1], [1, 0, -.22], [0, -1, .15]])
views = {k: data[k] @ camera for k in variants}
all_xy = np.concatenate(list(views.values())).reshape(-1, 3)[:, :2]
center = (all_xy.min(0) + all_xy.max(0)) / 2
scale = min(([width - 12, height - 12] / np.ptp(all_xy, axis=0)))


draw = partial(tile, faces=faces, width=width, height=height, center=center, scale=scale)


sheet = Image.new('RGB', (145 + 6 * width, 36 + len(variants) * height), background)
overlay = Image.new('RGB', (sheet.width, sheet.height - 2 * height), background)
for canvas in (sheet, overlay):
    for col, time in enumerate(data.get('times', np.linspace(0, 1, 6))):
        ImageDraw.Draw(canvas).text((145 + col * width + 130, 10), f'{time:.2f} s', font=font)
for row, key in enumerate(variants):
    ImageDraw.Draw(sheet).text((16, 36 + row * height + 90), key.title(), font=font)
    if row >= 2:
        ImageDraw.Draw(overlay).text((16, 36 + (row - 2) * height + 90), key.title(), font=font, fill='#ff9563')
    for col, points in enumerate(views[key]):
        image = draw(points)
        x = 145 + col * width
        sheet.paste(image, (x, 36 + row * height), image)
        if row >= 2:
            ref = np.array(draw(views['reference'][col]))[:, :, 3] > 0
            test = np.array(image)[:, :, 3] > 0
            pixels = np.full((height, width, 3), [20, 25, 35], dtype=np.uint8)
            pixels[ref] = [71, 197, 252]
            pixels[test] = [255, 149, 99]
            pixels[ref & test] = [150, 163, 183]
            overlay.paste(Image.fromarray(pixels), (x, 36 + (row - 2) * height))
ImageDraw.Draw(overlay).text((16, 10), 'Reference', font=font, fill='#47c5fc')
sheet.save(out / 'sheet.png')
overlay.save(out / 'overlay.png')

if (out / 'walk.npz').exists():
    clips = np.load(out / 'walk.npz')
    labels = {'reference': 'Artist reference', 'automatic': 'Blender automatic',
              'skintokens': 'SkinTokens', 'unirig': 'UniRig'}
    if 'sol-medium' in clips:
        labels.update({'sol-medium': 'Sol 6.2 medium', 'sol-high': 'Sol 6.2 high', 'astra-medium': 'Astra 6.3 medium'})
    rows = 2 if len(labels) > 4 else 1
    tiles = {k: [draw(p @ camera) for p in clips[k]] for k in labels}
    with subprocess.Popen(['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                           '-s', f'{width * 4}x{260 * rows}', '-r', '24', '-i', '-', '-vf', 'scale=1980:-2',
                           '-threads', '2', '-c:v', 'libx264', '-crf', '15', '-pix_fmt', 'yuv420p',
                           str(out / 'compare.mp4')], stdin=subprocess.PIPE) as video:
        for speed in (1, 2):
            for frame in range(len(tiles['reference']) * 3 * speed):
                image = Image.new('RGB', (width * 4, 260 * rows), background)
                brush = ImageDraw.Draw(image)
                for index, (key, label) in enumerate(labels.items()):
                    row, col = divmod(index, 4)
                    tile = tiles[key][frame // speed % len(tiles[key])]
                    image.paste(tile, (col * width, 260 * row + 31), tile)
                    brush.text(((col + .5) * width, 260 * row + 20), label, anchor='mm', font=font)
                brush.text((12, 235), 'Full speed' if speed == 1 else 'Half speed', font=font)
                video.stdin.write(image.tobytes())
    if video.returncode:
        raise SystemExit(video.returncode)
