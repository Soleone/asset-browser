"""Where the models' downloads are: python3 model_files.py show | pick | move <folder>
Each is at MESH_MODELS/<model>/<name>, itself or as a link into the chosen folder, which MESH_MODELS/downloads links to.
Python environments stay in MESH_MODELS, because they only work where they were made. show prints JSON. move prints
"step: ..." lines and ends when stdin closes; every model works all along, and running it again goes on from there."""
import json, os, re, shutil, subprocess, sys, threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path

from processes import WINDOWS, stop_with_stdin

MODELS = Path(os.environ["MESH_MODELS"]).resolve()
FILES = {"trellis2": ["hf"], "flux2": ["hf"], "flux3": ["model"], "hidream": ["model", "code"], "pixal3d": ["model", "hf", "torch", "code"], "kimodo": ["hf"], "stable-audio": ["hf"]}
CHOSEN = MODELS / "downloads"
# Held while a model's files change places, so that stopping waits until it is whole again.
swapping = threading.Lock()


def home(model, folder=MODELS):
    return folder / ("image" if model == "flux2" else model)


def is_link(path):
    return path.is_symlink() or WINDOWS and path.is_junction()


def step(text):
    print(f"step: {text}", flush=True)


@contextmanager
def progress(text):
    """Shows text() every few seconds meanwhile."""
    done = threading.Event()

    def watch():
        while not done.wait(3):
            try:
                step(text())
            except FileNotFoundError:
                pass  # a partial file was just finished and renamed

    threading.Thread(target=watch, daemon=True).start()
    try:
        yield
    finally:
        done.set()


def folder():
    return CHOSEN.resolve() if is_link(CHOSEN) else MODELS


def size(path):
    # scandir asks once per file. A Windows drive is slow to answer, so several folders are read at once.
    def read(folder):
        with os.scandir(folder) as entries:
            entries = [entry for entry in entries if not entry.is_symlink()]
        return [entry.path for entry in entries if entry.is_dir()], sum(entry.stat().st_size for entry in entries if entry.is_file())

    total, folders = 0, [path.resolve()]
    with ThreadPoolExecutor(16) as pool:
        while folders:
            found = list(pool.map(read, folders))
            folders = [inner for inners, _ in found for inner in inners]
            total += sum(bytes for _, bytes in found)
    return total


def link(path, target):
    """Replaces a link, in one go on Linux."""
    if WINDOWS:
        # Links need an administrator there, junctions don't.
        import _winapi
        if is_link(path):
            path.unlink()
        _winapi.CreateJunction(str(target), str(path))
        return
    fresh = path.with_name(f".{path.name}.link")
    fresh.unlink(missing_ok=True)
    fresh.symlink_to(target)
    fresh.replace(path)


def place(model):
    """Makes room in the chosen folder for a model about to be downloaded."""
    for name in FILES[model]:
        path = home(model) / name
        if folder() != MODELS and not path.exists():
            target = home(model, folder()) / name
            target.mkdir(parents=True, exist_ok=True)
            link(path, target)


def downloads():
    return [(model, home(model) / name) for model, names in FILES.items() for name in names if (home(model) / name).exists()]


def show():
    models = {}
    for model, path in downloads():
        entry = models.setdefault(model, {"bytes": 0, "elsewhere": False})
        entry["bytes"] += size(path)
        entry["elsewhere"] |= path.resolve() != home(model, folder()) / path.name
    print(json.dumps({"folder": str(folder()), "free": shutil.disk_usage(folder()).free, "models": models}))


def pick():
    # In WSL it is the Windows one too.
    if shutil.which("powershell.exe"):
        script = r"""
        $ErrorActionPreference = 'Stop'
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        Add-Type -AssemblyName System.Windows.Forms
        $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
        $dialog.Description = 'Choose where to keep downloaded models'
        if ($dialog.ShowDialog() -eq 'OK') { $dialog.SelectedPath }
        """
        selected = subprocess.check_output(["powershell.exe", "-NoProfile", "-STA", "-Command", script], text=True).rstrip("\r\n")
        if selected and WINDOWS:
            return selected
        if selected:
            return subprocess.check_output(["wslpath", "-u", selected], text=True).rstrip("\n")
    else:
        result = subprocess.run(["zenity", "--file-selection", "--directory", "--filename", f"{folder()}/"], stdout=subprocess.PIPE, text=True)
        if result.returncode != 1:  # Cancel
            result.check_returncode()
            return result.stdout.rstrip("\n")


def copy(source, target):
    """Skips what an earlier try already copied."""
    target.mkdir(parents=True, exist_ok=True)
    for entry in os.scandir(source):
        to = target / entry.name
        if entry.is_symlink():
            if not to.is_symlink():
                to.symlink_to(os.readlink(entry.path))
        elif entry.is_dir():
            copy(entry.path, to)
        elif not to.exists() or to.stat().st_size != entry.stat().st_size:
            shutil.copyfile(entry.path, to)


def move(to):
    windows = None if WINDOWS else re.match(r"([A-Za-z]):[\\/](.*)", to)
    to = Path(f"/mnt/{windows[1].lower()}/{windows[2]}".replace("\\", "/") if windows else to).expanduser()
    if not to.is_absolute():
        sys.exit("Enter the whole path, such as /home/me/models or D:\\models")
    to = to.resolve()
    moves = [(path, path.resolve(), home(model, to) / path.name) for model, path in downloads()]
    moves = [(path, source, target) for path, source, target in moves if source != target]
    if any(inside in (to, *to.parents) for inside in (*(source for _, source, _ in moves), *(MODELS / entry.name for entry in os.scandir(MODELS)))):
        sys.exit("Choose a folder that is not inside a model")
    for _, _, target in moves:
        if target.exists() and not is_link(target):
            sys.exit(f"{target} already exists")
    to.mkdir(parents=True, exist_ok=True)
    copied = [(source, target.with_name(f".{target.name}.moving")) for _, source, target in moves if source.stat().st_dev != to.stat().st_dev]
    total = sum(size(source) for source, _ in copied)
    missing = total - sum(size(part) for _, part in copied if part.exists())
    free = shutil.disk_usage(to).free
    if free < missing + 1e9:
        sys.exit(f"Not enough space: {missing / 1e9:.0f} GB have to move to {to}, and {free / 1e9:.0f} GB are free")
    if to != MODELS:
        link(CHOSEN, to)
    else:
        CHOSEN.unlink(missing_ok=True)
    before = 0
    for path, source, target in moves:
        target.parent.mkdir(parents=True, exist_ok=True)
        part = dict(copied).get(source)
        if part:
            with progress(lambda: f"Moving, {(before + size(part)) / 1e9:.1f} of {total / 1e9:.1f} GB"):
                copy(source, part)
            if size(part) != size(source):
                sys.exit(f"{source} changed while it was copied. Try again")
            before += size(part)
        with swapping:
            if target == path:
                path.unlink()
            elif part and source == path:
                source = path.rename(path.with_name(f".{path.name}.old"))
            (part or source).rename(target)
            if target != path:
                link(path, target)
            if part:
                shutil.rmtree(source)


if __name__ == "__main__":
    try:
        if sys.argv[1] == "show":
            show()
        elif sys.argv[1] == "pick":
            try:
                print(json.dumps({"folder": pick()}))
            except (OSError, subprocess.CalledProcessError):
                sys.exit("Could not open the folder picker. Enter a path instead.")
        else:
            stop_with_stdin(unless_held=swapping)
            move(sys.argv[2])
    except OSError as error:
        sys.exit(str(error))
