"""Two cycles of the reimported GLB joints, fixed camera and world grid."""
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

out = Path(sys.argv[1])
clips = [np.load(out / f'{name}.npy') for name in ('idle', 'short', 'long')]
font = ImageFont.truetype('DejaVuSans-Bold.ttf', 42)
small = ImageFont.truetype('DejaVuSans.ttf', 32)


def project(x, y, z):
    return int(origin + 380 * (x + .28 * y)), int(625 + 380 * (.73 * y - .68 * z - .2 * x))


def dot(point, radius, color):
    x, y = point
    draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=color)


with subprocess.Popen(['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '1560x540',
                       '-r', '48', '-i', '-', '-c:v', 'libx264', '-threads', '3', '-crf', '16', '-pix_fmt', 'yuv420p',
                       '-movflags', '+faststart', str(out / 'walk.mp4')], stdin=subprocess.PIPE) as video:
    for t in range(0, 192, 2):
        image = Image.new('RGB', (3120, 1080), '#101620')
        draw = ImageDraw.Draw(image)
        for col, clip in enumerate(clips):
            origin = col * 1040 + 370
            draw.text((origin - 295, 52), ['Idle', '24 cm stride', '40 cm stride'][col], font=font, fill='#eef5ff')
            for k in range(-3, 7):
                draw.line([project(k / 4, y, 0) for y in (-1, 1)], fill='#263443', width=2)
            for k in range(-4, 5):
                draw.line([project(x, k / 4, 0) for x in (-.75, 1.5)], fill='#263443', width=2)
            pose = clip[t % 96].copy()
            pose[..., 0] += (t // 96) * (clip[-1, 0, 0, 0] - clip[0, 0, 0, 0])
            for i, (hip, knee, foot) in enumerate(pose):
                if i == 4:
                    hips = pose[:, 0]
                    center = hips.mean(0)
                    forward = (hips[3] - hips[0]) / .345
                    across = (hips[4] - hips[0]) / .24
                    outline = [project(*(center + .28 * np.cos(a) * forward + .17 * np.sin(a) * across))
                               for a in np.linspace(0, 2 * np.pi, 48)]
                    draw.polygon(outline, fill='#aebed2')
                    dot(project(*(center + .21 * forward)), 37, '#e1eaf5')
                color = '#77ebba' if foot[2] < .001 else '#ffab68'
                draw.line([project(*hip), project(*knee), project(*foot)], fill='#0b1019', width=23)
                draw.line([project(*hip), project(*knee), project(*foot)], fill=color, width=13)
                dot(project(*knee), 12, color)
                dot(project(*foot), 16, color)
        draw.text((75, 990), 'Grounded', fill='#77ebba', font=small)
        draw.text((280, 990), 'Lifted', fill='#ffab68', font=small)
        draw.text((655, 990), f'GLB joint playback     /     25 cm grid     /     Cycle {1 + t // 96} of 2', fill='#bccbdc', font=small)
        video.stdin.write(image.resize((1560, 540), Image.Resampling.LANCZOS).tobytes())
if video.returncode:
    raise SystemExit(video.returncode)
