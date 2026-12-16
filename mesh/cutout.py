"""Cuts the object out of a reference image with BiRefNet (MIT), so no mesh model builds the floor or shadows in.
Runs by itself, so a cutout never waits for a mesh model to load.

usage: python cutout.py <image> <out.png> [<cutout.png>]    a third picture lends its outline, so a skin keeps the shape
"""
import sys
from PIL import Image

image = Image.open(sys.argv[1]).convert("RGB")
if sys.argv[3:]:
    outline = Image.open(sys.argv[3]).getchannel("A")
    image = image.resize(outline.size, Image.LANCZOS)
    image.putalpha(outline)
else:
    from trellis2.pipelines import rembg
    model = rembg.BiRefNet("ZhengPeng7/BiRefNet")
    model.to("cuda")
    image = model(image)
image.save(sys.argv[2])
