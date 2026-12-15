"""Installs one optional model in MESH_MODELS/<model>: python3 install.py flux3|hidream|pixal3d <GB on disk>
Prints "step: ..." lines, and ends with everything it started when stdin closes. Run it again to go on where it stopped:
until it has finished, the folder holds .installing. The versions are the ones each model was tried with."""
import os, shutil, signal, subprocess, sys, threading, time
from pathlib import Path

MODELS = Path(os.environ["MESH_MODELS"])
TRELLIS = MODELS / "trellis2/env"
name, gigabytes = sys.argv[1], int(sys.argv[2])
HOME = MODELS / name
PY = HOME / "env/bin/python"
# Not on the PATH of a command that Windows starts in WSL.
UV = shutil.which("uv") or str(Path.home() / ".local/bin/uv")


def step(text):
    print(f"step: {text}", flush=True)


def run(*cmd, **env):
    subprocess.run([str(c) for c in cmd], check=True, stdin=subprocess.DEVNULL, stdout=sys.stderr, env={**os.environ, **env})


def venv(python):
    step("Setting up Python")
    if not PY.exists():
        run(UV, "venv", "--python", python, HOME / "env")


def pip(*packages, **env):
    run(UV, "pip", "install", "--python", PY, *packages, UV_HTTP_TIMEOUT="600", **env)


def code(url, commit):
    folder = HOME / "code"
    run("git", "init", "-q", folder)
    run("git", "-C", folder, "fetch", "--depth", 1, url, commit)
    run("git", "-C", folder, "checkout", "-q", "FETCH_HEAD")


def size(folder):
    return sum(f.lstat().st_size for f in folder.rglob("*") if not f.is_symlink() and f.is_file())


def download(repo, *args, **env):
    """Counts what is on disk meanwhile, because several files arrive at once."""
    done = threading.Event()

    def watch():
        while not done.wait(3):
            try:
                step(f"Downloading, {size(HOME) / 1e9:.1f} of about {gigabytes} GB")
            except FileNotFoundError:
                pass  # a partial file was just finished and renamed

    step("Downloading")
    threading.Thread(target=watch, daemon=True).start()
    # The sign-in can sit in the shared HF_HOME or in the home folder.
    tokens = [Path(home) / "token" for home in (os.environ.get("HF_HOME"), Path.home() / ".cache/huggingface") if home]
    token = next((file for file in tokens if file.exists()), None)
    try:
        run(UV, "tool", "run", "--from", "huggingface_hub", "hf", "download", repo, *args,
            **({"HF_TOKEN_PATH": str(token)} if token else {}), **env)
    finally:
        done.set()


def flux3():
    venv("3.12")
    pip("torch==2.15.0", "torchvision==0.29.2", "transformers==5.27.1", "accelerate==1.16.0", "sentencepiece==0.2.3", "pillow", "kernels==0.19.1",
        "git+https://github.com/huggingface/diffusers@a83cd629b88fae29b533e7eb52909a3a669ae506")
    # The diffusers parts only; the repository also holds everything once more in one file.
    parts = [arg for part in ("transformer/*", "text_encoder/*", "vae/*", "*.json", "*.md") for arg in ("--include", part)]
    download("black-forest-labs/flux-3-image-klein", *parts, "--local-dir", HOME / "model")


def hidream():
    venv("3.12")
    pip("torch==2.15.0", "torchvision==0.29.2", "transformers==4.57.1", "diffusers==0.39.0", "accelerate==1.16.0", "einops", "numpy", "pillow", "tqdm", "scipy")
    code("https://github.com/HiDream-ai/HiDream-O1-Image", "2c2d29ff729e48f33e41f49edfdbd81d5ac103b4")
    download("HiDream-ai/HiDream-O1-Image", "--local-dir", HOME / "model")


def pixal3d():
    # Borrows TRELLIS.2's environment and adds what is missing, without changing it.
    venv(TRELLIS / "bin/python")
    next((HOME / "env/lib").glob("python3*/site-packages")).joinpath("zz_trellis.pth").write_text(f"{TRELLIS}/lib/python3.10/site-packages\n")
    pip("--no-deps", "https://github.com/LDYang694/Storages/releases/download/20260430/utils3d-0.0.2-py3-none-any.whl",
        "git+https://github.com/microsoft/MoGe.git@7ff472ddecc2f05fa2efc5396337b3e0de5f7247", "setuptools", "wheel", "packaging", "ninja", "cmake")
    step("Compiling, which can take half an hour")
    pip("--no-deps", "--no-build-isolation", "natten==0.21.0", CUDA_HOME=str(TRELLIS), TORCH_CUDA_ARCH_LIST="8.9", NATTEN_CUDA_ARCH="8.9", NATTEN_BUILD_PARALLEL="8",
        PATH=f"{HOME}/env/bin:{TRELLIS}/bin:{os.environ['PATH']}")
    code("https://github.com/TencentARC/Pixal3D", "f7cf38429b0bd264f1995f0f8743a88b1c728b94")
    download("TencentARC/Pixal3D", "--exclude", "*_mv.safetensors", "--local-dir", HOME / "model")
    for extra in ("Ruicheng/moge-vitl", "camenduru/dinov3-vitl16-pretrain-lvd1689m"):
        download(extra, HF_HOME=str(HOME / "hf"))
    run(PY, "-c", "import torch; torch.hub.load('valeoai/NAF', 'naf', pretrained=True, device='cpu', trust_repo=True)", TORCH_HOME=str(HOME / "torch"))


def stop_with_stdin():
    sys.stdin.read()
    os.killpg(os.getpgrp(), signal.SIGTERM)


if os.getpgrp() != os.getpid():
    os.setpgrp()
threading.Thread(target=stop_with_stdin, daemon=True).start()
marker = HOME / ".installing"
if HOME.exists() and not marker.exists():
    sys.exit(f"{HOME} already exists")
HOME.mkdir(exist_ok=True)
marker.touch()
missing = gigabytes - size(HOME) / 1e9
free = shutil.disk_usage(HOME).free / 1e9
if free < missing + 5:
    sys.exit(f"Not enough space: it needs {missing:.0f} GB more in {MODELS}, and {free:.0f} GB are free")
try:
    {"flux3": flux3, "hidream": hidream, "pixal3d": pixal3d}[name]()
except subprocess.CalledProcessError as error:
    sys.exit(error.returncode)  # the command has already said why
marker.unlink()
