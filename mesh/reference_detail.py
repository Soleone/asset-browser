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


def masked_blur(image, mask_f, sigma):
    """Gaussian blur normalized by mask weight so black background does not bleed across silhouettes."""
    num = cv2.GaussianBlur(image * mask_f[:, :, None], (0, 0), sigma)
    den = cv2.GaussianBlur(mask_f, (0, 0), sigma)
    return num / np.maximum(den[:, :, None], 1e-4)


def detect_hair_cap(luma_head, sil_head):
    """Dark region connected to the outer head silhouette (hair cap/bangs), excluding isolated eyes/brows/mouth."""
    sil = sil_head > 0
    if not sil.any():
        return np.zeros_like(sil, dtype=bool)
    dark = (luma_head < 58.0) & sil
    eroded = cv2.erode(sil_head, np.ones((5, 5), np.uint8)) > 0
    rim = sil & (~eroded)
    num_labels, labels = cv2.connectedComponents(dark.astype(np.uint8), connectivity=8)
    hair = np.zeros_like(sil, dtype=bool)
    for lbl in range(1, num_labels):
        comp = labels == lbl
        if (comp & rim).any() and comp.sum() >= 60:
            hair |= comp
    # Without clearly brighter skin next to it, this is dark skin or a helmet rather than hair.
    skin = sil & ~hair
    if not hair.any() or not skin.any() or np.median(luma_head[skin]) < np.median(luma_head[hair]) + 40:
        return np.zeros_like(sil)
    return cv2.dilate(hair.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0


def align(image, positions, charts, texture):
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
    baked = np.zeros((1024, 1024, 3), np.float32)
    tex_size = len(texture)
    for tri, uv_tri, y in zip(screen, charts, positions[:, :, 1]):
        sample = pixels(tri, 1024)
        if sample is None:
            continue
        j, i, weights = sample
        z = weights @ y
        closer = z < depth[j, i]
        if not closer.any():
            continue
        jc, ic, wc = j[closer], i[closer], weights[closer]
        depth[jc, ic] = z[closer]
        if jc.min() < HEAD + 80:
            uv_pt = wc @ uv_tri
            ui = np.rint(uv_pt[:, 0]).astype(int).clip(0, tex_size - 1)
            vj = np.rint(uv_pt[:, 1]).astype(int).clip(0, tex_size - 1)
            baked[jc, ic] = texture[vj, ui]

    silhouette = np.isfinite(depth).astype(np.uint8)
    if (mask & silhouette).sum() < 0.8 * (mask | silhouette).sum():
        return None

    # Register the outer head silhouette first.
    search = cv2.copyMakeBorder(mask[:HEAD], 8, 8, 8, 8, cv2.BORDER_CONSTANT)
    match = cv2.matchTemplate(search, silhouette[:HEAD], cv2.TM_CCORR_NORMED)
    _, score, _, (dx, dy) = cv2.minMaxLoc(match)
    if score < 0.9:
        return None
    sdx, sdy = dx - 8, dy - 8

    rgb = ref[:, :, :3].astype(np.float32)
    ref_luma = (0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]).astype(np.float32)
    baked_luma = (0.299 * baked[:, :, 0] + 0.587 * baked[:, :, 1] + 0.114 * baked[:, :, 2]).astype(np.float32)

    hair_baked = detect_hair_cap(baked_luma[:HEAD], silhouette[:HEAD])
    hair_ref = detect_hair_cap(ref_luma[:HEAD], mask[:HEAD])

    # Refine head offset using interior facial luminance above the neck (v < 140), excluding the hair cap,
    # so pitched heads align projected eyes and lips onto the mesh's actual eye sockets and mouth.
    interior = (cv2.erode(silhouette[:HEAD], np.ones((9, 9), np.uint8)) > 0) & (~hair_baked)
    interior[140:, :] = False
    ys, xs = np.where(interior)
    feat_dx, feat_dy = sdx, sdy
    if len(ys) >= 200:
        tpl = baked_luma[ys, xs]
        if tpl.std() > 6.0:
            tpl_z = tpl - tpl.mean()
            tpl_norm = float(np.linalg.norm(tpl_z))
            base_hair = hair_ref[(ys + sdy).clip(0, HEAD - 1), (xs + sdx).clip(0, 1023)].mean()
            hair_limit = max(0.20, float(base_hair) + 0.12)
            best_corr, base_corr = -2.0, -2.0
            for oy in range(sdy - 16, sdy + 17):
                yy = ys + oy
                if yy.min() < 0 or yy.max() >= HEAD:
                    continue
                for ox in range(sdx - 4, sdx + 5):
                    xx = xs + ox
                    if xx.min() < 0 or xx.max() >= 1024:
                        continue
                    if (mask[yy, xx] == 0).mean() > 0.10 or hair_ref[yy, xx].mean() > hair_limit:
                        continue
                    patch = ref_luma[yy, xx]
                    pz = patch - patch.mean()
                    pn = float(np.linalg.norm(pz))
                    if pn < 1e-4:
                        continue
                    corr = float(np.dot(tpl_z, pz) / (tpl_norm * pn))
                    if ox == sdx and oy == sdy:
                        base_corr = corr
                    if corr > best_corr:
                        best_corr = corr
                        feat_dx, feat_dy = ox, oy
            if best_corr < 0.40 or best_corr < base_corr + 0.03:
                feat_dx, feat_dy = sdx, sdy

    hair_full = np.zeros((1024, 1024), np.float32)
    hair_full[:HEAD] = cv2.GaussianBlur(hair_baked.astype(np.float32), (0, 0), 1.5)
    hair_ref_full = np.zeros((1024, 1024), np.float32)
    hair_ref_full[:HEAD] = cv2.GaussianBlur(hair_ref.astype(np.float32), (0, 0), 1.5)

    broad_ref = masked_blur(rgb, mask.astype(np.float32), 7)
    broad_baked = masked_blur(baked, silhouette.astype(np.float32), 10)
    edge = cv2.distanceTransform(mask, cv2.DIST_L2, 3)
    field = np.dstack([rgb - broad_ref, broad_ref, edge, hair_ref_full])
    return field, broad_baked, hair_full, cv2.erode(depth, np.ones((3, 3), np.uint8)), sdx, sdy, feat_dx, feat_dy


