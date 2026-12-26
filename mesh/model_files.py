"""Where the models' downloads are: python3 model_files.py show | move <folder> | link <folder> | doctor | uninstall <model> [--include-weights]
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


def resolve_target(to):
    windows = None if WINDOWS else re.match(r"([A-Za-z]):[\\/](.*)", to)
    path = Path(f"/mnt/{windows[1].lower()}/{windows[2]}".replace("\\", "/") if windows else to).expanduser()
    if not path.is_absolute():
        sys.exit("Enter the whole path, such as /home/me/models or D:\\models")
    return path.resolve()


def is_windows_shared_weights(target):
    """True when Linux/WSL points at weights on a Windows mount that have a Windows Python env beside them."""
    if WINDOWS:
        return False
    resolved = target.resolve()
    if not re.match(r"^/mnt/[a-z]/", str(resolved)):
        return False
    parent = resolved.parent
    return (parent / "env/Scripts").exists() or (parent / ".venv/Scripts").exists() or (parent.parent / "uv.exe").exists()


def move(to):
    to = resolve_target(to)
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


def link_folder(to):
    """Links this installation's downloads to an existing weights folder (such as Windows's D:\\data\\supplydrop\\Models)
    without copying or re-downloading. Never deletes non-empty local directories."""
    to = resolve_target(to)
    if not to.is_dir():
        sys.exit(f"Folder does not exist: {to}")
    if any(inside in (to, *to.parents) for inside in (MODELS / entry.name for entry in os.scandir(MODELS) if entry.name != "downloads")):
        sys.exit("Choose a folder that is not inside a model")
    if to != MODELS:
        link(CHOSEN, to)
    else:
        CHOSEN.unlink(missing_ok=True)
    linked, already_linked, conflicts, available = [], [], [], []
    for model, names in FILES.items():
        local_home = home(model)
        for name in names:
            target = home(model, to) / name
            if not target.exists():
                continue
            local = local_home / name
            if not local_home.exists():
                available.append({"model": model, "part": name, "target": str(target)})
                continue
            if is_link(local):
                if local.resolve() == target.resolve():
                    already_linked.append({"model": model, "part": name, "target": str(target)})
                else:
                    link(local, target)
                    linked.append({"model": model, "part": name, "target": str(target)})
            elif not local.exists():
                link(local, target)
                linked.append({"model": model, "part": name, "target": str(target)})
            else:
                conflicts.append({"model": model, "part": name, "local": str(local), "target": str(target), "bytes": size(local)})
    print(json.dumps({"folder": str(to), "linked": linked, "alreadyLinked": already_linked, "conflicts": conflicts, "available": available}))


def doctor(extra_paths=()):
    """Checks for broken model links and WSL LXSS symlinks inside Windows-mounted HF caches."""
    broken = []
    if is_link(CHOSEN) and not CHOSEN.exists():
        broken.append({"model": "downloads", "path": str(CHOSEN), "target": os.readlink(CHOSEN)})
    hf_roots = []
    for model, names in FILES.items():
        for name in names:
            path = home(model) / name
            if is_link(path) and not path.exists():
                broken.append({"model": model, "part": name, "path": str(path), "target": os.readlink(path)})
            elif name == "hf" and path.exists():
                hf_roots.append((model, path.resolve()))
    for extra in extra_paths:
        p = Path(extra).resolve()
        if p.exists():
            hf_roots.append(("extra", p))
    lxss = []
    seen = set()
    for model, root in hf_roots:
        if root in seen:
            continue
        seen.add(root)
        # Only flag symlinks on /mnt/<drive> paths (or explicitly inspected paths in tests).
        if not extra_paths and not re.match(r"^/mnt/[a-z]/", str(root)):
            continue
        hub = root / "hub" if (root / "hub").is_dir() else root
        count = 0
        for snap in hub.glob("models--*/snapshots/*"):
            if not snap.is_dir():
                continue
            for dirpath, _, filenames in os.walk(snap):
                for fn in filenames:
                    if os.path.islink(os.path.join(dirpath, fn)):
                        count += 1
        if count:
            lxss.append({"model": model, "path": str(root), "symlinks": count})
    print(json.dumps({"ok": not broken and not lxss, "brokenLinks": broken, "lxssSymlinksOnWindowsDrive": lxss}))


def uninstall_model(model, include_weights=False):
    """Removes an installed model's local folder and its owned weights (preserving shared Windows weights unless asked)."""
    if model not in FILES:
        sys.exit(f"Unknown model: {model}")
    if model == "trellis2" and (home("pixal3d") / "env").exists() and not (home("pixal3d") / ".installing").exists():
        sys.exit("Uninstall Pixal3D first: it uses TRELLIS.2's Python environment")
    local_home = home(model)
    if not local_home.exists() and not is_link(local_home):
        sys.exit(f"{model} is not installed")
    freed = 0
    kept_shared = False
    for name in FILES[model]:
        part = local_home / name
        if is_link(part):
            target = part.resolve()
            shared = is_windows_shared_weights(target)
            part.unlink()
            if target.exists() and (include_weights or not shared):
                freed += size(target)
                shutil.rmtree(target, ignore_errors=False)
                # Clean up now-empty parent folder in downloads if nothing else sits beside it.
                if target.parent != folder() and target.parent.exists() and not any(target.parent.iterdir()):
                    target.parent.rmdir()
            elif shared and target.exists():
                kept_shared = True
    if local_home.exists():
        freed += size(local_home)
        shutil.rmtree(local_home)
    print(json.dumps({"model": model, "freedBytes": freed, "keptSharedWeights": kept_shared}))


if __name__ == "__main__":
    try:
        cmd = sys.argv[1]
        if cmd == "show":
            show()
        elif cmd == "link":
            link_folder(sys.argv[2])
        elif cmd == "doctor":
            doctor(sys.argv[2:])
        elif cmd == "uninstall":
            uninstall_model(sys.argv[2], "--include-weights" in sys.argv[3:])
        else:
            stop_with_stdin(unless_held=swapping)
            move(sys.argv[2])
    except OSError as error:
        sys.exit(str(error))
