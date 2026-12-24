"""Run after import_generated.py, only in the disposable, same-path staging project."""


def stage_delivery(item, previous):
    result = import_one(item)
    folder = item['to']
    lib = unreal.EditorAssetLibrary
    mesh = unreal.load_asset(folder + '/' + previous['mesh'])
    if not mesh:
        raise RuntimeError('Expected a mesh named as before')
    for path in lib.list_assets(folder, recursive=True):
        obj = unreal.load_asset(path)
        if isinstance(obj, unreal.MaterialInstanceConstant):
            name = previous['slot']
        elif isinstance(obj, unreal.Texture2D):
            name = 'T_' + previous['slot'][2:] + '_' + obj.get_name().rsplit('_', 1)[-1]
        else:
            continue
        if name != obj.get_name() and not lib.rename_loaded_asset(obj, folder + '/' + name):
            raise RuntimeError('Could not preserve package ' + name)
    field = 'static_materials' if isinstance(mesh, unreal.StaticMesh) else 'materials'
    slots = mesh.get_editor_property(field)
    if len(slots) != 1:
        raise RuntimeError('Expected a single material slot')
    slot = slots[0]
    slot.set_editor_property('material_slot_name', previous['slot'])
    slots[0] = slot
    mesh.set_editor_property(field, slots)
    if field == 'static_materials':
        settings = mesh.get_editor_property('nanite_settings')
        settings.set_editor_property('enabled', previous['nanite'])
        mesh.set_editor_property('nanite_settings', settings)
    if not lib.save_directory(folder, only_if_is_dirty=False, recursive=True):
        raise RuntimeError('Could not save staged mesh')
    return result['warnings']


def check_delivery(item, previous):
    folder = item['to'] + '/'
    mesh = unreal.load_asset(folder + previous['mesh'])
    static = item['kind'] == 'static-mesh'
    if not isinstance(mesh, unreal.StaticMesh if static else unreal.SkeletalMesh):
        raise RuntimeError('Mesh type changed')
    if mesh.get_editor_property('nanite_settings').get_editor_property('enabled') != previous['nanite']:
        raise RuntimeError('Nanite setting changed')
    if static:
        if not mesh.get_num_triangles(0):
            raise RuntimeError('Empty static mesh')
    else:
        skeleton = mesh.get_editor_property('skeleton')
        if not skeleton or skeleton != unreal.load_asset(item['skeleton']):
            raise RuntimeError('Skeleton mismatch')
        if item.get('postProcess') and mesh.get_editor_property('post_process_anim_blueprint') != unreal.load_asset(item['postProcess']).generated_class():
            raise RuntimeError('Post-process blueprint mismatch')
    slots = mesh.get_editor_property('static_materials' if static else 'materials')
    material = slots[0].get_editor_property('material_interface')
    if (len(slots) != 1 or str(slots[0].get_editor_property('material_slot_name')) != previous['slot']
            or not material or material != unreal.load_asset(folder + previous['slot'])
            or not material.get_editor_property('parent')
            or material.get_editor_property('parent') != unreal.load_asset(item['material'])):
        raise RuntimeError('Material assignment changed')
    channels = []
    for path in unreal.EditorAssetLibrary.list_assets(folder, recursive=True):
        texture = unreal.load_asset(path)
        if not isinstance(texture, unreal.Texture2D):
            continue
        channel = texture.get_name().rsplit('_', 1)[-1]
        channels.append(channel)
        if (texture.get_editor_property('srgb') != (channel in SRGB)
                or channel == 'Normal' and not texture.get_editor_property('flip_green_channel')
                or unreal.MaterialEditingLibrary.get_material_instance_texture_parameter_value(material, channel) != texture):
            raise RuntimeError('Invalid staged texture: ' + channel)
    if not complete(channels):
        raise RuntimeError('Missing staged textures')
    return []


if not unreal.SystemLibrary.get_engine_version().startswith('5.9.'):
    raise RuntimeError('Requires Unreal 5.9')
script = Path(__file__)
request = json.loads(script.with_name('request.json').read_text(encoding='utf8'))
result = {'stage': stage_delivery, 'check': check_delivery}[script.stem](*request)
script.with_suffix('.json').write_text(json.dumps(result))
