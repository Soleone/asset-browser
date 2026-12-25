"""Installs one model in its folder of MESH_MODELS: python3 install.py trellis2|flux2|flux3|hidream|pixal3d|kimodo|stable-audio <GB on disk>
Windows needs nothing beforehand but uv; what TRELLIS.2, Pixal3D and Kimodo would compile comes ready-made (see
windows/README.md), or from SUPPLYDROP_WHEELS, a folder with builds of your own. On Linux mesh/setup.sh installs
TRELLIS.2, motion/README.md and audio/README.md say how to get Kimodo and Stable Audio, and Pixal3D compiles.
Prints "step: ..." lines, and ends with everything it started when stdin closes. Run it again to go on where it stopped:
until it has finished, the folder holds .installing. The versions are the ones each model was tried with."""
import hashlib, os, shutil, subprocess, sys, tempfile, urllib.request, zipfile
from pathlib import Path

from model_files import FILES, MODELS, folder, home, is_link, place, progress, size, step
from processes import WINDOWS, python_of, stop_with_stdin

TRELLIS = MODELS / "trellis2/env"
name, gigabytes = sys.argv[1], int(sys.argv[2])
HOME = home(name)
ENV = HOME / (".venv" if name in ("flux2", "kimodo") else "env")
PY = python_of(ENV)
# On Linux it is not on the PATH of a command that Windows starts in WSL.
UV = MODELS / "uv.exe" if WINDOWS else shutil.which("uv") or str(Path.home() / ".local/bin/uv")
# On Windows PyPI only has PyTorch for the processor.
TORCH = ["--index-url", "https://download.pytorch.org/whl/cu132"] if WINDOWS else []
WHEELS = "https://github.com/Soleone/supplydrop/releases/download/windows-wheels-1/"
WHEEL_FILES = {
    "coacd": "coacd-1.0.14-cp313-abi3-win_amd64.whl#sha256=d4532ad782e5828a2e104c9b1f3b7a38eb5595e1afa716682f570ca1af01f33b",
    "cumesh": "cumesh-0.0.1-cp311-cp311-win_amd64.whl#sha256=3e6b5af3015a7de4d23e910f3d1f91d5ee505eb29a053fd82d8d452aa3c21ed1",
    "flex_gemm": "flex_gemm-1.0.0-cp311-cp311-win_amd64.whl#sha256=d90a13fe02925d098d500566b2756739a529f125c2b4de9dd009254dc6e447b5",
    "kimodo": "kimodo-1.0.0-cp311-cp311-win_amd64.whl#sha256=0227262a06d6769f51f259e06da857870521835306205e84f583834e2e10cbef",
    "natten": "natten-0.21.0-cp311-cp311-win_amd64.whl#sha256=7c315bf3b269d3882d880d353f3496aa94f89a008c19574bf60d04630781f135",
    "o_voxel": "o_voxel-0.0.1-cp311-cp311-win_amd64.whl#sha256=e041bf41f6b5340b0491d58b754409a5521539c4749528c719d118438e4475c6",
    "py-soma-x": "py_soma_x-0.3.6-py3-none-any.whl#sha256=419d4283f1d9915aa5976a975f5c53e1887aba6e6239adf442990324f01ce32e",
}
DIFFUSERS = "https://github.com/huggingface/diffusers/archive/a83cd629b88fae29b533e7eb52909a3a669ae506.zip"
BLENDER = ("https://download.blender.org/release/Blender5.3/blender-5.3.1-windows-x64.zip",
           "7545c1e6e505297e8ba63d2cd6939daeba6c90c91946a8f6b7ef741e334b8005")


def run(*cmd, **env):
    subprocess.run([str(c) for c in cmd], check=True, stdin=subprocess.DEVNULL, stdout=sys.stderr, env={**os.environ, **env})


def venv(python):
    step("Setting up Python")
    if not PY.exists():
        run(UV, "venv", "--python", python, ENV)


def pip(*packages, python=PY, **env):
    run(UV, "pip", "install", "--python", python, *packages, UV_HTTP_TIMEOUT="600", **env)


def wheels(*names, python=PY):
    """Builds of our own, for this Python."""
    if own := os.environ.get("SUPPLYDROP_WHEELS"):
        pip("--no-index", "--no-deps", "--find-links", own, *names, python=python)
    else:
        pip("--no-deps", *(WHEELS + WHEEL_FILES[name] for name in names), python=python)


def unpack(url, target, sha256=None):
    """The one folder in a zip becomes target, which can already be an empty one in the downloads folder."""
    target = target.resolve()
    if target.exists() and any(target.iterdir()):
        return
    with tempfile.TemporaryDirectory(dir=target.parent) as work:
        archive = Path(work) / "archive.zip"
        with urllib.request.urlopen(url, timeout=60) as response, open(archive, "wb") as file:
            shutil.copyfileobj(response, file)
        if sha256:
            with open(archive, "rb") as file:
                if hashlib.file_digest(file, "sha256").hexdigest() != sha256:
                    sys.exit(f"{url} is not the file it should be")
        with zipfile.ZipFile(archive) as files:
            files.extractall(work)
        archive.unlink()
        if target.exists():
            target.rmdir()
        next(Path(work).iterdir()).rename(target)


