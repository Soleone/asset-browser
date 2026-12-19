"""Side and oblique playback of identical clips, using evaluated Blender surfaces."""
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from surface import tile

out = Path(sys.argv[1])
labels = {'Fox': 'Fox  /  artist', 'Transfer': 'Hound  /  transfer', 'SkinTokens': 'Hound  /  SkinTokens'}
terrier = '--terrier' in sys.argv
if terrier:
    labels = {'Fox': 'Fitted transfer cage', 'Transfer': 'Terrier  /  transfer', 'SkinTokens': 'Terrier  /  SkinTokens'}
font = ImageFont.truetype('DejaVuSans.ttf', 23)
side = np.array([[0, 0, 1], [1, 0, 0], [0, -1, 0]])
angle = np.array([[.8, -.18, .6], [.6, .24, -.8], [0, -.954, -.3]])
with subprocess.Popen(['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                       '-s', '1620x840', '-r', '24', '-i', '-', '-threads', '3', '-c:v', 'libx264',
                       '-crf', '16', '-pix_fmt', 'yuv420p', str(out / 'compare.mp4')], stdin=subprocess.PIPE) as video:
    for clip, loops in [('Survey', 1), ('Walk', 4), ('Run', 3)]:
        data = np.load(out / f'{clip}.npz')
        faces = [data['fox_faces'], data['dog_faces'], data['dog_faces']]
        frames = []
        for poses in zip(*(data[key] for key in labels), strict=True):
            image = Image.new('RGB', (1620, 840), '#141923')
            brush = ImageDraw.Draw(image)
            brush.line((0, 357, 1620, 357), fill='#475364')
            for i, (label, points, indices) in enumerate(zip(labels.values(), poses, faces)):
                x = 540 * i
                brush.text((x + 270, 34), label, font=font, anchor='mm')
                for y, camera in [(65, side), (435, angle)]:
                    center, scale = ([-.025, -.25], 448) if terrier else ([.115, -.4], 280)
                    view = tile(points @ camera, indices, 540, 360, center, scale)
                    image.paste(view, (x, y), view)
            brush.text((24, 796), clip, font=font, fill='#77d6fc')
            frames.append(image.tobytes())
        for frame in frames * loops:
            video.stdin.write(frame)
if video.returncode:
    raise SystemExit(video.returncode)
