"""CPU flat-shaded mesh tiles for the quadruped trials."""
import numpy as np
from PIL import Image, ImageDraw


def tile(points, faces, width, height, center, scale):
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