def bilinear(field, u, v):
    u, v = np.clip([u, v], 0, len(field) - 1)
    a, b = np.minimum(u.astype(int), len(field) - 2), np.minimum(v.astype(int), len(field) - 2)
    fx, fy = (u - a)[:, None], (v - b)[:, None]
    return ((1 - fy) * ((1 - fx) * field[b, a] + fx * field[b, a + 1]) +
            fy * ((1 - fx) * field[b + 1, a] + fx * field[b + 1, a + 1]))


def recover_detail(mesh, image, texture, own_head=False):
    """Blend only visible upper-body texels. Leave the original bake intact on alignment failure. A head of its own, built
    from a close-up, has more detail than the picture, which would blur it."""
    positions = mesh["positions"] * (1024 / mesh["height"])
    size = len(texture)
    charts = mesh["uv"] * [size, -size] + [-0.5, size - 0.5]
    aligned = align(image, positions, charts, texture)
    if aligned is None:
        return False
    field, broad_baked, hair_full, depth, sdx, sdy, dx, dy = aligned
    shift_mag = float(np.hypot(dx - sdx, dy - sdy))
    replace_strength = float(np.clip(shift_mag / 3.0, 0.0, 1.0))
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
        # Keep face_shift = 1.0 across the entire face and chin (v <= 140), fading only across the neck/collar
        # (v in 140..165) so vertical shifts never warp or split the mouth.
        face_shift = np.clip((HEAD + 5 - v) / 25.0, 0, 1)
        head = np.clip((HEAD + 60 - v) / 60.0, 0, 1)
        values = bilinear(field, u + sdx + (dx - sdx) * face_shift, v + sdy + (dy - sdy) * face_shift)
        weight *= np.clip((values[:, 6] - 1) / 5, 0, 1) * np.clip((WAIST - v) / 80, 0, 1)
        if own_head:
            weight *= np.clip((v - HEAD) / 30, 0, 1)

        bb = bilinear(broad_baked, u, v)
        hb = bilinear(hair_full[:, :, None], u, v)[:, 0]
        hr = values[:, 7]
        ref_luma = 0.299 * values[:, 3] + 0.587 * values[:, 4] + 0.114 * values[:, 5]
        bak_luma = 0.299 * bb[:, 0] + 0.587 * bb[:, 1] + 0.114 * bb[:, 2]
        # Protect baked hair cap from forehead skin (eliminating the hairline band) and stop feature-shifted
        # reference hair from painting dark blotches onto exposed skin without erasing unshifted brows under a brim.
        weight *= np.clip(1.0 - hb, 0, 1)
        if shift_mag > 0:
            hr_base = bilinear(field[:, :, 7:8], u + sdx, v + sdy)[:, 0]
            ref_raw = values[:, :3] + values[:, 3:6]
            ref_raw_luma = 0.299 * ref_raw[:, 0] + 0.587 * ref_raw[:, 1] + 0.114 * ref_raw[:, 2]
            hair_onto_skin = (hr > 0.5) & (hr_base < 0.5) & (bak_luma > 90.0) & (ref_raw_luma < 75.0)
            weight *= np.where(hair_onto_skin, 0.0, 1.0)
        weight *= np.clip((85.0 - np.abs(ref_luma - bak_luma)) / 30.0, 0, 1)

        # Only use frequency-separated broad_baked replacement when feature alignment shifted the face;
        # unshifted faces keep crisp baked collar/jaw boundaries without blurring across them.
        replace = replace_strength * face_shift[:, None]
        broad_mix = 0.22 + 0.63 * face_shift[:, None]
        target_face = bb + broad_mix * (values[:, 3:6] - bb) + (0.65 + 0.35 * head[:, None]) * values[:, :3]
        target_keep = (
            texture[j, i]
            + (0.22 + 0.25 * head[:, None]) * (values[:, 3:6] - texture[j, i])
            + (0.65 + 0.35 * head[:, None]) * values[:, :3]
        )
        target = replace * target_face + (1.0 - replace) * target_keep
        delta[j, i] = weight[:, None] * (target - texture[j, i])

    # Extend the change through xatlas padding without crossing into another chart.
    distance, labels = cv2.distanceTransformWithLabels(1 - painted, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    pad = (distance > 0) & (distance <= 4)
    delta[pad] = delta[painted != 0][labels[pad] - 1]
    texture[:] = np.rint(texture + delta).clip(0, 255)
    return True


if __name__ == "__main__":
    geometry, reference, base_color, *own_head = sys.argv[1:]
    texture = np.array(Image.open(base_color).convert("RGB"))
    with np.load(geometry) as mesh:
        applied = recover_detail(mesh, Image.open(reference).convert("RGBA"), texture, bool(own_head))
    if applied:
        Image.fromarray(texture).save(base_color)
    print("applied" if applied else "skipped")
