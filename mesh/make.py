"""Text to game-ready FBX: reference images, then mesh, cleanup and (characters) a rig on the UE mannequin, or
(creatures) a rig of their own with its animations.

usage: python3 make.py images <kind> <out> <prompt> [--model flux2] [--takes 4] [--seed 0] [--skin-of m]
       python3 make.py cutout <image> <out.png> [--skin-of m]
       python3 make.py mesh <kind> <cutout> <out stem> --seed n [--model trellis2] [--quality standard] [--triangles n]
                                     [--back cutout] [--skin-of m] [--build naga|character [--heads]]
       python3 make.py finish <kind> <out> <mesh stem> <image> <cutout> [--size m] [--triangles n]
                                     [--glow strength [--glow-colors #40e0d0 ...]] [--underside "plain planks"] [--match]
                                     [--pivot stands|hangs|wall|door|lid] [--build wolf]
       python3 make.py motion <out> <manny.glb> --prompt <text> [--duration 4] [--takes 3] [--loop] --seed n
       python3 make.py serve
kind is prop, character or creature. Props and creatures need --size, the real length of their longest side in meters.
build only makes props and characters. Needs MESH_MODELS (the folder setup.sh fills) and HF_HOME. Each stage runs in its own
Python env, so this file needs only the standard library. Progress goes to stdout as "step: ..." lines and each result
as one JSON line, with the open edges of the mesh and, for characters, its pose and reference checks.
serve keeps the last model loaded between jobs, one at a time: it takes the arguments of one command per stdin line, as a
JSON array, and ends each with a JSON line holding "end" (null, or the error). ["load", <name>] only loads a model. "model:
loading <name>", "model: ready <name>" and "model: off" lines follow its state, "memory: <GB>" what it holds on the GPU.
Closing stdin stops everything, even mid-job.
motion writes takes of an animation for UE5 Manny, whose mesh it needs, with the scripts in ../motion. Each take's result
comes as soon as it is on Manny, in any order. "phase: generate" and "phase: fit" lines mark when those parts start, and
"phase: image <n>" when images begins its next picture.
--skin-of takes the retained inputs of a finished asset: images paints over its picture, cutout keeps its outline and
mesh keeps its shape, with new colors and materials.
--back shows TRELLIS.2 the same thing from behind too.
"""
import argparse, json, os, queue, re, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext
from pathlib import Path

from master import retain, restore
from processes import WINDOWS, python_of, stop_with_stdin

HERE = Path(__file__).parent
if "HF_HOME" not in os.environ or "MESH_MODELS" not in os.environ:
    sys.exit("Set MESH_MODELS and HF_HOME (see mesh/README.md); without HF_HOME every model downloads again")
MODELS = Path(os.environ["MESH_MODELS"])
# Models beside the first two are folders with env, model and code; see README.md.
IMAGE_PY = {"flux2": python_of(MODELS / "image/.venv"), "flux3": python_of(MODELS / "flux3/env"),
            "hidream": python_of(MODELS / "hidream/env")}
TRELLIS = MODELS / "trellis2"
PIXAL = MODELS / "pixal3d"
BLENDER = MODELS / ("blender/blender.exe" if WINDOWS else "blender")
# FlashAttention has no build for Windows.
ATTENTION = "xformers" if WINDOWS else "flash_attn"
# setup.sh renders the mannequin's A-pose: characters are drawn over it and rigged on its skeleton.
POSE = MODELS / "mannequin/pose-open.png"
MANNEQUIN = MODELS / "mannequin/SKM_Manny_Simple.fbx"
MESH_MODELS = ("trellis2", "pixal3d")
# Creatures are drawn over a grey model, so every one stands the way its rig expects.
POSES = {"character": POSE, "legs": HERE / "creature/pose-legs.png",
         # Over a raised tail FLUX draws the hanging one these are known for as a second one.
         **dict.fromkeys(("wolf", "lion", "horse"), HERE / "creature/pose-hanging.png"),
         **dict.fromkeys(("bear", "bull", "boar", "badger"), HERE / "creature/pose-heavy.png"),
         "lizard": HERE / "creature/pose-lizard.png", "snake": HERE / "creature/pose-snake.png",
         "spider": HERE / "creature/pose-spider.png", "ant": HERE / "creature/pose-ant.png",
         "scorpion": HERE / "creature/pose-scorpion.png", "crab": HERE / "creature/pose-crab.png",
         "beetle": HERE / "creature/pose-beetle.png", "wasp": HERE / "creature/pose-wasp.png",
         "dragonfly": HERE / "creature/pose-dragonfly.png", "moth": HERE / "creature/pose-moth.png",
         "bird": HERE / "creature/pose-bird.png",
         "bat": HERE / "creature/pose-bat.png", "wyvern": HERE / "creature/pose-wyvern.png",
         "griffin": HERE / "creature/pose-griffin.png", "pegasus": HERE / "creature/pose-pegasus.png",
         "dragon": HERE / "creature/pose-dragon.png", "raptor": HERE / "creature/pose-raptor.png",
         "rex": HERE / "creature/pose-rex.png", "ostrich": HERE / "creature/pose-ostrich.png",
         "triceratops": HERE / "creature/pose-triceratops.png", "stegosaurus": HERE / "creature/pose-stegosaurus.png",
         "sauropod": HERE / "creature/pose-sauropod.png", "hydra": HERE / "creature/pose-hydra.png",
         "centaur": HERE / "creature/pose-centaur.png", "naga": HERE / "creature/pose-naga.png",
         "arachne": HERE / "creature/pose-arachne.png"}
