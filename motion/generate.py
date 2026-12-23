"""Text to raw motion with Kimodo, in its own Python env. Loads once, then takes one JSON request per line on stdin and
answers each with one JSON line; ../mesh/make.py keeps it running between jobs.

{"out": <folder>, "prompt", "duration": <s>, "takes", "seed"} writes each take to <out>: <n>.npz and .bvh on Kimodo's own
skeleton, and <n>.json with its seed and warnings, then prints "take: <n>". Needs HF_HOME. A failure ends the process."""
import json
import os
import sys
from pathlib import Path

# Nothing downloads. The text encoder takes 16 GB, so it stays off the GPU.
os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
                  TEXT_ENCODER_MODE='local', TEXT_ENCODER_DEVICE='cpu', TEXT_ENCODER='llm2vec')

from take_gate import score_take_file

MODEL = 'Kimodo-SOMA-RP-v1.2'
FPS = 30
WARNINGS = {
    'frozen': 'Barely moves.',
    'teleport': 'Jumps suddenly.',
    'overhead_height': "The hand doesn't get above the head.",
    'face_height': "The hand doesn't reach the face.",
    'shoulder_height': "The hand doesn't reach the shoulder.",
    'chest_height': "The hand doesn't reach the chest.",
    'floor_reach': "The hand doesn't reach the floor.",
    'crouch_depth': 'Hardly crouches.',
    'turn_180': "Doesn't turn all the way around.",
    'locomotion_travel': 'Hardly gets anywhere.',
}
# Kimodo prints to stdout, which make.py reads steps and results from.
out = sys.stdout
sys.stdout = sys.stderr


def tell(kind, text):
    print(f'{kind}: {text}', file=out, flush=True)


def warnings(issues):
    return list(dict.fromkeys(WARNINGS[issue.split(':')[0].split(' ')[0]] for issue in issues))


def write_take(model, stem, prompt, duration, seed):
    import torch
    from kimodo.exports.bvh import save_motion_bvh
    from kimodo.exports.motion_io import save_kimodo_npz
    from kimodo.skeleton import SOMASkeleton30, global_rots_to_local_rots
    from kimodo.tools import seed_everything

    seed_everything(seed)
    output = model([f'{prompt}.'], [duration * FPS], constraint_lst=[], num_denoising_steps=100, num_samples=1,
                   multi_prompt=True, num_transition_frames=5, post_processing=True, return_numpy=True)
    single = {key: value[0] if getattr(value, 'shape', (0,))[:1] == (1,) else value for key, value in output.items()}
    save_kimodo_npz(str(stem.with_suffix('.npz')), single)
    skeleton = model.skeleton
    if isinstance(skeleton, SOMASkeleton30):
        skeleton = skeleton.somaskel77.to('cuda:0')
    joints, turns = (torch.from_numpy(output[key][0]).to('cuda:0') for key in ('posed_joints', 'global_rot_mats'))
    save_motion_bvh(str(stem.with_suffix('.bvh')), global_rots_to_local_rots(turns, skeleton),
                    joints[:, skeleton.root_idx, :], skeleton=skeleton, fps=model.fps, standard_tpose=True)


def answer():
    import torch
    print(json.dumps({'gb': round(torch.cuda.memory_reserved() / 2**30, 1)}), file=out, flush=True)


def main():
    import torch
    from kimodo import load_model
    if not torch.cuda.is_available():
        sys.exit('Motion needs an NVIDIA GPU')
    model = load_model(MODEL, device='cuda:0', default_family='Kimodo')
    answer()
    for line in sys.stdin:
        request = json.loads(line)
        for i in range(request['takes']):
            tell('step', f"Generating take {i + 1} of {request['takes']}")
            stem = Path(request['out']) / str(i)
            seed = request['seed'] + i
            write_take(model, stem, request['prompt'], request['duration'], seed)
            checked = warnings(score_take_file(stem, request['prompt'])['issues'])
            stem.with_suffix('.json').write_text(json.dumps({'seed': seed, 'warnings': checked}))
            tell('take', i)
        torch.cuda.empty_cache()
        answer()


if __name__ == '__main__':
    main()
