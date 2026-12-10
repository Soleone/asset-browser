"""Between stages 1 and 2: cut the object out of a reference image with BiRefNet (MIT), so the mesh model doesn't
build the floor or shadows in. Run in the TRELLIS.2 env (it has BiRefNet's dependencies).

usage: python cutout.py <out_dir> <image>...  -> <out_dir>/<stem>.png with alpha
"""
import argparse
from pathlib import Path

import torch
from PIL import Image
from torchvision import transforms
from transformers import AutoModelForImageSegmentation

parser = argparse.ArgumentParser()
parser.add_argument("out", type=Path)
parser.add_argument("images", type=Path, nargs="+")
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)

model = AutoModelForImageSegmentation.from_pretrained("ZhengPeng7/BiRefNet", trust_remote_code=True).cuda().eval()
prepare = transforms.Compose([
    transforms.Resize((1024, 1024)), transforms.ToTensor(),
    transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
])
for path in args.images:
    image = Image.open(path).convert("RGB")
    with torch.no_grad():
        mask = model(prepare(image).unsqueeze(0).cuda())[-1].sigmoid()[0, 0].cpu()
    image.putalpha(transforms.ToPILImage()(mask).resize(image.size))
    image.save(args.out / f"{path.stem}.png")
    print(path.stem)