# What an animal is built like: its legs and tail as shares of the ones in that picture, how many degrees the tail
# hangs, and its teeth.
BUILDS = {
    "wolf": (0.95, 1, 45, "fangs", "paws"),
    "lion": (0.88, 1, 45, "fangs", "paws"),
    "bear": (1, 0.22, 20, "fangs", "paws"),
    "horse": (1, 0.9, 40, "flat", "hooves"),
    "deer": (1, 0.3, 20, "flat", "hooves"),
    "bull": (1, 0.8, 60, "flat", "hooves"),
    "boar": (0.95, 0.55, 20, "flat", "hooves"),
    "badger": (0.8, 0.35, 20, "fangs", "paws"),
    "rat": (0.72, 1.25, 25, "fangs", "paws"),
    "griffin": (0.88, 1, 45, "beak", "paws"),
    "pegasus": (1, 0.9, 40, "flat", "hooves"),
    "dragon": (0.88, 1, 45, "fangs", "paws"),
    "triceratops": (1, 1, 0, "beak", "hooves"),
    "stegosaurus": (1, 1, 0, "flat", "hooves"),
    "sauropod": (1, 1, 0, "flat", "hooves"),
    "hydra": (1, 1, 0, "fangs", "paws"),
    "centaur": (1, 1, 0, None, "hooves"),
}
# These have moves of their own.
OWN_MOVES = ("triceratops", "stegosaurus", "sauropod", "hydra", "centaur")
# Four-legged animals that can fly, and what their wings are made of.
WINGS = {"griffin": "feathers", "pegasus": "feathers", "dragon": "skin"}
# What stands on two legs beside its wings, and its teeth.
FLYERS = {"bird": "beak", "bat": "fangs", "wyvern": "fangs"}
# What runs on two legs, and its teeth.
RUNNERS = {"raptor": "snout", "rex": "snout", "ostrich": "beak"}
REPTILES = ("lizard", "snake")
# A human upper body where the head of an animal would be.
HALF_HUMAN = ("centaur", "naga", "arachne")
# Where their head and neck are in every picture, since all are drawn over the same pose: left, top and size as
# shares of its width. The head is then built once more from a close-up of that.
CLOSE_UPS = {"character": (.4, .015, .2), "centaur": (.414, .045, .19), "naga": (.255, .18, .195), "arachne": (.397, .045, .2)}
# Where the face is in the close-up, the same way.
FACES = {"character": (.3, .215, .4), "centaur": (.17, .25, .56), "naga": (.2, .04, .58), "arachne": (.2, .35, .62)}
# Saying more changes who it is: told to keep hair and beard, a witch got a beard.
CLOSE_UP = ("Sharpen this blurry picture and add fine detail. Change nothing else: the same head, the same face, the same mouth "
            "line, the same colors, the same camera angle. Soft even light, no shiny highlights. Plain light grey background, "
            "nothing behind the shoulders.")
# Loose strands melt into a flap on the game mesh. Asked for after the rest, more of them appear, and a naga told about
# hair grows some.
TIDY = "Remove every loose strand of hair beside the face, at the ears and at the neck, so that the ears and the neck are bare. "
BUGS = ("spider", "scorpion", "crab", "ant", "beetle", "wasp", "dragonfly", "moth")
HUMAN_ASSEMBLIES = ("freeform", "metahuman-garment")


def metahuman_base_paths():
    root = Path(os.environ.get("METAHUMAN_BASE", MODELS / "metahuman"))
    head = root / "head.fbx" if (root / "head.fbx").exists() else next(iter(sorted(root.glob("*_Head.fbx"))), None)
    body = root / "body.fbx" if (root / "body.fbx").exists() else next(iter(sorted(root.glob("*_Body.fbx"))), None)
    if not head or not body:
        raise ValueError(
            f"MetaHuman base FBX files not found in {root}. Export clean Head and Body FBX (head.fbx and body.fbx) "
            "or set METAHUMAN_BASE."
        )
    return head, body

# Props keep thin walls solid on a coarse grid and need few triangles. Fingers and toes fuse on it however many triangles
# there are, so characters and creatures get a fine one. Characters also need 30k triangles and 4K textures for faces to
# survive up close, and are this tall unless --size says otherwise.
KINDS = {
    "prop": {"tris": 5000, "max_tris": 75000, "low_resolution": 192, "texture": 2048},
    "character": {"tris": 30000, "max_tris": 120000, "low_resolution": 512, "texture": 4096, "height": 1.8},
    "creature": {"tris": 20000, "max_tris": 120000, "low_resolution": 512, "texture": 2048},
}
# A prop with enough triangles to show it is rebuilt finer, which keeps carved grooves and straps clean up close.
FINE_PROP = {"tris": 20000, "low_resolution": 384}
# What TRELLIS spends on the surface every later step copies. Most of the time goes here, not into triangles.
QUALITIES = {
    "draft": "512",
    "standard": "1024_cascade",
}


class ModelStopped(Exception):
    pass


def _offline_guard(hf_path):
    """Avoid letting Linux/WSL huggingface_hub write LXSS symlinks into a Windows-owned /mnt/ cache."""
    if not WINDOWS and re.match(r"^/mnt/[a-z]/", str(Path(hf_path).resolve())):
        return {"HF_HUB_OFFLINE": "1"}
    return {}


def trellis_env():
    # WSL reads its own disk several times faster than a Windows drive, where HF_HOME usually is.
    weights = TRELLIS / "hf" if (TRELLIS / "hf").exists() else Path(os.environ["HF_HOME"])
    return {**os.environ, **_offline_guard(weights), "PYTHONPATH": str(TRELLIS / "TRELLIS.2"), "HF_HOME": str(weights),
            "ATTN_BACKEND": ATTENTION}


