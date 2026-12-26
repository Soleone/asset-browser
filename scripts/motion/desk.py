"""Run one isolated local desk request. No catalog, provider or pack access."""
import fcntl
from hashlib import sha256
from uuid import UUID
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import generate

HERE = Path(__file__).resolve().parent
TOOLS = Path.home() / '.local/share/asset-browser'
OUT = Path.cwd()


def command(*args, data=None):
    result = subprocess.run(args, input=data or '', text=True, stdout=subprocess.PIPE, check=True)
    print(result.stdout, flush=True)
    return result.stdout


def motion(prompt, seed):
    recipe = generate.request(['--target', 'SKM_Manny', '--local-evaluation', '--duration', '3',
                               '--seed', str(seed), '--', prompt])
    os.environ.update(TEXT_ENCODER_MODE='local', TEXT_ENCODER_DEVICE='cpu', TEXT_ENCODER='llm2vec', CHECKPOINT_DIR='')
    if generate.run(OUT, recipe):
        raise RuntimeError(json.loads((OUT / 'job.json').read_text())['error'])


def fit():
    base = [TOOLS / 'blender', '-b', '-t', '4', '--factory-startup', '--disable-autoexec']
    script = ['--python-exit-code', '1', '-P']
    command(*base, *script, HERE / 'manny.py', '--', '--job', OUT, OUT / 'fit')
    command(*base, OUT / 'fit/manny.blend', *script, HERE / 'delivery.py', '--', '--stock', '--job', OUT / 'clips')
    return OUT / 'clips/Motion01.glb'


def mesh(source, model, mesh_seed=None):
    parent = OUT.parent / str(UUID(source))
    original = json.loads((parent / 'request.json').read_text())
    if original['medium'] not in ('Prop', 'Character') or (parent / 'ready').read_text() != 'png':
        raise ValueError('Expected a completed reference image')
    receipt, = parent.glob(f"*-{original['seed']}.json")
    info = json.loads(receipt.read_text())
    image = (parent / 'asset.png').read_bytes()
    if sha256(image).hexdigest() != info['sha256'] or info['prompt'] != original['prompt']:
        raise ValueError('Reference no longer matches the drawing receipt')
    (OUT / 'reference.png').write_bytes(image)
    seed = original['seed'] if mesh_seed is None else mesh_seed
    (OUT / 'origin.json').write_text(json.dumps(dict(source=source, sha256=info['sha256'],
                                                   seed=info.get('seed', original['seed']), meshSeed=seed, meshModel=model)))
    # make.py selects the installed TRELLIS cache via HF_HOME, not the audio hub.
    del os.environ['HF_HUB_CACHE']
    make = HERE.parents[1] / 'mesh/make.py'
    generate.check_gpu(18432)
    command('python3', make, 'cutout', OUT / 'reference.png', OUT / 'cutout.png')
    generate.check_gpu(18432)
    command('python3', make, 'mesh', original['medium'].lower(), OUT / 'cutout.png', OUT / 'draft',
            '--quality', 'draft', '--seed', str(seed), '--model', model)
    return bake(OUT, original['medium'])


def bake(source, medium):
    # Preview units only. Never guess the prop's real dimensions for delivery.
    character = medium == 'Character'
    measure = ['--height', '1.8', '--reference', source / 'cutout.png'] if character else ['--size', '1']
    tris = '30000' if character else '5000'
    generate.check_gpu()
    command(TOOLS / 'blender', '-b', '-t', '4', '--factory-startup', '--disable-autoexec',
            '--python-exit-code', '1', '-P', HERE.parents[1] / 'mesh/cleanup.py', '--',
            source / 'draft.ply', OUT / 'surface', *measure, '--tris', tris, '--occlusion',
            '--texture', '4096' if character else '2048', '--low-resolution', '512' if character else '192')
    return OUT / 'surface' / f'draft_{tris}.glb'


def run(job):
    cache = OUT.parent / 'cache'
    os.environ.update(HOME=str(OUT), TMPDIR=str(OUT), XDG_CACHE_HOME=str(cache), CUDA_CACHE_PATH=str(cache / 'cuda'),
                      TORCH_HOME=str(cache / 'torch'), HF_HOME=str(cache / 'hf'), HF_HUB_CACHE=str(generate.HUB),
                      HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
                      PYTHONDONTWRITEBYTECODE='1', MESH_MODELS=str(TOOLS))
    if job['medium'] == 'Mesh':
        return mesh(job['source'], job['meshModel'], job.get('meshSeed'))
    medium, prompt, seed = job['medium'], job['prompt'], job['seed']
    if medium == 'Motion':
        command(TOOLS / 'kimodo/.venv/bin/python', '-B', __file__, 'motion', data=json.dumps(job))
        return fit()
    generate.check_gpu(20480 if job.get('imageModel') == 'hidream' else 6144)
    if medium == 'Sound':
        wav = OUT / 'asset.wav'
        request = {'prompt': prompt, 'duration': 4, 'seed': seed, 'out': str(wav)}
        response = command(generate.HUB.parents[1] / 'generate/.venv/bin/python', HERE.parents[1] / 'audio/generate.py',
                           data=json.dumps(request) + '\n')
        answer = json.loads(response.splitlines()[-1])
        if answer.get('file') != str(wav):
            raise RuntimeError(answer.get('error', 'Missing audio'))
        return wav
    if medium not in ('Prop', 'Character'):
        raise ValueError('Unknown medium')
    response = command('python3', HERE.parents[1] / 'mesh/make.py', 'images', medium.lower(), OUT, prompt,
                       '--takes', '1', '--seed', str(seed), '--model', job['imageModel'])
    return Path(json.loads(response.splitlines()[-1])['images'][0])


if __name__ == '__main__':
    job = json.load(sys.stdin)
    if sys.argv[1:] == ['motion']:
        motion(job['prompt'], job['seed'])
    else:
        if OUT.parent != generate.ROOT / 'runs/M80/assets' or not os.path.ismount('/mnt/d') or shutil.disk_usage(OUT).free < 55 * 2**30:
            raise RuntimeError('Need isolated scratch space and 55 GiB free on D:')
        with (generate.ROOT / 'runs/M16/generation.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            file = run(job)
            if not file.stat().st_size:
                raise RuntimeError('Empty output')
            file.replace(OUT / ('asset' + file.suffix))
