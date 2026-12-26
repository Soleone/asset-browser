"""How far heads built from one picture are from it. The same picture gives clean eyes with one seed and smears with
the next, so mesh_trellis.py builds several and keeps the closest. Pictures are H x W x 3 from 0 to 1, square, on black, and filled
by what they show."""
import sys
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F

sys.path.insert(0, str(Path(__file__).parent.parent))
import tones

SIZE = 768
# What builds of one head usually differ by, so that both count alike.
TINT, LIGHT = .0025, .0095


def seen(points, colors, view, size):
    """What a camera at yaw, pitch and nearness sees of the points, framed like the mesh models frame a picture: they
    fill it. Colors from 0 to 1, and which pixels are covered."""
    yaw, pitch, near = view
    right = np.array([np.cos(yaw), np.sin(yaw), 0])
    away = np.array([-np.sin(yaw) * np.cos(pitch), np.cos(yaw) * np.cos(pitch), -np.sin(pitch)])
    right, up, away = torch.tensor(np.stack([right, np.cross(right, away), away]), dtype=torch.float32, device=points.device)
    depth = points @ away
    across = torch.stack([points @ right, -(points @ up)], 1) / (1 + near * depth)[:, None]
    low, high = across.min(0).values, across.max(0).values
    column, row = (((across - (low + high) / 2) / (high - low).max() + .5) * (size - 1)).long().clamp(0, size - 2).T
    # Two pixels wide, so that nothing behind shines through.
    cells = torch.cat([(row + down) * size + column + aside for down in (0, 1) for aside in (0, 1)])
    depth, colors = depth.repeat(4), colors.repeat(4, 1)
    nearest = torch.full((size * size,), torch.inf, device=points.device).scatter_reduce(0, cells, depth, "amin")
    front = depth < nearest[cells] + 1.5 / size
    count = torch.zeros(size * size, device=points.device).index_add(0, cells[front], torch.ones_like(depth[front]))
    sums = torch.zeros(size * size, 3, device=points.device).index_add(0, cells[front], colors[front])
    return (sums / count.clamp(min=1)[:, None]).reshape(size, size, 3), (count > 0).reshape(size, size)


def find_view(points, colors, picture):
    """The camera from which the outline and the lights and darks match the picture best."""
    size = 96
    some = torch.randperm(len(points), generator=torch.Generator().manual_seed(0))[:100_000].to(points.device)
    points, colors = points[some], colors[some]
    small = F.interpolate(torch.cat([picture, (picture.amax(2, keepdim=True) > .02).float()], 2).permute(2, 0, 1)[None],
                          (size, size), mode="area")[0]
    light, covered = small[:3].mean(0), small[3] > .5

    def match(view):
        shown, has = seen(points, colors, view, size)
        both = has & covered
        alike = torch.corrcoef(torch.stack([shown.mean(2)[both], light[both]]))[0, 1]
        return float(both.sum() / (has | covered).sum() + .5 * alike)

    best = max(((yaw, pitch, near) for yaw in np.radians(range(-50, 51, 10)) for pitch in (-.2, 0, .2, .4, .6)
                for near in (.2, .5)), key=match)
    for step in (.1, .04, .015):
        for _ in range(4):
            best = max([best, *((best[0] + yaw * step, best[1] + pitch * step, min(max(best[2] + near * step, 0), .8))
                                for yaw, pitch, near in np.r_[np.eye(3), -np.eye(3)])], key=match)
    return best


def blurred(planes, mask, spread):
    """planes, C x H x W, averaged over some pixels of what the mask covers."""
    reach = torch.arange(-3 * spread, 3 * spread + 1, device=planes.device)
    kernel = torch.exp(-(reach / spread) ** 2 / 2)
    kernel = (kernel / kernel.sum()).reshape(1, 1, 1, -1)

    def blur(planes):
        across = F.conv2d(planes[:, None], kernel, padding=(0, 3 * spread))
        return F.conv2d(across, kernel.transpose(2, 3), padding=(3 * spread, 0))[:, 0]
    return blur(planes * mask) / (blur(mask[None].float()) + 1e-3)


def oklab(image):
    return torch.tensor(tones.oklab(image.cpu().numpy()), dtype=torch.float32, device=image.device)


def framed(picture, box):
    """The part of a picture that box names, as left, top and size in shares of its width."""
    left, top, size = (round(share * picture.shape[1]) for share in box)
    part = picture[top:top + size, left:left + size].permute(2, 0, 1)[None]
    return F.interpolate(part, (SIZE, SIZE), mode="bilinear", antialias=True)[0].permute(1, 2, 0)


def difference(points, colors, view, picture, box):
    """points and colors: a head, facing -Y. picture: what it was built from. box: where the face is in
    it. How far the tints are off, and how far lights and darks are off around the eyes, the mouth and other
    fine features. Only good for comparing heads built from the same picture."""
    shown, wanted = framed(seen(points, colors, view, 1024)[0], box), framed(picture, box)
    mask = (wanted.amax(2) > .02) & (shown.amax(2) > .02)
    ours, theirs = oklab(shown), oklab(wanted)
    # What the whole is off by is corrected later.
    ours = (ours - ours[mask].mean(0) + theirs[mask].mean(0)).permute(2, 0, 1)
    theirs = theirs.permute(2, 0, 1)
    tint = (blurred(ours[1:], mask, 8) - blurred(theirs[1:], mask, 8)).norm(dim=0)[mask].mean()
    around = blurred(theirs[:1], mask, 40)
    skin = mask & (around[0] > around[0][mask].median())  # hair has the most lines, and never matches
    fine = blurred((theirs[:1] - blurred(theirs[:1], mask, 24)).abs(), mask, 12) * skin
    light = ((blurred(ours[:1], mask, 5) - blurred(theirs[:1], mask, 5)).abs() * fine).sum() / fine.sum()
    return float(tint / TINT + light / LIGHT)


def missing(points, colors, view, picture, box):
    """How little of the face in the picture can be found on the head, piece by piece and near where it should be, from 0
    to 1. Under a helmet or in a hood the features are small and dark, and difference() misses eyes that came out black."""
    size, piece, near = 512, 28, 14
    left, top, width = (round(share * size) for share in box)
    light = lambda image: tones.oklab(image.cpu().numpy())[:, :, 0].astype(np.float32)
    shown = light(seen(points, colors, view, size)[0])
    wanted = light(F.interpolate(picture.permute(2, 0, 1)[None], (size, size), mode="area")[0].permute(1, 2, 0))
    found, weights = [], []
    for y in range(top, top + width - piece, piece // 2):
        for x in range(left, left + width - piece, piece // 2):
            part = wanted[y:y + piece, x:x + piece]
            if part.std() < .015:  # plain skin is everywhere
                continue
            around = shown[y - near:y + piece + near, x - near:x + piece + near]
            found.append(max(0, cv2.matchTemplate(around, part, cv2.TM_CCOEFF_NORMED).max()))
            weights.append(part.std())
    return 1 - float(np.average(found, weights=weights)) if found else 1.
