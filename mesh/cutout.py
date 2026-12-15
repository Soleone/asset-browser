"""Cuts the object out of a reference image with BiRefNet (MIT), so no mesh model builds the floor or shadows in.
Runs by itself, so a cutout never waits for a mesh model to load.

usage: python cutout.py <image> <out.png>
"""
import sys
from PIL import Image
from trellis2.pipelines import rembg

model = rembg.BiRefNet("ZhengPeng7/BiRefNet")
model.to("cuda")
model(Image.open(sys.argv[1]).convert("RGB")).save(sys.argv[2])
