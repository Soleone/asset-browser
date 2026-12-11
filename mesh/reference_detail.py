"""Restore front-view character detail on the baked texture. Runs in the TRELLIS env for OpenCV."""
import sys

import cv2
import numpy as np
from PIL import Image

# Pixel rows in the standard 1024-square mannequin crop.
HEAD = 160
WAIST = 455


def pixels(triangle, size):
    """Pixel centers inside a projected triangle and their barycentric weights."""
    a, b, c = triangle
    matrix = np.array([a - c, b - c]).T
    if abs(np.linalg.det(matrix)) < 1e-8:
        return None
    x, y = np.maximum(0, np.ceil(triangle.min(0)).astype(int))
    right, bottom = np.minimum(size, np.floor(triangle.max(0)).astype(int) + 1)
    if x >= right or y >= bottom:
        return None
    j, i = np.mgrid[y:bottom, x:right].reshape(2, -1)
    u, v = np.linalg.inv(matrix) @ (np.array([i, j]) - c[:, None])
    w = 1 - u - v
    inside = (u >= 0) & (v >= 0) & (w >= 0)
    return j[inside], i[inside], np.stack([u[inside], v[inside], w[inside]], axis=1)


def align(image, positions):
    # Blender centers the character at its feet, facing -Y. Fit the square alpha crop to its height.
    rows, cols = np.where(np.asarray(image)[:, :, 3] > 204)
    if not len(rows) or np.ptp(rows) < max(256, np.ptp(cols)):
        return None
    height = int(np.ptp(rows))
    left = int(cols.min() + cols.max() - height) // 2
    top = int(rows.min())
    ref = np.asarray(image.crop((left, top, left + height, top + height)).resize((1024, 1024)))
    mask = (ref[:, :, 3] > 204).astype(np.uint8)
    screen = positions[:, :, [0, 2]] * [1, -1] + [512, 1024]
    depth = np.full(mask.shape, np.inf, np.float32)
    for tri, y in zip(screen, positions[:, :, 1]):
        sample = pixels(tri, 1024)
        if sample is not None:
            j, i, weights = sample
            depth[j, i] = np.minimum(depth[j, i], weights @ y)
    silhouette = np.isfinite(depth).astype(np.uint8)
    if (mask & silhouette).sum() < 0.8 * (mask | silhouette).sum():
        return None

    # A few pixels of drift can put eyes on brows. Register the head separately from the shoulders.
    search = cv2.copyMakeBorder(mask[:HEAD], 8, 8, 8, 8, cv2.BORDER_CONSTANT)
    match = cv2.matchTemplate(search, silhouette[:HEAD], cv2.TM_CCORR_NORMED)
    _, score, _, (dx, dy) = cv2.minMaxLoc(match)
    if score < 0.9:
        return None
    rgb = ref[:, :, :3].astype(np.float32)
    broad = cv2.GaussianBlur(rgb, (0, 0), 5)
    edge = cv2.distanceTransform(mask, cv2.DIST_L2, 3)
    field = np.dstack([rgb - broad, broad, edge])
    return field, cv2.erode(depth, np.ones((3, 3), np.uint8)), dx - 8, dy - 8


def bilinear(field, u, v):
    u, v = np.clip([u, v], 0, len(field) - 1)
    a, b = np.minimum(u.astype(int), len(field) - 2), np.minimum(v.astype(int), len(field) - 2)
    fx, fy = (u - a)[:, None], (v - b)[:, None]
    return ((1 - fy) * ((1 - fx) * field[b, a] + fx * field[b, a + 1]) +
            fy * ((1 - fx) * field[b + 1, a] + fx * field[b + 1, a + 1]))


def recover_detail(mesh, image, texture):
    """Blend only visible upper-body texels. Leave the original bake intact on alignment failure."""
    positions = mesh["positions"] * (1024 / mesh["height"])
    aligned = align(image, positions)
    if aligned is None:
        return False
    field, depth, dx, dy = aligned
    size = len(texture)
    charts = mesh["uv"] * [size, -size] + [-0.5, size - 0.5]
    facing = -mesh["normals"][:, :, 1]
    painted = np.zeros((size, size), np.uint8)
    delta = np.zeros_like(texture, dtype=np.float32)
    for tri, xyz, front in zip(charts, positions, facing):
        sample = pixels(tri, size)
        if sample is None:
            continue
        j, i, weights = sample
        painted[j, i] = 1
        if xyz[:, 2].max() < 1024 - WAIST or front.max() <= 0:
            continue
        x, y, z = (weights @ xyz).T
        u, v = 512 + x, 1024 - z
        nearest = depth[np.rint(v).astype(int).clip(0, 1023), np.rint(u).astype(int).clip(0, 1023)]
        # Fade at steep angles, occlusions, the cutout edge and the waist.
        weight = np.clip((weights @ front) / 0.45, 0, 1) * np.clip((nearest - y + 7) / 6, 0, 1)
        head = np.clip((HEAD + 60 - v) / 60, 0, 1)
        values = bilinear(field, u + dx * head, v + dy * head)
        weight *= np.clip((values[:, 6] - 1) / 5, 0, 1) * np.clip((WAIST - v) / 80, 0, 1)
        # Keep most broad lighting out of the base color. Retain fine contrast, especially on faces.
        tint = (0.22 + 0.25 * head[:, None]) * (values[:, 3:6] - texture[j, i])
        detail = (0.65 + 0.35 * head[:, None]) * values[:, :3]
        delta[j, i] = weight[:, None] * (tint + detail)

    # Extend the change through xatlas padding without crossing into another chart.
    distance, labels = cv2.distanceTransformWithLabels(1 - painted, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    pad = (distance > 0) & (distance <= 4)
    delta[pad] = delta[painted != 0][labels[pad] - 1]
    texture[:] = np.rint(texture + delta).clip(0, 255)
    return True


if __name__ == "__main__":
    geometry, reference, base_color = sys.argv[1:]
    texture = np.array(Image.open(base_color).convert("RGB"))
    with np.load(geometry) as mesh:
        applied = recover_detail(mesh, Image.open(reference).convert("RGBA"), texture)
    if applied:
        Image.fromarray(texture).save(base_color)
    print("applied" if applied else "skipped")
