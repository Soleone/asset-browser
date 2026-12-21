"""One offline, opt-in motion job. Run with the existing Kimodo Python in WSL."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import uuid

ROOT = Path('/mnt/d/Supplydrop/Motion')
HUB = Path('/mnt/d/workspace/asset-browser-live/audio-models/hf/hub')
MODEL = 'Kimodo-SOMA-RP-v1.2'
REVISION = '0e3c89024d896064b6851201373f7834784a386b'
TARGET = {
    'SKM_Manny': 'f1df1a6b3db170cd80f14c40653fbc9a692af00f7abd575872d9cd8a707e05c6',
    'SK_Mannequin': '777b2aa0a679b5d326814440204787ff0ba56b4ad9477a407b24d689155b050c',
}


def request(args):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target', required=True, choices=['SKM_Manny'])
    parser.add_argument('--local-evaluation', required=True, action='store_true',
                        help='Confirm permission to use this target and model locally')
    parser.add_argument('--duration', type=int, choices=range(2, 7), default=4)
    parser.add_argument('--takes', type=int, choices=range(1, 5), default=1)
    parser.add_argument('--retries', type=int, choices=range(0, 4), default=1,
                        help='Max automatic re-seed attempts when quality_gate flags a bad take')
    parser.add_argument('--seed', type=int, required=True)
    parser.add_argument('prompt')
    options = parser.parse_args(args)
    # Kimodo treats periods as clip boundaries and repeats the duration per sentence.
    prompt = options.prompt.strip().removesuffix('.').strip()
    if not prompt or len(prompt) > 500 or '.' in prompt or not prompt.isprintable():
        parser.error('Describe one movement in one sentence of up to 500 characters')
    if not 0 <= options.seed < 2**32:
        parser.error('Use a batch seed from 0 to 4294967295')
    return vars(options) | {'prompt': prompt, 'model': MODEL, 'fps': 30, 'steps': 100}


def check_files():
    meshes = ROOT / 'runs/M12/clips/Proof/Content/Characters/Mannequins/Meshes'
    for name, expected in TARGET.items():
        if hashlib.sha256((meshes / f'{name}.uasset').read_bytes()).hexdigest() != expected:
            raise ValueError(f'Unsupported target revision: {name}')
    adapter = 'McGill-NLP--LLM2Vec-Meta-Llama-3-8B-Instruct-mntp'
    files = {
        f'nvidia--{MODEL}': ['config.yaml', 'model.safetensors', 'stats'],
        'meta-llama--Meta-Llama-3-8B-Instruct': ['config.json', 'tokenizer.json', 'model.safetensors.index.json',
                                               *(f'model-{n:05}-of-00004.safetensors' for n in range(1, 5))],
        adapter: ['adapter_config.json', 'adapter_model.safetensors', 'tokenizer.json'],
        adapter + '-supervised': ['adapter_config.json', 'adapter_model.safetensors'],
    }
    revisions = {}
    for name, required in files.items():
        repo = HUB / f'models--{name}'
        revision = (repo / 'refs/main').read_text().strip()
        if name == f'nvidia--{MODEL}' and revision != REVISION:
            raise ValueError('Unexpected Kimodo revision')
        for filename in required:
            path = repo / 'snapshots' / revision / filename
            if not path.exists() or not path.stat().st_size:
                raise FileNotFoundError(f'Missing cached dependency: {path}')
        revisions[name] = revision
    return revisions


def require_cuda():
    import torch
    if not torch.cuda.is_available():
        raise RuntimeError('CUDA unavailable, refusing CPU fallback')


def check_gpu(minimum=6144):
    smi = '/usr/lib/wsl/lib/nvidia-smi'
    ps = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
    engines = '''$ErrorActionPreference = 'Stop'
Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine |
Where-Object UtilizationPercentage -gt 0 | ForEach-Object {
    $name = (Get-Process -Id ($_.Name -split '_')[1]).Name
    $engine = ($_.Name -split 'engtype_')[-1]
    "$name $engine $($_.UtilizationPercentage)"
}'''
    activity = subprocess.check_output([ps, '-NoProfile', '-Command', engines], text=True, timeout=20)
    busy = []
    for line in activity.splitlines():
        name, engine, usage = line.lower().rsplit(' ', 2)
        if engine == '3d' and name == 'unrealeditor' and int(usage) <= 5:
            continue
        if engine == 'copy' or engine.startswith('video'):
            continue
        if engine == '3d' and name in ('wezterm-gui', 'dwm', 'brave', 'chrome', 'msedge', 'msedgewebview2', 'firefox', 'potplayermini64'):
            continue
        busy.append(line)
    jobs = subprocess.check_output([smi, '--query-compute-apps=pid', '--format=csv,noheader'], text=True, timeout=10)
    free = subprocess.check_output([smi, '--query-gpu=memory.free', '--format=csv,noheader,nounits'], text=True, timeout=10)
    # CPU text encoder: M07 measured 1157 MiB in Torch. Reserve room for CUDA and larger batches.
    if busy or jobs.strip() or int(free) < minimum:
        reason = ', '.join(busy) or jobs.strip() or f'need {minimum} MiB free'
        raise RuntimeError(f'GPU unavailable: {reason}, {free.strip()} MiB free. Retry when idle.')


def validate(stem, frames):
    import numpy as np
    with np.load(stem.with_suffix('.npz'), allow_pickle=False) as source:
        for key, shape in [('foot_contacts', (6,)), ('smooth_root_pos', (3,)),
                           ('posed_joints', (77, 3)), ('local_rot_mats', (77, 3, 3))]:
            values = source[key]
            if values.shape != (frames, *shape) or not np.isfinite(values).all():
                raise ValueError(f'Invalid {key} in {stem.name}')
    lines = stem.with_suffix('.bvh').read_text().splitlines()
    start = lines.index('MOTION') + 1
    if (lines[start] != f'Frames: {frames}' or len(lines) != start + 2 + frames
            or abs(float(lines[start + 1].split(':')[1]) - 1 / 30) > 1e-6):
        raise ValueError(f'Invalid BVH timing in {stem.name}')


def generate(folder, recipe):
    from kimodo.scripts import generate as cli
    output = folder / 'source'
    duration = ' '.join(map(str, recipe.get('segments', [recipe['duration']])))
    sys.argv = ['kimodo_gen', '--model', MODEL, '--seed', str(recipe['seed']), '--duration', duration,
                '--diffusion_steps', str(recipe['steps']), '--num_samples', str(recipe['takes']), '--bvh',
                '--bvh_standard_tpose', '--output', str(output), '--', recipe['prompt']]
    cli.main()
    count = recipe['takes']
    stems = [output] if count == 1 else [output / f'source_{n:02}' for n in range(count)]
    for stem in stems:
        validate(stem, recipe['duration'] * recipe['fps'])
    return [str(stem.relative_to(folder)) for stem in stems]


def _score_sources(folder, sources, prompt):
    if not all((folder / rel).with_suffix('.npz').exists() and (folder / rel).with_suffix('.bvh').exists() for rel in sources):
        return None
    try:
        from .take_gate import score_take_file
    except ImportError:
        from take_gate import score_take_file
    quality = {rel: score_take_file(folder / rel, prompt) for rel in sources}
    return {'ok': all(r['ok'] for r in quality.values()), 'takes': quality}


def _gate_rank(gate):
    return (
        sum(1 for r in gate['takes'].values() if r['ok']),
        -sum(len(r['issues']) for r in gate['takes'].values()),
    )


def _replace_source_outputs(src_folder, dst_folder, sources):
    dst_root = dst_folder / 'source'
    if dst_root.is_dir():
        shutil.rmtree(dst_root)
    for rel in sources:
        for ext in ('.npz', '.bvh', '.mp4'):
            old = (dst_folder / rel).with_suffix(ext)
            if old.exists():
                old.unlink()
    src_root = src_folder / 'source'
    if src_root.is_dir():
        shutil.move(str(src_root), str(dst_root))
    else:
        for p in src_folder.glob('source.*'):
            shutil.move(str(p), str(dst_folder / p.name))


def run(folder, recipe):
    def save(status, **fields):
        data = recipe | {'id': folder.name, 'status': status} | fields
        pending = folder / 'job.tmp'
        pending.write_text(json.dumps(data, indent=2) + '\n')
        pending.replace(folder / 'job.json')
        print(json.dumps(data), flush=True)

    save('checking')
    try:
        recipe.update(revisions=check_files(), targetHashes=TARGET)
        check_gpu()
        require_cuda()
        save('generating')
        original_seed = recipe['seed']
        sources = generate(folder, recipe)
        extra = {}
        gate = _score_sources(folder, sources, recipe['prompt'])
        if gate is not None:
            best_gate = gate
            best_seed = original_seed
            attempts = [{'seed': original_seed, 'ok': gate['ok']}]
            retries = recipe.get('retries', 0)
            if not gate['ok'] and retries > 0:
                for n in range(1, retries + 1):
                    retry_seed = (original_seed + n) % 2**32
                    retry_dir = folder / f'_retry_{n}'
                    retry_dir.mkdir(exist_ok=True)
                    try:
                        retry_sources = generate(retry_dir, recipe | {'seed': retry_seed})
                        retry_gate = _score_sources(retry_dir, retry_sources, recipe['prompt'])
                        attempts.append({'seed': retry_seed, 'ok': bool(retry_gate and retry_gate['ok'])})
                        if retry_gate is not None and _gate_rank(retry_gate) > _gate_rank(best_gate):
                            _replace_source_outputs(retry_dir, folder, sources)
                            sources = retry_sources
                            best_gate = retry_gate
                            best_seed = retry_seed
                    finally:
                        shutil.rmtree(retry_dir, ignore_errors=True)
                    if best_gate['ok']:
                        break
                extra['attempts'] = attempts
                if best_seed != original_seed:
                    extra['original_seed'] = original_seed
                    recipe['seed'] = best_seed
            extra['quality_gate'] = best_gate
    except KeyboardInterrupt:
        save('cancelled')
        return 130
    except (Exception, SystemExit) as error:
        save('failed', error=str(error))
        return 1
    save('completed', sources=sources, **extra)
    return 0


def cancel(signum, frame):
    raise KeyboardInterrupt


def launch(recipe):
    if not os.path.ismount('/mnt/d') or shutil.disk_usage(ROOT).free < 51 * 2**30:
        raise RuntimeError('Need a mounted D: with 51 GiB free including scratch space')
    jobs = ROOT / 'runs/M16'
    jobs.mkdir(exist_ok=True)
    with (jobs / 'generation.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        folder = jobs / uuid.uuid4().hex
        folder.mkdir()
        cache = ROOT / 'cache'
        os.environ.update(TMPDIR=str(folder), HOME=str(folder), XDG_CACHE_HOME=str(cache),
                          CUDA_CACHE_PATH=str(cache / 'cuda'), TORCH_HOME=str(cache / 'torch'),
                          HF_HOME=str(cache / 'hf'), HF_HUB_CACHE=str(HUB), HF_HUB_OFFLINE='1',
                          TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', CHECKPOINT_DIR='',
                          TEXT_ENCODER_MODE='local', TEXT_ENCODER_DEVICE='cpu', TEXT_ENCODER='llm2vec')
        os.chdir(folder)
        signal.signal(signal.SIGTERM, cancel)
        return run(folder, recipe)


if __name__ == '__main__':
    sys.exit(launch(request(sys.argv[1:])))
