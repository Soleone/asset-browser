"""Render Blender-sampled Manny surfaces with a fixed root-following camera."""
import subprocess
import sys
from pathlib import Path

import moderngl as gl
import numpy as np
from PIL import Image, ImageDraw, ImageFont

out = Path(sys.argv[1])
ctx = gl.create_standalone_context(backend='egl')
print(ctx.info['GL_RENDERER'])
ctx.enable(gl.DEPTH_TEST)
shader = ctx.program(vertex_shader='''
#version 330
in vec3 pos;
out vec3 p;
void main() {
    p = pos;
    gl_Position = vec4(dot(p.xy, vec2(.74,.67)) / .9, (p.z-.95)/1.12, dot(p.xy,vec2(-.67,.74))*.5, 1);
}
''', fragment_shader='''
#version 330
in vec3 p;
out vec4 color;
void main() {
    vec3 n = normalize(cross(dFdx(p), dFdy(p)));
    float light = max(dot(n, normalize(vec3(.1,-.6,1))), 0.);
    color = vec4(vec3(.71,.83,.95) * (.38+.65*light), 1.);
}
''')
faces = ctx.buffer(np.load(out / 'faces.npy').tobytes())
clips = {p.stem: np.load(p, mmap_mode='r') for p in out.glob('*.npy') if p.stem != 'faces'}
vertices = ctx.buffer(reserve=clips['reference'][0].nbytes)
geometry = ctx.vertex_array(shader, [(vertices, '3f', 'pos')], faces)
target = ctx.simple_framebuffer((720, 900))
target.use()
font = ImageFont.truetype('DejaVuSans.ttf', 20)
columns = ['reference', 'transition-17', 'transition-41', 'swing-17', 'swing-41']
labels = ['Reference walk', 'Idle to walk  /  17', 'Idle to walk  /  41', 'Heavy swing  /  17', 'Heavy swing  /  41']
comparison = len(sys.argv) == 3
if comparison:
    baseline = Path(sys.argv[2])
    for seed in (17, 41):
        clips[f'old-{seed}'] = np.load(baseline / f'transition-{seed}.npy', mmap_mode='r')
    columns = ['reference', 'old-17', 'transition-17', 'old-41', 'transition-41']
    labels = ['Reference walk', '17  /  Before', '17  /  Corrected', '41  /  Before', '41  /  Corrected']
with subprocess.Popen(['ffmpeg', '-v', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '1800x540',
                       '-r', '15', '-i', '-', '-c:v', 'libx264', '-threads', '3', '-crf', '16', '-pix_fmt', 'yuv420p',
                       '-movflags', '+faststart', str(out / 'compare.mp4')], stdin=subprocess.PIPE) as video:
    for frame in range(75):
        canvas = Image.new('RGB', (1800, 540), '#101620')
        draw = ImageDraw.Draw(canvas)
        for i, key in enumerate(columns):
            clip = clips[key]
            index = frame % (len(clip) - 1) if i == 0 else min(frame, len(clip) - 1)
            vertices.write(clip[index].tobytes())
            target.clear(.063, .086, .125, depth=1)
            geometry.render()
            view = Image.frombytes('RGB', target.size, target.read(components=3), 'raw', 'RGB', 0, -1)
            canvas.paste(view.resize((360, 450), Image.Resampling.LANCZOS), (360 * i, 44))
            draw.text((360 * i + 180, 28), labels[i], fill='#d1dfef', font=font, anchor='mm')
        draw.line((0, 460, 1800, 460), fill='#435166')
        note = 'Idle to walk  /  Same source motion' if comparison else 'Swings hold after 4 s'
        draw.text((24, 500), f'{frame / 15:.2f} s     /     Root-following camera     /     {note}', font=font)
        video.stdin.write(canvas.tobytes())
if video.returncode:
    raise SystemExit(video.returncode)
