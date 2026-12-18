"""Orthographic contact sheet and registered silhouette overlays from Blender samples."""
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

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


def draw(points):
    image = Image.new('RGBA', (width, height))
    brush = ImageDraw.Draw(image)
    xy = (points[:, :2] - center) * scale + [width / 2, height / 2]
    triangles = points[faces]
    a, b, c = triangles.transpose(1, 0, 2)
    normal = np.cross(b - a, c - a)
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-12)
    light = np.abs(normal @ [-.3, -.7, .6])
    for i in triangles[:, :, 2].mean(1).argsort():
        shade = int(70 + 150 * light[i])
        brush.polygon(xy[faces[i]].flatten().tolist(), (shade - 20, shade, shade + 22))
    return image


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
    tiles = {k: [draw(p @ camera) for p in clips[k]] for k in labels}
    with subprocess.Popen(['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                           '-s', f'{width * 4}x260', '-r', '24', '-i', '-', '-vf', 'scale=1980:390',
                           '-threads', '2', '-c:v', 'libx264', '-crf', '15', '-pix_fmt', 'yuv420p',
                           str(out / 'compare.mp4')], stdin=subprocess.PIPE) as video:
        for speed in (1, 2):
            for frame in range(len(tiles['reference']) * 3 * speed):
                image = Image.new('RGB', (width * 4, 260), background)
                brush = ImageDraw.Draw(image)
                for col, (key, label) in enumerate(labels.items()):
                    tile = tiles[key][frame // speed % len(tiles[key])]
                    image.paste(tile, (col * width, 31), tile)
                    brush.text(((col + .5) * width, 20), label, anchor='mm', font=font)
                brush.text((12, 235), 'Full speed' if speed == 1 else 'Half speed', font=font)
                video.stdin.write(image.tobytes())
    if video.returncode:
        raise SystemExit(video.returncode)
