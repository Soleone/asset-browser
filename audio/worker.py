"""Reads one audio file path per line and answers each with one JSON line.

worker.py caption: {"caption": "..."} from Audio Flamingo Next, in bf16 when the GPU has room, else 8-bit.
worker.py vector: {"vector": [...]} from CLAP2, normalized, so a dot product compares two sounds.
worker.py match: one JSON line {"text": ..., "files": [...]}, answered with {"matches": [...]}: how well CLAP2 finds each
file to fit the text.
The first line, {"ready": "..."}, says the model is loaded. A file that fails answers {"error": "..."}.
"""
import json, sys
import torch

out = sys.stdout
# Libraries print progress while loading; only answers go to stdout.
sys.stdout = sys.stderr

def send(message):
    out.write(json.dumps(message) + '\n')
    out.flush()

task = sys.argv[1]
if task == 'caption':
    from transformers import AutoProcessor, BitsAndBytesConfig, MusicFlamingoForConditionalGeneration
    mid = 'nvidia/audio-flamingo-next-captioner-hf'
    free = torch.cuda.mem_get_info()[0] / 2**30
    # Measured on a 4090: bf16 peaks at 15.6 GiB and takes 1.5 s a sound, 8-bit 9 GiB and 7 s, with captions alike.
    if free < 10: sys.exit(f'Audio Flamingo Next needs 10 GiB of free video memory, {free:.1f} GiB are free')
    eight = free < 19
    processor = AutoProcessor.from_pretrained(mid)
    model = MusicFlamingoForConditionalGeneration.from_pretrained(mid, dtype=torch.bfloat16, device_map='cuda',
        quantization_config=BitsAndBytesConfig(load_in_8bit=True) if eight else None).eval()
    ready = '8-bit' if eight else 'bf16'

    def answer(path):
        conv = [[{'role': 'user', 'content': [{'type': 'text', 'text': 'Generate a caption for the input audio.'}, {'type': 'audio', 'path': path}]}]]
        batch = processor.apply_chat_template(conv, tokenize=True, add_generation_prompt=True, return_dict=True).to(model.device)
        if 'input_features' in batch: batch['input_features'] = batch['input_features'].to(torch.bfloat16)
        gen = model.generate(**batch, max_new_tokens=120, repetition_penalty=1.2, do_sample=False)
        return {'caption': processor.batch_decode(gen[:, batch['input_ids'].shape[1]:], skip_special_tokens=True)[0].strip()}
elif task in ('vector', 'match'):
    import open_clip
    from open_clip.audio.io import load_audio
    hub = 'hf-hub:laion/clap2-large-audioxl-s1B'
    model, preprocess = open_clip.create_model_from_pretrained(hub)
    model = model.cuda().eval()
    prepare = preprocess()
    ready = 'clap2'

    def vector(path):
        features = {k: v[None].cuda() for k, v in prepare(load_audio(path)).items()}
        return model.encode_audio(features, normalize=True)[0].float()

    if task == 'vector':
        def answer(path):
            return {'vector': vector(path).tolist()}
    else:
        tokenize = open_clip.get_tokenizer(hub)

        def answer(line):
            request = json.loads(line)
            text = model.encode_text(tokenize([request['text']]).cuda(), normalize=True)[0].float()
            return {'matches': [float(vector(file) @ text) for file in request['files']]}
else:
    sys.exit(f'unknown task {task}; tasks are caption, vector and match')

send({'ready': ready})
for line in sys.stdin:
    try:
        with torch.no_grad():
            send(answer(line.strip()))
    except Exception as error:
        send({'error': str(error)[:500]})