def installed():
    """In GB, with the files that are in the downloads folder instead."""
    return sum(size(path) for path in (HOME, *(HOME / part for part in FILES[name] if is_link(HOME / part)))) / 1e9


def download(repo, *args, **env):
    """Counts what is on disk meanwhile, because several files arrive at once."""
    step("Downloading")
    # The sign-in can sit in the shared HF_HOME or in the home folder.
    tokens = [Path(home) / "token" for home in (os.environ.get("HF_HOME"), Path.home() / ".cache/huggingface") if home]
    token = next((file for file in tokens if file.exists()), None)
    with progress(lambda: f"Downloading, {installed():.1f} of about {gigabytes} GB"):
        run(UV, "tool", "run", "--from", "huggingface_hub", "hf", "download", repo, *args,
            **({"HF_TOKEN_PATH": str(token)} if token else {}), **env)


def flux_env():
    venv("3.12")
    pip("torch==2.15.0", "torchvision==0.29.2", *TORCH)
    pip("transformers==5.27.1", "accelerate==1.16.0", "sentencepiece==0.2.3", "pillow", "kernels==0.19.1", f"diffusers @ {DIFFUSERS}")


# The parts diffusers reads; both repositories also hold everything once more in one file.
FLUX_PARTS = [arg for part in ("scheduler/*", "tokenizer/*", "transformer/*", "text_encoder/*", "vae/*", "*.json", "*.md") for arg in ("--include", part)]


def flux2():
    flux_env()
    download("black-forest-labs/FLUX.2-klein-4B", *FLUX_PARTS, HF_HOME=str(HOME / "hf"))


def flux3():
    flux_env()
    download("black-forest-labs/flux-3-image-klein", *FLUX_PARTS, "--local-dir", HOME / "model")


def blender():
    """What every mesh needs after its model. Not in the folder of TRELLIS.2, because all of them use it."""
    if (MODELS / "blender").exists():
        return
    step("Downloading Blender")
    parts = HOME / "blender"
    unpack(BLENDER[0], parts, BLENDER[1])
    python = next(parts.glob("*/python/bin/python.exe"))
    run(python, "-m", "pip", "install", "xatlas")
    wheels("coacd", python=python)
    parts.rename(MODELS / "blender")


def trellis2():
    if not WINDOWS:
        sys.exit("mesh/setup.sh installs this one")
    blender()
    venv("3.11")
    pip("torch==2.8.0", "torchvision==0.23.0", "xformers==0.0.32.post2", "--index-url", "https://download.pytorch.org/whl/cu128")
    pip("imageio", "imageio-ffmpeg", "tqdm", "easydict", "opencv-python-headless", "trimesh", "transformers<5", "pandas", "zstandard",
        "kornia", "timm", "pillow", "einops", "numpy<2.3", "plyfile", "triton-windows==3.4.0.post20",
        "utils3d @ https://github.com/EasternJournalist/utils3d/archive/9a4eb15e4021b67b12c460c7057d642626897ec8.zip")
    wheels("cumesh", "flex_gemm", "o_voxel")
    # o_voxel imports nvdiffrast, whose license is non-commercial, for an exporter that is never called.
    stand_in = next((ENV / "Lib").glob("site-packages")) / "nvdiffrast"
    stand_in.mkdir(exist_ok=True)
    for file in ("__init__.py", "torch.py"):
        (stand_in / file).touch()
    unpack("https://github.com/microsoft/TRELLIS.2/archive/75fbf0183001ed9876c8dbb35de6b68552ee08bd.zip", HOME / "TRELLIS.2")
    hub = {"HF_HOME": str(HOME / "hf")}
    download("microsoft/TRELLIS.2-4B", **hub)
    download("microsoft/TRELLIS-image-large", "--include", "ckpts/ss_dec_conv3d_16l8_fp16*", **hub)
    download("ZhengPeng7/BiRefNet", **hub)
    # The same files as Meta's own page, which needs an account. TRELLIS.2 asks for them under Meta's name.
    dino = HOME / "hf/hub/models--facebook--dinov3-vitl16-pretrain-lvd1689m"
    revision = "3c276edd87d6f6e569ff0c4400e086807d0f3881"
    download("camenduru/dinov3-vitl16-pretrain-lvd1689m", "--revision", revision, "--local-dir", dino / "snapshots" / revision)
    (dino / "refs").mkdir(exist_ok=True)
    (dino / "refs/main").write_text(revision)


