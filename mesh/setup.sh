#!/usr/bin/env bash
# Mesh generation envs in WSL (Linux, NVIDIA GPU): FLUX.2 klein for images, TRELLIS.2 for meshes, Blender for cleanup.
# usage: MESH_MODELS=~/.local/share/asset-gen HF_HOME=/mnt/d/.../hf mesh/setup.sh
# Blender is unpacked to $MESH_MODELS/blender by hand, and SKM_Manny_Simple.fbx (exported from Unreal) put in
# $MESH_MODELS/mannequin first; see mesh/README.md.
set -euo pipefail
: "${MESH_MODELS:?}" "${HF_HOME:?}"
HERE="$(cd "$(dirname "$0")" && pwd)"

# Images: FLUX.2 [klein] 4B through diffusers (Flux2KleinPipeline needs a diffusers newer than its last release).
I="$MESH_MODELS/image/.venv"
[ -x "$I/bin/python" ] || uv venv "$I" --python 3.12
uv pip install --python "$I/bin/python" torch --index-url https://download.pytorch.org/whl/cu128
uv pip install --python "$I/bin/python" "transformers>=5" accelerate pillow "git+https://github.com/huggingface/diffusers"

# Meshes: TRELLIS.2 without conda or a system CUDA; micromamba provides CUDA 12.4 nvcc and gcc 12 for the extensions.
T="$MESH_MODELS/trellis2"; MM="$MESH_MODELS/bin/micromamba"; P="$T/env/bin/python"
if [ ! -x "$MM" ]; then
  mkdir -p "$MESH_MODELS/bin"
  curl -Ls https://micro.mamba.pm/api/micromamba/linux-64/latest | tar -xj -C "$MESH_MODELS" bin/micromamba
fi
[ -d "$T/TRELLIS.2" ] || git clone -b main --recursive https://github.com/microsoft/TRELLIS.2.git "$T/TRELLIS.2"
[ -x "$P" ] || "$MM" create -y -p "$T/env" -c nvidia/label/cuda-12.4.1 -c conda-forge python=3.10 cuda-toolkit=12.4 gxx=12 gcc=12 ninja
(
  export PATH="$T/env/bin:$PATH" CUDA_HOME="$T/env" TORCH_CUDA_ARCH_LIST=8.9 MAX_JOBS=8
  pip() { uv pip "$@" --python "$P"; }
  pip install torch==2.6.0 torchvision==0.21.0 --index-url https://download.pytorch.org/whl/cu124
  pip install imageio imageio-ffmpeg tqdm easydict opencv-python-headless trimesh "transformers<5" pandas zstandard kornia timm pillow setuptools wheel
  pip install git+https://github.com/EasternJournalist/utils3d.git@9a4eb15e4021b67b12c460c7057d642626897ec8
  pip install flash-attn==2.7.3 --no-build-isolation
  mkdir -p "$T/ext"
  for repo in JeffreyXiang/CuMesh JeffreyXiang/FlexGEMM; do
    d="$T/ext/$(basename $repo)"; [ -d "$d" ] || git clone --recursive "https://github.com/$repo.git" "$d"
    pip install "$d" --no-build-isolation
  done
  # shortcut: nvdiffrast is NVIDIA non-commercial; installed for evaluation only because o_voxel imports it. Production export avoids calling it.
  [ -d "$T/ext/nvdiffrast" ] || git clone -b v0.4.0 https://github.com/NVlabs/nvdiffrast.git "$T/ext/nvdiffrast"
  pip install "$T/ext/nvdiffrast" --no-build-isolation
  pip install "$T/TRELLIS.2/o-voxel" --no-build-isolation
  "$P" -c "import torch, flash_attn, cumesh, flex_gemm, o_voxel; print('ok', torch.__version__, torch.cuda.is_available())"
)

# Cleanup: Blender's Python needs xatlas for UVs and CoACD for collision.
"$MESH_MODELS/blender" -b --python-expr "import subprocess, sys; subprocess.check_call([sys.executable, '-m', 'pip', 'install', 'xatlas', 'coacd'])"

# The A-pose that character images are drawn over.
"$MESH_MODELS/blender" -b --python "$HERE/render_pose.py" -- "$MESH_MODELS/mannequin/SKM_Manny_Simple.fbx" "$MESH_MODELS/mannequin/pose-open.png"
