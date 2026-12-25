# Libraries built for Windows

TRELLIS.2, Pixal3D and Kimodo need libraries that have no Windows version we can use. We built them, so nobody else needs a compiler, and [install.py](../install.py) downloads them from [one GitHub release](https://github.com/Soleone/supplydrop/releases/tag/windows-wheels-1). They are for Python 3.11 (CoACD: Blender's Python 3.13), PyTorch 2.8.0 with CUDA 12.8, and RTX 40 and 50 cards. They have only run on an RTX 4090.

| Wheel | Source | Changed by |
| --- | --- | --- |
| `coacd` | [CoACD](https://github.com/SarahWeiii/CoACD) `841fcd6` | `CoACD.patch`: optimized build with Microsoft's compiler |
| `cumesh` | [CuMesh](https://github.com/JeffreyXiang/CuMesh) `12289e1`, with [cuBVH](https://github.com/ashawkey/cubvh) `de1badf` | `CuMesh.patch`: compiles; `cubvh.patch`: CuMesh's namespace, and builds the search tree on several threads |
| `flex_gemm` | [FlexGEMM](https://github.com/JeffreyXiang/FlexGEMM) `6dd94a8` | `FlexGEMM.patch`: compiles |
| `o_voxel` | `o-voxel` in [TRELLIS.2](https://github.com/microsoft/TRELLIS.2) `75fbf01` | `TRELLIS.2.patch`: compiles |
| `natten` | [NATTEN](https://pypi.org/project/natten/0.21.0/#files) 0.21.0, the source from PyPI | `natten.patch`: compiles |
| `kimodo` | [Kimodo](https://github.com/nv-tlabs/kimodo) `e1c219c` | |
| `py_soma_x` | [SOMA-X](https://github.com/NVlabs/SOMA-X) `01ab5b5` | |

CuMesh comes with an older cuBVH, partly under an NVIDIA license for research and evaluation only. The newer one was rewritten and is MIT.

## Build your own

You need the C++ build tools of Visual Studio 2022, [uv](https://docs.astral.sh/uv/), [micromamba](https://mamba.readthedocs.io) and git. Run this in one Command Prompt, in an empty folder, with `PATCHES` set to this folder:

```bat
set PATCHES=C:\path\to\supplydrop\mesh\windows
micromamba create -y -p cuda --override-channels -c nvidia -c conda-forge cuda-nvcc=12.8 cuda-cudart-dev=12.8 cuda-libraries-dev=12.8
uv venv env --python 3.11
uv pip install --python env torch==2.8.0 --index-url https://download.pytorch.org/whl/cu128
uv pip install --python env setuptools wheel ninja cmake "numpy<2.3"

call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
set DISTUTILS_USE_SDK=1
set CUDA_HOME=%CD%\cuda\Library
set CUDA_PATH=%CUDA_HOME%
set PATH=%CD%\env\Scripts;%CUDA_HOME%\bin;%PATH%
set LIB=%CUDA_HOME%\lib;%LIB%
set INCLUDE=%CUDA_HOME%\include\targets\x64;%INCLUDE%
rem 8.9 is RTX 40, 12.0 is RTX 50
set TORCH_CUDA_ARCH_LIST=8.9;12.0
```

Then clone a library with `--recursive`, check out its commit, apply its patch with `git apply`, and build it:

```bat
git clone --recursive https://github.com/JeffreyXiang/FlexGEMM && cd FlexGEMM
git checkout 6dd94a8 && git apply %PATCHES%\FlexGEMM.patch && cd ..
uv build --wheel --no-build-isolation --python env --out-dir wheels FlexGEMM
```

- **CuMesh:** before building, replace the files in `third_party\cubvh` with cuBVH at its commit, cloned with `--recursive`, and apply `cubvh.patch` there.
- **o_voxel:** apply the patch in TRELLIS.2 and build its `o-voxel` folder.
- **NATTEN:** set `NATTEN_CUDA_ARCH=8.9;12.0` and `CMAKE_GENERATOR=Ninja`, and add the `libs` folder of Python 3.11 to `LIB`. Run `python setup.py bdist_wheel` in its folder. It takes the longest.
- **CoACD:** set `CMAKE_GENERATOR=Ninja` and build with `--python 3.13`, without `--no-build-isolation`.
- **Kimodo and SOMA-X:** set `CMAKE_GENERATOR=Ninja` and build without `--no-build-isolation`.

Put all the wheels in one folder, set `SUPPLYDROP_WHEELS` to it before starting Supplydrop, and install the model again from an empty folder. A new version of a library may no longer need its patch, or need another one.