def own_files(model):
    """For a model installed with its files in its own folder instead of the shared HF_HOME."""
    own = MODELS / model / "hf"
    if own.exists():
        return {**os.environ, **_offline_guard(own), "HF_HOME": str(own)}
    shared = os.environ.get("HF_HOME")
    if shared:
        guard = _offline_guard(shared)
        if guard:
            return {**os.environ, **guard}
    return None


def pixal_env():
    return {**os.environ, "PYTHONPATH": str(PIXAL / "code"), "HF_HOME": str(PIXAL / "hf"),
            "TORCH_HOME": str(PIXAL / "torch"), "ATTN_BACKEND": ATTENTION, "HF_HUB_OFFLINE": "1"}


def free_gigabytes():
    """Of video memory, or None where nvidia-smi can't say."""
    try:
        answer = subprocess.run(["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, check=True).stdout
        return int(answer.split()[0]) // 1024
    except (OSError, subprocess.CalledProcessError, ValueError, IndexError):
        return None


class LoadedModel:
    """A model in its own process, started on first use and kept for later jobs. After a crash the next request starts a
    new one. Asking for another model ends the first, and with it the one kept beside it."""

    def __init__(self, announce=print, beside=None):
        self.worker = None
        self.name = None
        self.free = None
        self.announce = announce
        self.beside = beside

    def load(self, name):
        if self.worker and self.name == name:
            return
        self.close()
        kind, command, env = worker_of(name)
        step(f"Loading the {kind} model")
        self.announce(f"model: loading {name}", flush=True)
        self.name = name
        self.free = free_gigabytes()
        self.worker = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
        self.answer()
        self.announce(f"model: ready {name}", flush=True)

    def close(self):
        if self.beside:
            self.beside.close()
        if not self.worker:
            return
        self.worker.stdin.close()
        self.worker.wait()
        self.ended()

    def ended(self):
        self.worker = self.name = None
        self.announce("model: off", flush=True)

    def answer(self, on_line=sys.stderr.write):
        """Waits for the JSON line that ends a request. What comes before it goes to on_line."""
        for line in self.worker.stdout:
            if line.startswith("{"):
                self.announce(f"memory: {json.loads(line).get('gb', 0)}", flush=True)
                return
            on_line(line)
        kind, _, _ = worker_of(self.name)
        self.worker.wait()
        self.ended()
        free = f". {self.free} GB of video memory were free when it started" if self.free is not None else ""
        raise ModelStopped(f"The {kind} model stopped, usually because the GPU ran out of memory{free}")

    def ask(self, name, on_line=sys.stderr.write, **request):
        """A model that stops gets one more try with a fresh start, since what filled the GPU is often gone by then. The
        second try makes everything again, so on_line can hear of the same result twice."""
        try:
            self.request(name, on_line, request)
        except ModelStopped as problem:
            print(f"{problem}. Trying once more", file=sys.stderr, flush=True)
            if self.beside:
                self.beside.close()
            self.request(name, on_line, request)

    def request(self, name, on_line, request):
        self.load(name)
        print(json.dumps(request, default=str), file=self.worker.stdin, flush=True)
        self.answer(on_line)


def worker_of(name):
    """What a model makes, and the command and environment that run it."""
    if name in IMAGE_PY:
        return "image", [IMAGE_PY[name], HERE / "image.py", name, MODELS / name / "model"], own_files("image") if name == "flux2" else None
    if name == "kimodo":
        return "motion", [python_of(MODELS / "kimodo/.venv"), HERE.parent / "motion/generate.py"], own_files("kimodo")
    if name == "pixal3d":
        return "mesh", [python_of(PIXAL / "env"), HERE / "mesh_trellis.py", "pixal3d"], pixal_env()
    return "mesh", [python_of(TRELLIS / "env"), HERE / "mesh_trellis.py"], trellis_env()


loaded = LoadedModel(beside=LoadedModel(announce=lambda *_, **__: None))


def step(text):
    print(f"step: {text}", flush=True)


def relay(line):
    sys.stdout.write(line)
    sys.stdout.flush()


def run(*cmd):
    # Stage output goes to stderr so stdout stays steps and results.
    subprocess.run([str(c) for c in cmd], check=True, stdin=subprocess.DEVNULL, stdout=sys.stderr)


def blender(script, *args):
    run(BLENDER, "-b", "--python-exit-code", 1, "--python", HERE / script, "--", *args)


@contextmanager
def original(master, *names):
    """Files of the asset a skin is made for, as paths."""
    with tempfile.TemporaryDirectory() as folder:
        restore(master, Path(folder))
        yield [Path(folder) / name for name in names]


def draw(model, **request):
    """Draws with a kept model. FLUX.2 klein stays beside a mesh model, both waiting in system memory: swapping them for
    every asset would load both each time."""
    painter = loaded.beside if model == "flux2" and loaded.name in MESH_MODELS else loaded
    painter.ask(model, **request)


def free_gpu():
    """Ends a large painter, which leaves the GPU too full for cutting out, baking and simplifying."""
    if loaded.name in ("flux3", "hidream"):
        loaded.close()


def images(kind, out, prompt, model, takes, seed, skin_of, over, examples, animal):
    name = re.sub(r"[^a-z0-9]+", "-", prompt.lower())[:40].strip("-") or "asset"
    figure = (animal if animal in POSES else "legs") if kind == "creature" else kind
    with original(skin_of, "reference.png") if skin_of else nullcontext([over or POSES.get(figure)]) as [pose]:
        drawn = set()

        def on_line(line):
            if not line.startswith("drawn: "):
                relay(line)
            elif line not in drawn:
                drawn.add(line)
                relay(json.dumps({"image": line.removeprefix("drawn: ").strip()}) + "\n")

        draw(model, on_line=on_line, out=out, prompts={name: prompt}, seeds=list(range(seed, seed + takes)), pose=pose, examples=examples)


def cut_out(image, out, skin_of):
    free_gpu()
    step("Cutting out the reference")
    out.parent.mkdir(parents=True, exist_ok=True)
    with original(skin_of, "winner.png") if skin_of else nullcontext([]) as outline:
        subprocess.run([python_of(TRELLIS / "env"), HERE / "cutout.py", image, out, *outline], check=True,
                       stdin=subprocess.DEVNULL, stdout=sys.stderr, env=trellis_env())


def build_skin(cutout, stem, seed, master):
    loaded.load("trellis2")
    step("Painting the mesh")
    with original(master, "mesh") as [mesh]:
        loaded.ask("trellis2", skin_of=mesh / "winner.ply", image=cutout, out=stem, seed=seed)
        for low in mesh.glob("winner_*.ply"):
            shutil.copyfile(low, stem.with_name(low.name.replace("winner", stem.name)))
        notes_file = stem.with_name(f"{stem.name}.json")
        grids = json.loads((mesh / "winner.json").read_text()).get("grids", {})
        notes_file.write_text(json.dumps({**json.loads(notes_file.read_text()), "grids": grids}, indent=2))


def rebuild_grid(kind, triangles, build=None):
    if build in HALF_HUMAN:  # a face needs what a character's does
        return KINDS["character"]["low_resolution"]
    fine = kind == "prop" and triangles >= FINE_PROP["tris"]
    return (FINE_PROP if fine else KINDS[kind])["low_resolution"]


def build_mesh(kind, cutout, stem, model, quality, seed, triangles, back, animal):
    triangles = triangles or KINDS[kind]["tris"]
    check_triangles(kind, triangles)
    pipeline_type = QUALITIES[quality]
    if model == "pixal3d" and pipeline_type not in ("1024_cascade", "1536_cascade"):
        raise ValueError(f"Pixal3D does not support {quality} quality ({pipeline_type}); use standard")
    loaded.load(model)
    step("Building the mesh")
    loaded.ask(model, image=cutout, back=back, out=stem, seed=seed, type=pipeline_type, lows=[triangles],
               low_resolution=rebuild_grid(kind, triangles, animal), kind=kind)
    tell_mesh(stem, triangles)


def tell_mesh(stem, triangles):
    notes = json.loads(stem.with_name(f"{stem.name}.json").read_text())
    print(json.dumps({"open_edges": notes["open_edges"][str(triangles)], **({"head": notes["head"]} if "head" in notes else {})}), flush=True)


def heads_of(stem):
    """Where the heads built for a mesh stay, with the body as it was before it got one."""
    return stem.with_name(f"{stem.name}-heads")


def copy_mesh(source, target):
    for part in (".ply", ".material.npy", ".grid.npz", ".json"):
        shutil.copyfile(source.with_name(source.name + part), target.with_name(target.name + part))


def change_head(kind, cutout, stem, triangles, build, head_of, head):
    triangles = triangles or KINDS[kind]["tris"]
    check_triangles(kind, triangles)
    loaded.load("trellis2")
    step("Putting on another head")
    kept = heads_of(head_of)
    copy_mesh(kept / "body", stem)
    with tempfile.TemporaryDirectory() as folder:
        loaded.ask("trellis2", head_of=stem, image=cutout, kept=kept, head=head, out=Path(folder) / "head", lows=[triangles],
                   low_resolution=rebuild_grid(kind, triangles, build), kind=kind)
    if "head" not in json.loads(stem.with_name(f"{stem.name}.json").read_text()):
        raise ValueError("That head doesn't fit the body. Choose another one.")
    tell_mesh(stem, triangles)


def touch_up(stem, out, mode, marks):
    free_gpu()
    step({"remove": "Removing the marked spots", "smooth": "Smoothing the marked spots"}[mode])
    made = subprocess.run([str(part) for part in (python_of(TRELLIS / "env"), HERE / "touch_up.py", f"{stem}.ply", f"{out}.ply", mode, marks)],
                          stdin=subprocess.DEVNULL, stdout=sys.stderr, stderr=subprocess.PIPE, text=True)
    if made.returncode:
        raise ValueError(made.stderr.strip().rsplit("\n", 1)[-1])


def build_heads(kind, cutout, stem, seed, triangles, build):
    triangles = triangles or KINDS[kind]["tris"]
    step("Drawing its head up close")
    kept = heads_of(stem)
    kept.mkdir()
    copy_mesh(stem, kept / "body")
    with tempfile.TemporaryDirectory() as folder:
        folder = Path(folder)
        run(python_of(TRELLIS / "env"), HERE / "creature/portrait.py", cutout, folder / "crop.png", *CLOSE_UPS[build])
        seeds = list(range(seed, seed + (4 if kind == "character" else 1)))
        draw("flux2", out=folder, seeds=seeds, pose=folder / "crop.png", prompts={"close": (TIDY if build in ("centaur", "arachne") else "") + CLOSE_UP})
        drawings = [folder / f"close-{one}.png" for one in seeds]
        if kind == "character":
            tool = [python_of(TRELLIS / "env"), HERE / "character_head.py"]
            # Now and then one is another person.
            pick = subprocess.run([*tool, "closest", folder / "crop.png", *drawings], check=True, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.PIPE, text=True).stdout
            run(*tool, "glow", folder / "crop.png", drawings[int(pick)])
            cut_out(drawings[int(pick)], kept / "picture.png", None)
            run(*tool, "tints", folder / "crop.png", kept / "picture.png", kept / "tints.png")
        else:
            cut_out(drawings[0], kept / "picture.png", None)
        loaded.load("trellis2")
        step("Building its head several times")
        loaded.ask("trellis2", head_of=stem, image=cutout, kept=kept, face=FACES[build],
                   out=folder / "head", seed=seed, lows=[triangles], low_resolution=rebuild_grid(kind, triangles, build), kind=kind)
    tell_mesh(stem, triangles)


def paint_underside(mesh, look):
    step("Painting the underside")
    folder = mesh.parent / "underside"
    folder.mkdir()
    tool = [python_of(TRELLIS / "env"), HERE / "underside.py"]
    run(*tool, "view", mesh, folder / "view.png")
    draw("flux2", out=folder, seeds=[0], pose=folder / "view.png", prompts={"painted": (
        f"Repaint this object as {look}, sharp and detailed. Keep its exact outline, position and size, seen from straight "
        "above. Flat even lighting, plain light grey background.")})
    run(*tool, "paint", mesh, folder / "painted-0.png")


def finish_mesh(kind, out, stem, image, cutout, size, triangles, glow, underside, assembly, match, pivot, animal, heads):
    if assembly != "freeform" and kind != "character":
        raise ValueError("MetaHuman assembly only applies to characters")
    if (kind == "creature") != bool(animal):
        raise ValueError("Creatures need --build, and only they have one")
    settings = dict(KINDS[kind], tris=triangles or KINDS[kind]["tris"], occlusion=True, glow=glow, assembly=assembly,
                    match=match, pivot=pivot, build=animal, heads=heads, size=size)
    check_triangles(kind, settings["tris"])
    measure = real_size(kind, size)
    free_gpu()
    notes_file = stem.with_name(f"{stem.name}.json")
    notes = json.loads(notes_file.read_text())
    if stem.with_name(f"{stem.name}_{settings['tris']}.ply").exists():
        settings["low_resolution"] = notes.get("grids", {}).get(str(settings["tris"]), settings["low_resolution"])
    else:
        step("Simplifying the mesh")
        settings["low_resolution"] = rebuild_grid(kind, settings["tris"], animal)
        run(python_of(TRELLIS / "env"), HERE / "simplify.py", stem.with_name(f"{stem.name}.ply"), settings["tris"],
            settings["low_resolution"], kind)
        notes.setdefault("grids", {})[str(settings["tris"])] = settings["low_resolution"]
        notes_file.write_text(json.dumps(notes, indent=2))
    # clean and deliver expect the mesh inside their output folder. The short name keeps its textures' paths within the
    # 259 characters Windows allows.
    inputs = out / "mesh"
    inputs.mkdir(parents=True)
    for file in stem.parent.glob(f"{stem.name}[._]*"):
        if file.suffix != ".glb":
            shutil.copyfile(file, inputs / f"winner{file.name.removeprefix(stem.name)}")
    if underside:
        paint_underside(inputs / "winner.ply", underside)
    take = clean(kind, out, "winner", cutout, measure, settings)
    result = deliver(kind, out, "winner", take, cutout, settings, "grid")
    result["master"] = str(out / "winner.master")
    result["delivery"]["underside"] = underside
    settings["glow"] = result["delivery"]["glow"]
    retain(out / "winner.master", inputs / "winner.ply", image, cutout, kind, settings,
           take["height"], json.loads((inputs / "winner.json").read_text()))
    shutil.rmtree(inputs)
    finish(out, "result", result)


def real_size(kind, size):
    if kind == "character":
        return ("--height", size or KINDS[kind]["height"])
    if not size:
        raise ValueError(f"A {kind} needs --size, the length of its longest side in meters")
    return ("--size", size)


def check_triangles(kind, triangles):
    least, most = KINDS[kind]["tris"], KINDS[kind]["max_tris"]
    if not least <= triangles <= most:
        raise ValueError(f"Choose {least} to {most} triangles")


def replay(kind, out, archive, target, route):
    check_triangles(kind, target)
    free_gpu()
    step("Checking retained inputs")
    recipe = restore(archive, out)
    if recipe["kind"] != kind:
        raise ValueError("Incompatible master recipe")
    first = target == recipe["triangles"]
    grid = 0 if route != "grid" else recipe["grid"] if first else rebuild_grid(kind, target)
    if not first or not grid:
        step("Simplifying the winning surface")
        run(python_of(TRELLIS / "env"), HERE / "simplify.py", out / "mesh/winner.ply", target, grid, kind)
    settings = {"tris": target, "low_resolution": grid, "texture": recipe["texture"],
                "occlusion": recipe.get("occlusion"), "glow": recipe.get("glow"),
                "assembly": recipe.get("assembly", "freeform"), "match": recipe.get("match"),
                "pivot": recipe.get("pivot", "stands"), "build": recipe.get("build"), "heads": recipe.get("heads", 1), "size": recipe.get("size")}
    cutout = out / "winner.png"
    take = clean(kind, out, "winner", cutout, ("--height", recipe["height"]), settings)
    result = deliver(kind, out, "winner", take, cutout, settings, route)
    mouth = 3000 if kind == "creature" else 0  # up to 32 teeth, a tongue and a lining come on top
    if not 0 < result["delivery"]["triangles"] <= (target * 1.05 + mouth) * settings["heads"]:
        raise ValueError("Invalid export triangle count")
    if kind == "character" and (take["forearm_cm"] > 2 or take["max_stretch_mm"] > 100):
        raise ValueError("Unsafe character deformation; keeping previous delivery")
    finish(out, "winner", result)


def clean(kind, out, take, cutout, measure, settings):
    """Unwraps, bakes and (characters) rigs one take; returns the measurements takes are compared by."""
    step("Baking the mesh")
    tris = settings["tris"]
    folder = out / "clean" / take
    options = ["--reference", cutout] if kind == "character" else []
    if kind != "prop":
        options.append("--rigged")
    if settings.get("occlusion"):
        options.append("--occlusion")
    if settings.get("match"):
        options += ["--match", cutout]
    options += ["--pivot", settings["pivot"]]
    if glow := settings.get("glow"):
        options += ["--glow", glow["strength"]]
        if glow.get("colors"):
            options += ["--glow-colors", *glow["colors"]]
    blender("cleanup.py", out / "mesh" / f"{take}.ply", folder, *measure, "--tris", tris,
            "--texture", settings["texture"], "--low-resolution", settings["low_resolution"], *options)
    stats = json.loads((folder / f"{take}.json").read_text())
    edges = stats[f"lod{tris}_open_edges"]
    if kind == "prop":
        return {"open_edges": edges, "height": stats["height_m"]}
    if kind == "creature":
        animate(folder / f"{take}_{tris}.glb", folder, settings["build"], settings["heads"], settings["size"])
        return {"open_edges": edges, "height": stats["height_m"]}
    assembly = settings.get("assembly", "freeform")
    step("Assembling the character" if assembly != "freeform" else "Rigging and checking the character")
    try:
        if assembly != "freeform":
            mh_head, mh_body = metahuman_base_paths()
            blender("human_assemble.py", assembly, mh_head, mh_body, folder / f"{take}_{tris}.fbx", out / "rig")
        else:
            blender("rig.py", MANNEQUIN, folder / f"{take}_{tris}.fbx", out / "rig")
    except subprocess.CalledProcessError as error:
        raise ValueError("The rig didn't fit this mesh, often because an arm or leg is missing. Try another mesh take.") from error
    rig = json.loads((out / "rig" / f"{take}.json").read_text())
    return {"open_edges": edges, "height": stats["height_m"], "reference_detail": stats["reference_detail"],
            "forearm_cm": max(rig["limb_offset_cm"][f"lowerarm_{s}"] for s in ("l", "r")),
            "max_stretch_mm": rig["max_stretch_mm"], "stretched_edges": rig["stretched_edges"]}


def animate(mesh, folder, build, heads, size):
    """Rigs a creature's mesh and gives it its clips, as rigged.* in folder. Its longest side becomes size meters."""
    with tempfile.TemporaryDirectory() as work:
        work = Path(work)
        def check():
            if (work / "reject.txt").exists():
                raise ValueError(f"{(work / 'reject.txt').read_text()}, so it can't be animated. Try another mesh take.")

        if build in HALF_HUMAN:
            step("Finding its waist")
            blender("creature/waist.py", mesh, work)
            check()
            mesh = work / "beast.blend"
        if build in REPTILES or build == "naga":
            step("Straightening it out")
            blender("creature/straighten.py", mesh, work, build)
            check()
            if build != "naga":
                blender("creature/mouth.py", work, "fangs")
            step("Rigging and animating")
            blender("creature/reptile.py", work, build)
            check()
        elif build in BUGS or build == "arachne":
            step("Rigging and animating")
            blender("creature/insect.py", mesh, work, build)
            check()
        elif build in FLYERS:
            step("Finding its wings and legs")
            blender("creature/perch.py", mesh, work)
            check()
            blender("creature/mouth.py", work, FLYERS[build])
            step("Rigging and animating")
            blender("creature/flyer.py", work, build)
            check()
        elif build in RUNNERS:
            step("Finding its legs and arms")
            blender("creature/stride.py", mesh, work)
            check()
            blender("creature/mouth.py", work, RUNNERS[build])
            step("Rigging and animating")
            blender("creature/runner.py", work, build)
            check()
        else:
            *shape, teeth, feet = BUILDS[build]
            step("Checking the legs")
            blender("creature/prep.py", mesh, work, *(["wings"] if build in WINGS else []))
            check()
            step("Giving it its own proportions")
            blender("creature/shape.py", work, *shape)
            if teeth:
                blender("creature/mouth.py", work, teeth)
            step("Rigging")
            blender("creature/rig.py", work, feet)
            step("Animating")
            blender("creature/plant.py", work, feet)
            blender("creature/clips.py", work, feet, *([build] if build in OWN_MOVES else []))
            blender("creature/neck.py", work)
            if build in WINGS:
                step("Teaching it to fly")
                blender("creature/graft.py", work, WINGS[build], feet)
                check()
        if build in HALF_HUMAN:
            step("Animating its human half")
            blender("creature/human.py", work, build)
        if heads > 1:
            step("Growing more heads")
            blender("creature/heads.py", work, heads)
        blender("creature/bake.py", work, size)
        for file in work.glob("rigged*"):
            if file.suffix != ".npz":
                shutil.copyfile(file, folder / file.name)


def deliver(kind, out, pick, measured, cutout, settings, route):
    tris = settings["tris"]
    lod = f"lod{tris}"
    low = out / "clean" / pick / f"{pick}_{tris}"
    stats_file = low.parent / f"{pick}.json"
    stats = json.loads(stats_file.read_text())
    reconstruction = json.loads((out / "mesh" / f"{pick}.json").read_text())
    warnings = []
    if settings.get("glow") and "glow" not in stats:
        warnings.append("This mesh has no colors of its own to choose a glow from.")
    if route == "grid" and not stats[f"{lod}_refit"]:
        warnings.append("Surface refit skipped; kept original simplified geometry.")
    if not (out / "mesh" / f"{pick}.material.npy").exists():
        warnings.append("Missing scalar maps; used matte fallback.")
    result = {"kind": kind, "image": str(cutout), "open_edges": measured["open_edges"], "glb": f"{low}.glb",
              "preview": f"{low}-preview.png", "fbx": f"{low}.fbx", "stats": str(stats_file), "palette": stats.get("palette"),
              "delivery": {"seed": reconstruction["seed"], "pipeline": reconstruction["pipeline_type"],
                           "model": reconstruction["model"], "cutoutModel": "ZhengPeng7/BiRefNet",
                           "bakeSeconds": stats[f"{lod}_s"], "requestedTriangles": tris,
                           "triangles": stats[f"{lod}_tris"], "sourceTriangles": stats["input_tris"],
                           "sizeCm": [round(side * 100, 1) for side in stats["size_m"]],
                           "textureSize": settings["texture"], "grid": settings["low_resolution"],
                           "route": route, "recipe": 1, "refit": stats.get(f"{lod}_refit", False),
                           "pivot": settings["pivot"], "glow": stats.get("glow"), "glass": stats.get("glass", False), "warnings": warnings}}
    if kind == "creature":
        rigged = low.with_name("rigged")
        made = json.loads(rigged.with_suffix(".json").read_text())
        pulled = [clip for clip, facts in made["clips"].items() if facts["stretched"] > 0.01]
        if pulled:
            warnings.append(f"The skin stretches in {', '.join(pulled)}.")
        result.update(glb=f"{rigged}.glb", fbx=f"{rigged}.fbx", preview=f"{rigged}-preview.png", clips=made["clips"])
        result["delivery"].update(triangles=made["triangles"], build=settings["build"], heads=settings["heads"],
                                  sizeCm=[round(side * 100, 1) for side in made["size_m"]])
    if kind == "character":
        if not measured["reference_detail"]:
            warnings.append("Reference alignment failed; kept baked color.")
        if measured["forearm_cm"] > 2:
            warnings.append("Forearm offset exceeds 2 cm.")
        if measured["max_stretch_mm"] > 100:
            warnings.append("Pose test stretched an edge by more than 10 cm.")
        result["pose"] = {key: measured[key] for key in ("forearm_cm", "max_stretch_mm", "stretched_edges")}
        result["reference_detail"] = measured["reference_detail"]
        result["fbx"] = str(out / "rig" / f"{pick}_rigged.fbx")
        result["rig"] = str(out / "rig" / f"{pick}.json")
        hands_fbx = out / "rig" / f"{pick}_hands.fbx"
        if hands_fbx.exists():
            result["hands"] = str(hands_fbx)
        rig_data = json.loads((out / "rig" / f"{pick}.json").read_text())
        if rig_data.get("textures"):
            result["textures"] = rig_data["textures"]
        assembled_glb = out / "rig" / f"{pick}_assembled.glb"
        if assembled_glb.exists():
            result["glb"] = str(assembled_glb)
        result["delivery"]["assembly"] = settings.get("assembly", "freeform")
    return result


def motion(out, body, prompt, duration, takes, seed, loop):
    scripts = HERE.parent / "motion"
    out.mkdir(parents=True)

    def fit(stem):
        run(BLENDER, "-b", "-t", 4, "--factory-startup", "--python-exit-code", 1, "--python", scripts / "fit.py", "--",
            stem, body, *["--loop"] * loop)
        result = {**json.loads(stem.with_suffix(".json").read_text()), "glb": f"{stem}.glb"}
        # One write, since print adds the line break in a second one that another take could get in between.
        relay(json.dumps(result) + "\n")

    fits = {}

    def on_line(line):
        if line.startswith("take: "):
            if line not in fits:
                fits[line] = pool.submit(fit, out / line.removeprefix("take: ").strip())
        else:
            relay(line)

    loaded.load("kimodo")
    print("phase: generate", flush=True)
    # Takes go on Manny while the next ones are generated: that needs the CPU, not the GPU.
    with ThreadPoolExecutor(takes) as pool:
        loaded.ask("kimodo", on_line, out=out, prompt=prompt, duration=duration, takes=takes, seed=seed)
        print("phase: fit", flush=True)
        step("Putting it on Manny")
    for done in fits.values():
        done.result()


def finish(out, name, result):
    (out / f"{name}.json").write_text(json.dumps(result, indent=2))
    print(json.dumps(result), flush=True)


def execute(argv):
    args = parser.parse_args(argv)
    if args.step == "images":
        images(args.kind, args.out, args.prompt, args.model, args.takes, args.seed, args.skin_of, args.over, args.examples, args.build)
    elif args.step == "cutout":
        cut_out(args.image, args.out, args.skin_of)
    elif args.step == "mesh" and args.skin_of:
        build_skin(args.cutout, args.stem, args.seed, args.skin_of)
    elif args.step == "mesh" and args.head_of:
        change_head(args.kind, args.cutout, args.stem, args.triangles, args.build, args.head_of, args.head)
    elif args.step == "mesh" and args.heads:
        build_heads(args.kind, args.cutout, args.stem, args.seed, args.triangles, args.build)
    elif args.step == "mesh":
        build_mesh(args.kind, args.cutout, args.stem, args.model, args.quality, args.seed, args.triangles, args.back, args.build)
    elif args.step == "finish":
        finish_mesh(args.kind, args.out, args.stem, args.image, args.cutout, args.size, args.triangles,
                    {"strength": args.glow, "colors": args.glow_colors} if args.glow else None, args.underside,
                    args.assembly, args.match, args.pivot, args.build, args.heads)
    elif args.step == "touch":
        touch_up(args.stem, args.out, args.mode, args.marks)
    elif args.step == "preview":
        step("Preparing animation preview")
        blender("preview.py", args.fbx)
    elif args.step == "export":
        replay(args.kind, args.out, args.archive, args.target, args.route)
    elif args.step == "motion":
        motion(args.out, args.body, args.prompt, args.duration, args.takes, args.seed, args.loop)
    elif args.step == "load":
        loaded.load(args.model)


def serve():
    lines = queue.Queue()

    def read():
        for line in sys.stdin:
            lines.put(line)

    stop_with_stdin(read)
    while True:
        error = None
        try:
            execute(json.loads(lines.get()))
        except (Exception, SystemExit) as problem:
            error = str(problem)
        print(json.dumps({"end": error}), flush=True)


parser = argparse.ArgumentParser()
sub = parser.add_subparsers(dest="step", required=True)
p = sub.add_parser("images")
p.add_argument("kind", choices=KINDS)
p.add_argument("out", type=Path)
p.add_argument("prompt")
p.add_argument("--model", choices=IMAGE_PY, default="flux2")
p.add_argument("--takes", type=int, default=4)
p.add_argument("--seed", type=int, default=0)
p.add_argument("--skin-of", type=Path)
p.add_argument("--examples", type=Path, nargs="+", default=[], help="pictures that show the look")
p.add_argument("--over", type=Path, help="a picture to change as the prompt says")
p.add_argument("--build", choices=(*BUILDS, *REPTILES, *BUGS, *FLYERS, *RUNNERS, "naga", "arachne"))
p = sub.add_parser("cutout")
p.add_argument("image", type=Path)
p.add_argument("out", type=Path)
p.add_argument("--skin-of", type=Path)
p = sub.add_parser("mesh")
p.add_argument("kind", choices=KINDS)
p.add_argument("cutout", type=Path)
p.add_argument("stem", type=Path)
p.add_argument("--model", choices=MESH_MODELS, default="trellis2")
p.add_argument("--quality", choices=QUALITIES, default="standard")
p.add_argument("--seed", type=int, required=True)
p.add_argument("--triangles", type=int)
p.add_argument("--back", type=Path)
p.add_argument("--build", choices=CLOSE_UPS, help="whose head to build from a close-up")
p.add_argument("--heads", action="store_true", help="builds only the head, several times, for the mesh that is at the stem already")
p.add_argument("--head-of", type=Path, help="an earlier mesh with --heads: this one gets the same body")
p.add_argument("--head", type=int, help="with --head-of, which of the heads built for it to put on, from 0")
p.add_argument("--skin-of", type=Path)
p = sub.add_parser("finish")
p.add_argument("kind", choices=KINDS)
p.add_argument("out", type=Path)
p.add_argument("stem", type=Path)
p.add_argument("image", type=Path)
p.add_argument("cutout", type=Path)
p.add_argument("--size", type=float)
p.add_argument("--triangles", type=int)
p.add_argument("--glow", type=float)
p.add_argument("--glow-colors", nargs="+")
p.add_argument("--underside", help="what it looks like from below, to paint it")
p.add_argument("--match", action="store_true", help="give the mesh the colors of the cutout")
p.add_argument("--pivot", choices=["stands", "hangs", "wall", "door", "lid"], default="stands", help="how the prop is used, which decides its origin")
p.add_argument("--assembly", choices=HUMAN_ASSEMBLIES, default="freeform")
p.add_argument("--build", choices=(*BUILDS, *REPTILES, *BUGS, *FLYERS, *RUNNERS, "naga", "arachne"), help="the animal a creature is built like")
p.add_argument("--heads", type=int, choices=(1, 2, 3, 5), default=1, help="how many heads a creature gets, copied from its own")
p = sub.add_parser("touch")
p.add_argument("stem", type=Path)
p.add_argument("out", type=Path)
p.add_argument("mode", choices=["remove", "smooth"])
p.add_argument("marks", help="JSON, a list of [x, y, z, radius] in the coordinates of the mesh's .glb")
p = sub.add_parser("motion")
p.add_argument("out", type=Path)
p.add_argument("body", type=Path)
p.add_argument("--prompt", required=True)
p.add_argument("--duration", type=int, default=4)
p.add_argument("--takes", type=int, default=3)
p.add_argument("--seed", type=int, required=True)
p.add_argument("--loop", action="store_true", help="keep the part that repeats, and make it repeat without a jump")
p = sub.add_parser("load")
p.add_argument("model", choices=[*MESH_MODELS, *IMAGE_PY, "kimodo"])
sub.add_parser("serve")
p = sub.add_parser('preview')
p.add_argument('fbx', type=Path)
p = sub.add_parser('export')
p.add_argument('kind', choices=KINDS)
p.add_argument('out', type=Path)
p.add_argument('archive', type=Path)
p.add_argument('target', type=int)
p.add_argument('route', choices=['grid', 'direct'])
if sys.argv[1:] == ["serve"]:
    serve()
else:
    execute(sys.argv[1:])
