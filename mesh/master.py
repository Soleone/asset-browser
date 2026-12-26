"""Portable winning inputs. Only fixed member names are ever read back to disk."""
import hashlib
import json
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile


def retain(path, high, source, cutout, kind, settings, height, reconstruction):
    tris = settings['tris']
    files = {'high.ply': high, 'low.ply': high.with_name(f'{high.stem}_{tris}.ply'),
             'reference.png': source, 'cutout.png': cutout}
    for extra in ('material.npy', 'grid.npz'):
        if high.with_suffix(f'.{extra}').exists():
            files[f'high.{extra}'] = high.with_suffix(f'.{extra}')
    recipe = dict(version=1, kind=kind, height=height, axes='Z up, base centered',
                  triangles=tris, texture=settings['texture'], grid=settings['low_resolution'],
                  occlusion=settings.get('occlusion', False), glow=settings.get('glow'),
                  match=settings.get('match', False), pivot=settings.get('pivot', 'stands'),
                  **({'assembly': settings['assembly']} if settings.get('assembly') and settings['assembly'] != 'freeform' else {}),
                  **({'build': settings['build'], 'heads': settings['heads'], 'size': settings['size']} if settings.get('build') else {}),
                  reconstruction={k: v for k, v in reconstruction.items() if k != 'image'}, sha256={})
    with ZipFile(path, 'x', compression=ZIP_DEFLATED, compresslevel=6) as archive:
        for name, file in files.items():
            data = file.read_bytes()
            recipe['sha256'][name] = hashlib.sha256(data).hexdigest()
            archive.writestr(name, data)
        # The reconstruction worker records this pair at the point of sampling, before any welding.
        for name, field in [('high.ply', 'ply_sha256'), ('high.material.npy', 'material_sha256'),
                            ('high.grid.npz', 'grid_sha256')]:
            if field in reconstruction and recipe['sha256'].get(name) != reconstruction[field]:
                raise ValueError(f'Winning input changed after reconstruction: {name}')
        archive.writestr('recipe.json', json.dumps(recipe))
    with ZipFile(path) as archive:
        if archive.testzip():
            raise ValueError('Failed to save winning inputs')


def recompress(path, out):
    """Rewrites an uncompressed master archive with deflate, verifying every member checksum.
    Returns True if out was written, False if every member is already compressed."""
    path, out = Path(path), Path(out)
    with ZipFile(path) as src:
        infos = src.infolist()
        if not any(info.compress_type == ZIP_STORED for info in infos):
            return False
        recipe = json.loads(src.read('recipe.json'))
        members = []
        for info in infos:
            data = src.read(info.filename)
            if info.filename in recipe.get('sha256', {}):
                if hashlib.sha256(data).hexdigest() != recipe['sha256'][info.filename]:
                    raise ValueError(f'Master checksum mismatch: {info.filename}')
            members.append((info.filename, data))
    with ZipFile(out, 'w', compression=ZIP_DEFLATED, compresslevel=6) as dst:
        for name, data in members:
            dst.writestr(name, data)
    with ZipFile(out) as check:
        if check.testzip():
            out.unlink(missing_ok=True)
            raise ValueError('Recompressed master failed verification')
    return True


def restore(path, out):
    with ZipFile(path) as archive:
        recipe = json.loads(archive.read('recipe.json'))
        if recipe['version'] != 1:
            raise ValueError('Incompatible master recipe')
        mesh = out / 'mesh'
        mesh.mkdir(parents=True)
        files = {'high.ply': mesh / 'winner.ply', 'low.ply': mesh / f"winner_{recipe['triangles']}.ply",
                 'reference.png': out / 'reference.png', 'cutout.png': out / 'winner.png'}
        for extra in ('material.npy', 'grid.npz'):
            if f'high.{extra}' in recipe['sha256']:
                files[f'high.{extra}'] = mesh / f'winner.{extra}'
        for name, file in files.items():
            data = archive.read(name)
            if hashlib.sha256(data).hexdigest() != recipe['sha256'][name]:
                raise ValueError(f'Master checksum mismatch: {name}')
            file.write_bytes(data)
        (mesh / 'winner.json').write_text(json.dumps(recipe['reconstruction']))
        return recipe


if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == 'recompress':
        changed = recompress(sys.argv[2], sys.argv[3])
        print(json.dumps({'recompressed': changed}))
    else:
        sys.exit('Usage: python3 master.py recompress <in> <out>')