def hidream():
    venv("3.12")
    pip("torch==2.15.0", "torchvision==0.29.2", *TORCH)
    pip("transformers==4.57.1", "diffusers==0.39.0", "accelerate==1.16.0", "einops", "numpy", "pillow", "tqdm", "scipy")
    unpack("https://github.com/HiDream-ai/HiDream-O1-Image/archive/2c2d29ff729e48f33e41f49edfdbd81d5ac103b4.zip", HOME / "code")
    download("HiDream-ai/HiDream-O1-Image", "--local-dir", HOME / "model")


def compile_natten():
    step("Compiling, which can take half an hour")
    pip("--no-deps", "--no-build-isolation", "natten==0.21.0", CUDA_HOME=str(TRELLIS), TORCH_CUDA_ARCH_LIST="8.9", NATTEN_CUDA_ARCH="8.9", NATTEN_BUILD_PARALLEL="8",
        PATH=f"{HOME}/env/bin:{TRELLIS}/bin:{os.environ['PATH']}")


def pixal3d():
    # Borrows TRELLIS.2's environment and adds what is missing, without changing it.
    if not TRELLIS.exists():
        sys.exit("Install TRELLIS.2 first: this one uses its parts")
    venv(python_of(TRELLIS))
    packages, borrowed = (next(env.glob("[Ll]ib/**/site-packages")) for env in (ENV, TRELLIS))
    (packages / "zz_trellis.pth").write_text(f"{borrowed}\n")
    pip("--no-deps", "https://github.com/LDYang694/Storages/releases/download/20260430/utils3d-0.0.2-py3-none-any.whl",
        "moge @ https://github.com/microsoft/MoGe/archive/7ff472ddecc2f05fa2efc5396337b3e0de5f7247.zip", "setuptools", "wheel", "packaging", "ninja", "cmake")
    if WINDOWS:
        wheels("natten")
    else:
        compile_natten()
    unpack("https://github.com/TencentARC/Pixal3D/archive/f7cf38429b0bd264f1995f0f8743a88b1c728b94.zip", HOME / "code")
    download("TencentARC/Pixal3D", "--exclude", "*_mv.safetensors", "--local-dir", HOME / "model")
    for extra in ("Ruicheng/moge-vitl", "camenduru/dinov3-vitl16-pretrain-lvd1689m"):
        download(extra, HF_HOME=str(HOME / "hf"))
    run(PY, "-c", "import torch; torch.hub.load('valeoai/NAF', 'naf', pretrained=True, device='cpu', trust_repo=True)", TORCH_HOME=str(HOME / "torch"))


def kimodo():
    if not WINDOWS:
        sys.exit("motion/README.md says how to install this one")
    venv("3.11")
    pip("torch==2.11.0", "--index-url", "https://download.pytorch.org/whl/cu128")
    wheels("kimodo", "py-soma-x")
    needs = "from importlib.metadata import requires; print(*(r for name in ('kimodo', 'py-soma-x') for r in requires(name) or [] if 'extra ==' not in r), sep='\\n')"
    pip(*subprocess.check_output([PY, "-c", needs], text=True, stdin=subprocess.DEVNULL).splitlines())
    for repo in ("nvidia/Kimodo-SOMA-RP-v1.2", "McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp", "McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp-supervised"):
        download(repo, HF_HOME=str(HOME / "hf"))
    download("meta-llama/Meta-Llama-3-8B-Instruct", "--exclude", "original/*", HF_HOME=str(HOME / "hf"))


def stable_audio():
    if not WINDOWS:
        sys.exit("audio/README.md says how to install this one")
    venv("3.12")
    pip("torch==2.7.1", "torchaudio==2.7.1", "--index-url", "https://download.pytorch.org/whl/cu128")
    pip("stable-audio-3 @ https://github.com/Stability-AI/stable-audio-3/archive/4007b6f2987bcb760626c2b4ae3e3541753984e9.zip")
    pip("--no-deps", "https://github.com/kingbri1/flash-attention/releases/download/v2.8.3/flash_attn-2.8.3%2Bcu128torch2.7.0cxx11abiFALSE-cp312-cp312-win_amd64.whl#sha256=916ae4d818d2b5a02b3b25e8431251b88a01ce98d08315495dd78242d81f7182")
    download("stabilityai/stable-audio-3-medium", HF_HOME=str(HOME / "hf"))


stop_with_stdin()
marker = HOME / ".installing"
if HOME.exists() and not marker.exists():
    sys.exit(f"{HOME} already exists")
HOME.mkdir(exist_ok=True)
marker.touch()
place(name)
missing = gigabytes - installed()
free = shutil.disk_usage(folder()).free / 1e9
if free < missing + 5:
    sys.exit(f"Not enough space: it needs {missing:.0f} GB more in {folder()}, and {free:.0f} GB are free")
try:
    {"trellis2": trellis2, "flux2": flux2, "flux3": flux3, "hidream": hidream, "pixal3d": pixal3d, "kimodo": kimodo, "stable-audio": stable_audio}[name]()
except subprocess.CalledProcessError as error:
    sys.exit(error.returncode)  # the command has already said why
marker.unlink()
