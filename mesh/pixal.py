"""Pixal3D (MIT) behind the same three calls mesh_trellis.py makes to TRELLIS.2. It follows the picture more closely,
because it first works out the camera the picture was taken with. Runs in MESH_MODELS/pixal3d/env."""
import os, sys
from pathlib import Path

HOME = Path(os.environ["MESH_MODELS"]) / "pixal3d"
sys.path.insert(0, str(HOME / "code"))
import inference
import torch
from PIL import Image
from moge.model.v1 import MoGeModel
from pixal3d.pipelines import rembg

os.environ["PYTORCH_CUDA_ALLOC_CONF"] = ""  # inference asks for expandable segments, which break under WSL here
rembg.BiRefNet = lambda model_name: None  # every input is already cut out
# Pixal3D's own export turns its axes this way; TRELLIS.2 meshes already match.
TURN = [[-1.0, 0, 0], [0, 0, 1], [0, 1, 0]]
moge = None


def load():
    global moge
    pipeline = inference.init_pipeline(str(HOME / "model"), low_vram=True)
    # MoGe-1 is MIT; the MoGe-2 that Pixal3D names moved to a non-commercial license.
    moge = MoGeModel.from_pretrained("Ruicheng/moge-vitl").eval()
    return pipeline


def reconstruct(pipeline, image, seed, type):
    picture = pipeline.preprocess_image(Image.open(image))
    camera = Path(image).with_suffix(".camera.png")
    picture.save(camera)
    moge.cuda()
    try:
        params = inference.get_camera_params_wild_moge(str(camera), moge)
    finally:
        camera.unlink()
        moge.cpu()
    torch.cuda.empty_cache()
    torch.manual_seed(seed)
    return pipeline.run(picture, camera_params=params, seed=seed, preprocess_image=False, pipeline_type=type,
                        max_num_tokens=49152)[0]


def unload(pipeline):
    pass  # low_vram already moved every part back to system memory
