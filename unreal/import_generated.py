"""Imports generated meshes, motions and sounds into the open editor, ready to place.

fetch sends this file with a call to run(items) appended; each item is {"fbx", "to", "kind"} plus "material", the
shared material's path, and "sockets" for meshes, "skeleton" and "postProcess" for characters, "clips" for creatures, or "skeleton" and
"poses" for motions. A sound has "sound", its WAV, instead of "fbx". Runs inside the project's editor through MCP and saves what it imports.
"""
from contextlib import contextmanager
from hashlib import sha256
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory

import unreal

# Exports pack occlusion, roughness and metallic into one map. Older ones and MetaHuman garments have them apart.
PACKED = ("BaseColor", "Normal", "ORM")
APART = ("BaseColor", "Normal", "Roughness", "Metallic")
# Not every mesh glows, and older ones have no occlusion.
OPTIONAL_CHANNELS = ("AmbientOcclusion", "Emissive")
SRGB = ("BaseColor", "Emissive")


def complete(channels):
    return set(PACKED) <= set(channels) or set(APART) <= set(channels)


def shared_material(path):
    """The one material behind every generated asset of a project, so a change to it shows on all of them. Made once,
    then left as it is. Interchange's own Phong parent reads roughness as shininess and drops metallic."""
    if unreal.EditorAssetLibrary.does_asset_exist(path):
        return unreal.load_asset(path)
    folder, name = path.rsplit("/", 1)
    material = unreal.AssetToolsHelpers.get_asset_tools().create_asset(name, folder, unreal.Material, unreal.MaterialFactoryNew())
    try:
        build_material(material)
        errors = unreal.MaterialEditingLibrary.recompile_material(material)
        if errors:
            raise RuntimeError(f"Could not compile {path}: {errors}")
        if not unreal.EditorAssetLibrary.save_loaded_asset(material):
            raise RuntimeError(f"Could not save {path}")
    except Exception:
        # Else the next import would take the broken one.
        unreal.EditorAssetLibrary.delete_asset(path)
        raise
    return material


def build_material(material):
    # Generated shells keep small gaps, which one-sided materials show as holes.
    # Without the shaders for its kind of mesh, the first draw after a restart can use the checkerboard fallback.
    for setting in ("two_sided", "used_with_skeletal_mesh", "used_with_nanite"):
        material.set_editor_property(setting, True)
    # Only counts for wings, the one thing that is translucent.
    material.set_editor_property("translucency_lighting_mode", unreal.TranslucencyLightingMode.TLM_SURFACE_PER_PIXEL_LIGHTING)
    edit = unreal.MaterialEditingLibrary
    prop = unreal.MaterialProperty
    sampler = unreal.MaterialSamplerType
    rows = iter(range(0, 9999, 260))

    def node(kind, column, **values):
        made = edit.create_material_expression(material, getattr(unreal, "MaterialExpression" + kind), column, next(rows))
        for key, value in values.items():
            made.set_editor_property(key, value)
        return made

    def link(source, output, target, name=""):
        connect = edit.connect_material_property if isinstance(target, prop) else edit.connect_material_expressions
        if not connect(source, output, *((target,) if isinstance(target, prop) else (target, name))):
            raise RuntimeError(f"Could not connect {target} in {material.get_name()}")

    def texture(channel):
        kind, default = ((sampler.SAMPLERTYPE_NORMAL, "EngineMaterials/FlatNormal") if channel == "Normal"
                         else (sampler.SAMPLERTYPE_COLOR, "EngineResources/Gray") if channel in SRGB
                         else (sampler.SAMPLERTYPE_LINEAR_COLOR, "EngineMaterials/BaseFlattenLinearColor"))
        return node("TextureSampleParameter2D", -900, parameter_name=channel, sampler_type=kind,
                    texture=unreal.load_asset("/Engine/" + default))

    def switch(name, on, off):
        made = node("StaticSwitchParameter", -400, parameter_name=name)
        link(*on, made, "True")
        link(*off, made, "False")
        return made

    base = texture("BaseColor")
    link(base, "RGB", prop.MP_BASE_COLOR)
    # Only counts where dress makes it masked, for glass. Anti-aliasing blends the pattern of dots into see-through, which
    # unlike a translucent material works with Nanite, shadows and lights as everything else does.
    dither = node("MaterialFunctionCall", -650, material_function=unreal.load_asset(
        "/Engine/Functions/Engine_MaterialFunctions02/Utility/DitherTemporalAA"))
    link(base, "A", dither, "Alpha Threshold")
    link(dither, "Result", prop.MP_OPACITY_MASK)
    link(base, "A", prop.MP_OPACITY)
    link(texture("Normal"), "RGB", prop.MP_NORMAL)
    packed = texture("ORM")
    occlusion = switch("Occluded", (texture("AmbientOcclusion"), "R"), (node("Constant", -900, r=1), ""))
    for channel, source, target in (("R", (occlusion, ""), prop.MP_AMBIENT_OCCLUSION),
                                    ("G", (texture("Roughness"), "R"), prop.MP_ROUGHNESS),
                                    ("B", (texture("Metallic"), "R"), prop.MP_METALLIC)):
        link(switch("Packed", (packed, channel), source), "", target)
    glow = node("Multiply", -650)
    link(texture("Emissive"), "RGB", glow, "A")
    link(node("ScalarParameter", -900, parameter_name="GlowStrength", default_value=1), "", glow, "B")
    link(switch("Glows", (glow, ""), (node("Constant3Vector", -900), "")), "", prop.MP_EMISSIVE_COLOR)


def dress(instance, parent, textures, item):
    edit = unreal.MaterialEditingLibrary
    edit.clear_all_material_instance_parameters(instance)
    edit.set_material_instance_parent(instance, parent)
    for channel in {*PACKED, *APART, *OPTIONAL_CHANNELS} & textures.keys():
        edit.set_material_instance_texture_parameter_value(instance, channel, textures[channel])
    for switch, channel in (("Packed", "ORM"), ("Occluded", "AmbientOcclusion"), ("Glows", "Emissive")):
        if channel in textures:
            edit.set_material_instance_static_switch_parameter_value(instance, switch, True)
    if "Emissive" in textures:
        edit.set_material_instance_scalar_parameter_value(instance, "GlowStrength", item.get("glow") or 1)
    # The alpha of the colors says how see-through glass and an insect's wings are.
    blend = (unreal.BlendMode.BLEND_TRANSLUCENT if instance.get_name().endswith("_Wings")
             else unreal.BlendMode.BLEND_MASKED if item.get("glass") else unreal.BlendMode.BLEND_OPAQUE)
    overrides = instance.get_editor_property("base_property_overrides")
    overrides.set_editor_property("override_blend_mode", blend != unreal.BlendMode.BLEND_OPAQUE)
    overrides.set_editor_property("blend_mode", blend)
    instance.set_editor_property("base_property_overrides", overrides)
    edit.update_material_instance(instance)


def plain_material(folder):
    """The parent of a creature's mouth, teeth and tongue, which have a color and no textures."""
    material = unreal.AssetToolsHelpers.get_asset_tools().create_asset(
        "M_GeneratedPlain", folder, unreal.Material, unreal.MaterialFactoryNew())
    material.set_editor_property("two_sided", True)
    material.set_editor_property("used_with_skeletal_mesh", True)
    edit = unreal.MaterialEditingLibrary
    for name, node, target in (("Color", unreal.MaterialExpressionVectorParameter, unreal.MaterialProperty.MP_BASE_COLOR),
                               ("Roughness", unreal.MaterialExpressionScalarParameter, unreal.MaterialProperty.MP_ROUGHNESS)):
        value = edit.create_material_expression(material, node, -400, 0 if name == "Color" else 300)
        value.set_editor_property("parameter_name", name)
        edit.connect_material_property(value, "", target)
    if errors := edit.recompile_material(material):
        raise RuntimeError(f"Could not compile {folder}/M_GeneratedPlain: {errors}")
    return material


def recolor(instance, parent):
    values = {str(v.parameter_info.name): v.parameter_value
              for kind in ("vector", "scalar") for v in instance.get_editor_property(f"{kind}_parameter_values")}
    edit = unreal.MaterialEditingLibrary
    edit.set_material_instance_parent(instance, parent)
    edit.set_material_instance_vector_parameter_value(instance, "Color", values["DiffuseColor"])
    # Blender writes roughness as shininess.
    edit.set_material_instance_scalar_parameter_value(instance, "Roughness", 1 - math.sqrt(values["Shininess"]) / 10)
    edit.update_material_instance(instance)


def fix_materials(item):
    # Each generated mesh imports into its own fresh folder with one textured material and one set of textures.
    assets = [unreal.EditorAssetLibrary.load_asset(p) for p in unreal.EditorAssetLibrary.list_assets(item["to"], recursive=True)]
    textures = {a.get_name().rsplit("_", 1)[-1]: a for a in assets if isinstance(a, unreal.Texture2D)}
    if "Normal" in textures:
        # Blender bakes OpenGL normal maps; Unreal reads DirectX ones.
        textures["Normal"].set_editor_property("flip_green_channel", True)
    instances = [a for a in assets if isinstance(a, unreal.MaterialInstanceConstant)]
    if complete(textures):
        for name in textures.keys() - {*SRGB}:
            textures[name].set_editor_property("srgb", False)
        parent = shared_material(item["material"])
        plain = None
        for instance in instances:
            if "clips" in item and not instance.get_editor_property("texture_parameter_values"):
                plain = plain or plain_material(item["to"])
                recolor(instance, plain)
            else:
                dress(instance, parent, textures, item)
        return True
    # Older exports have just base color and normals. Keep their Phong parent.
    for instance in instances:
        overrides = instance.get_editor_property("base_property_overrides")
        overrides.set_editor_property("override_two_sided", True)
        overrides.set_editor_property("two_sided", True)
        instance.set_editor_property("base_property_overrides", overrides)
        unreal.MaterialEditingLibrary.update_material_instance(instance)
    return False


def bind_pose_warning(log, start, fbx):
    # Interchange reports this fallback only in the editor log, not on AssetImportTask.
    try:
        with log.open("rb") as stream:
            stream.seek(start)
            for line in stream:
                text = line.decode("utf-8", errors="replace").replace("\\", "/").lower()
                if fbx.replace("\\", "/").lower() in text and "invalid bind poses" in text:
                    return "Unreal reported invalid bind poses. Check the time zero pose and animation."
    except OSError:
        return "Could not check bind poses. Review the Unreal Output Log."
    return None


def record_import(saved, folder, item, mesh_name, slot, nanite):
    # Only claim an exact, self-contained generated package set. Never adopt adjacent user content.
    if not slot.startswith('M_') or not slot[2:]:
        raise ValueError('Unexpected generated material slot')
    if mesh_name == slot:
        raise ValueError('Generated packages need names of their own')
    packages = list(folder.iterdir())
    channels = {c for c in (*PACKED, *APART, *OPTIONAL_CHANNELS) if folder / f'T_{slot[2:]}_{c}.uasset' in packages}
    names = {mesh_name, slot, *(f'T_{slot[2:]}_{channel}' for channel in channels)}
    if (not complete(channels) or {p.name for p in packages} != {name + '.uasset' for name in names}
            or any(p.is_symlink() or not p.is_file() for p in packages)):
        raise ValueError('Unexpected generated package set')
    receipt = {key: item[key] for key in ('masterId', 'sha256', 'to', 'kind')}
    if item['kind'] == 'skeletal-mesh':
        receipt.update(skeleton=item['skeleton'], postProcess=item.get('postProcess'))
    receipt.update(version=2, mesh=mesh_name, slot=slot, nanite=nanite,
                   packages={p.name: sha256(p.read_bytes()).hexdigest() for p in packages})
    store = saved / 'Supplydrop' / 'Imports'
    store.mkdir(parents=True, exist_ok=True)
    target = store / (sha256(item['to'].encode()).hexdigest() + '.json')
    with TemporaryDirectory(dir=store) as staging:
        temp = Path(staging) / target.name
        temp.write_text(json.dumps(receipt, indent=2), encoding='utf8')
        temp.replace(target)


def _import_mh_texture(filepath, dest_path, dest_name, is_normal=False, srgb=True):
    if not filepath or not Path(filepath).exists():
        return None
    task = unreal.AssetImportTask()
    task.filename = filepath
    task.destination_path = dest_path
    task.destination_name = dest_name
    task.replace_existing = True
    task.automated = True
    task.save = False
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    tex = unreal.EditorAssetLibrary.load_asset(f"{dest_path}/{dest_name}")
    if tex is None:
        return None
    if is_normal:
        tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_NORMALMAP)
        tex.set_editor_property("flip_green_channel", True)
        tex.set_editor_property("srgb", False)
    else:
        tex.set_editor_property("srgb", srgb)
    return tex


@contextmanager
def older_fbx_importer():
    """Unreal's importer from before Interchange, only for this import: the project and other meshes keep theirs."""
    flag = "Interchange.FeatureFlags.Import.FBX"
    before = unreal.SystemLibrary.get_console_variable_bool_value(flag)
    world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
    unreal.SystemLibrary.execute_console_command(world, f"{flag} 0")
    try:
        yield
    finally:
        unreal.SystemLibrary.execute_console_command(world, f"{flag} {int(before)}")


def check_pose(pose, expected, when):
    if {str(name) for name in pose.get_bone_names()} != set(expected):
        raise RuntimeError("The project's characterSkeleton does not have the bones of UE5 Manny")
    for bone, (x, y, z, *turn) in expected.items():
        found = pose.get_bone_pose(bone, unreal.AnimPoseSpaces.WORLD)
        at, q = found.translation, found.rotation
        off = math.dist((at.x, at.y, at.z), (x, y, z))
        turned = 2 * math.degrees(math.acos(min(1, abs(sum(a * b for a, b in zip((q.x, q.y, q.z, q.w), turn))))))
        if off > 0.1 or turned > 0.5:
            raise RuntimeError(f"The motion does not fit the project's characterSkeleton: {bone} is {off:.1f} cm "
                               f"and {turned:.1f} degrees off {when}")


def check_motion(clip, skeleton, expected):
    """Every bone has to be where the motion has it, on every frame and at rest. A skeleton with another rest pose plays
    the clip all the same, but bends its characters' skin."""
    check_pose(unreal.AnimPoseExtensions.get_reference_pose(skeleton), expected["rest"], "at rest")
    fps, frames = expected["fps"], expected["frames"]
    seconds = (len(frames) - 1) / fps
    if abs(clip.get_play_length() - seconds) > 1e-3:
        raise RuntimeError(f"The motion is {clip.get_play_length():.2f} s long in Unreal instead of {seconds:.2f} s")
    options = unreal.AnimPoseEvaluationOptions()
    options.set_editor_property("evaluation_type", unreal.AnimDataEvalType.SOURCE)
    for index, frame in enumerate(frames):
        check_pose(unreal.AnimPoseExtensions.get_anim_pose_at_time(clip, index / fps, options), frame, f"at {index / fps:.2f} s")


def travels(frames):
    """Whether it goes anywhere: standing still sways by a few centimeters."""
    start = frames[0]["root"][:2]
    return any(math.dist(start, frame["root"][:2]) > 30 for frame in frames)


def import_motion(item):
    """Import a motion onto the project's Manny skeleton, or nothing at all when it does not play as it should."""
    skeleton = unreal.load_asset(item["skeleton"])
    if not skeleton:
        raise RuntimeError(f"Could not load character skeleton {item['skeleton']}")
    ui = unreal.FbxImportUI()
    ui.automated_import_should_detect_type = False
    ui.mesh_type_to_import = unreal.FBXImportType.FBXIT_ANIMATION
    ui.skeleton = skeleton
    ui.import_mesh = False
    ui.import_animations = True
    ui.import_materials = False
    ui.import_textures = False
    task = unreal.AssetImportTask()
    task.filename = item["fbx"]
    task.destination_path = item["to"]
    task.automated = True
    task.save = False
    task.options = ui
    try:
        with older_fbx_importer():
            unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
        imported = [str(path) for path in task.imported_object_paths]
        clips = [unreal.load_asset(path) for path in imported]
        if len(clips) != 1 or not isinstance(clips[0], unreal.AnimSequence):
            raise RuntimeError(f"Expected one animation from {item['fbx']}, got {imported or 'nothing'}; see the Output Log")
        poses = json.loads(Path(item["poses"]).read_text())
        check_motion(clips[0], skeleton, poses)
        # Set after the check, which reads the travel. Locked like Epic's own walks, the clip stays in place until the game
        # moves the character. Root motion moves it by the clip, but would hold a walking character still for a gesture.
        clips[0].set_editor_property("force_root_lock", True)
        clips[0].set_editor_property("enable_root_motion", travels(poses["frames"]))
        if not unreal.EditorAssetLibrary.save_loaded_asset(clips[0], only_if_is_dirty=False):
            raise RuntimeError(f"Could not save {item['to']}")
    except Exception:
        # import_one made sure this folder is new, so all of it is ours.
        unreal.EditorAssetLibrary.delete_directory(item["to"])
        raise
    return {"to": item["to"], "assets": imported, "warnings": []}


def import_sound(item):
    task = unreal.AssetImportTask()
    task.filename = item["sound"]
    task.destination_path = item["to"]
    task.destination_name = item["to"].rsplit("/", 1)[-1]
    task.automated = True
    task.save = False
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    imported = [str(path) for path in task.imported_object_paths]
    if len(imported) != 1 or not isinstance(unreal.load_asset(imported[0]), unreal.SoundWave):
        raise RuntimeError(f"Expected one sound from {item['sound']}, got {imported or 'nothing'}; see the Output Log")
    if not unreal.EditorAssetLibrary.save_directory(item["to"]):
        raise RuntimeError(f"Could not save {item['to']}")
    return {"to": item["to"], "assets": imported, "warnings": []}


def name_clips(item, mesh):
    """Names every sequence that came in after its mesh and clip, or fails when one is missing."""
    library = unreal.EditorAssetLibrary
    found = [a for a in map(library.load_asset, library.list_assets(item["to"])) if isinstance(a, unreal.AnimSequence)]
    clips = {clip: next((a for a in found if a.get_name() == mesh.get_name() + clip), None) for clip in item["clips"]}
    if missing := [clip for clip, asset in clips.items() if not asset]:
        raise RuntimeError(f"Unreal did not import {', '.join(missing)} from {item['fbx']}; see the Output Log")
    for clip, asset in clips.items():
        library.rename_loaded_asset(asset, f"{item['to']}/{mesh.get_name()}_{clip}")


def import_metahuman_garment(item):
    """Import a UE 5.9 MetaHuman preset + AI-generated garment/hands onto metahuman_base_skel."""
    to = item["to"]
    name = to.rsplit("/", 1)[-1]
    mh = item.get("metahuman") or {}
    preset = mh.get("preset") or "Celeste"
    hair = mh.get("hair")

    char_path = f"{to}/MH_{name}"
    src_preset = f"/MetaHumanCharacter/Optional/Presets/{preset}"
    if not unreal.EditorAssetLibrary.duplicate_asset(src_preset, char_path):
        raise RuntimeError(f"Could not duplicate MetaHuman preset {src_preset} (enable MetaHumanCharacter plugin and Core Data)")

    mh_sub = unreal.get_editor_subsystem(unreal.MetaHumanCharacterEditorSubsystem)
    character = unreal.EditorAssetLibrary.load_asset(char_path)
    if character is None or not mh_sub.try_add_object_to_edit(character):
        raise RuntimeError(f"Could not open MetaHumanCharacter {char_path}")

    imported = [char_path]
    warnings = []
    actor = None
    try:
        if hair:
            wi_name = hair if hair.startswith("WI_") else f"WI_{hair}"
            wi = unreal.EditorAssetLibrary.load_asset(f"/MetaHumanCharacter/Optional/Grooms/Bindings/Hair/{wi_name}")
            if wi is not None:
                ic = character.internal_collection
                key = ic.try_add_item_from_wardrobe_item("Hair", wi)
                ic.get_default_instance().set_single_slot_selection("Hair", key)
            else:
                warnings.append(f"Hair wardrobe item {wi_name} not found; kept preset default hair.")

        mh_sub.assemble_for_preview(character=character)
        actor = mh_sub.spawn_meta_human_actor(character, keep_transient=True)
        sk_comps = actor.get_components_by_class(unreal.SkeletalMeshComponent)
        body_comp = next((c for c in sk_comps if "body" in c.get_name().lower()), sk_comps[0])
        target_skel = body_comp.skeletal_mesh_asset.skeleton
    finally:
        if actor is not None:
            unreal.EditorLevelLibrary.destroy_actor(actor)
        if mh_sub.is_object_added_for_editing(character):
            mh_sub.remove_object_to_edit(character)

    def import_skm(fbx_path, asset_name):
        ui = unreal.FbxImportUI()
        ui.import_mesh = True
        ui.import_as_skeletal = True
        ui.mesh_type_to_import = unreal.FBXImportType.FBXIT_SKELETAL_MESH
        ui.skeleton = target_skel
        ui.import_animations = False
        ui.import_materials = False
        ui.import_textures = False
        ui.create_physics_asset = False
        task = unreal.AssetImportTask()
        task.filename = fbx_path
        task.destination_path = to
        task.destination_name = asset_name
        task.replace_existing = True
        task.automated = True
        task.save = False
        task.options = ui
        with older_fbx_importer():
            unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
        sm = unreal.EditorAssetLibrary.load_asset(f"{to}/{asset_name}")
        if sm is None:
            raise RuntimeError(f"Could not import {asset_name} from {fbx_path}")
        imported.append(f"{to}/{asset_name}")
        return sm

    garment_sm = import_skm(item["fbx"], f"SK_{name}_Garment")
    if item.get("handsFbx") and Path(item["handsFbx"]).exists():
        import_skm(item["handsFbx"], f"SK_{name}_Hands")

    tex_files = item.get("textures") or {}
    if tex_files:
        tex_dest = f"{to}/Textures"
        channel_map = [
            ("base_color", "BaseColor", False, True),
            ("normal", "Normal", True, False),
            ("roughness", "Roughness", False, False),
            ("metallic", "Metallic", False, False),
            ("ao", "AmbientOcclusion", False, False),
        ]
        loaded = {}
        for key, pbr_name, is_normal, srgb in channel_map:
            tex = _import_mh_texture(tex_files.get(key), tex_dest, f"T_{name}_{pbr_name}", is_normal=is_normal, srgb=srgb)
            if tex is not None:
                loaded[pbr_name] = tex
                imported.append(f"{tex_dest}/T_{name}_{pbr_name}")
        if complete(loaded):
            mat = unreal.AssetToolsHelpers.get_asset_tools().create_asset(
                f"MI_{name}", to, unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
            dress(mat, shared_material(item["material"]), loaded, item)
            slots = garment_sm.get_editor_property("materials")
            for slot in slots:
                slot.set_editor_property("material_interface", mat)
            garment_sm.set_editor_property("materials", slots)
            imported.append(f"{to}/MI_{name}")
        else:
            warnings.append("Missing unpacked PBR textures; garment imported without PBR material.")

    if not unreal.EditorAssetLibrary.save_directory(to):
        raise RuntimeError(f"Could not save {to}")
    return {"to": to, "assets": imported, "nanite": False, "warnings": warnings}


def add_sockets(mesh, sockets):
    """Where a character wears and holds things, or how an item is worn and held."""
    maths = unreal.MathLibrary
    for socket in sockets:
        place = unreal.Transform(unreal.Vector(*socket["at"]), maths.make_rot_from_zx(unreal.Vector(*socket["up"]), unreal.Vector(*socket["out"])),
                                 unreal.Vector(*[socket["scale"]] * 3))
        if "bone" in socket:
            editor = unreal.get_editor_subsystem(unreal.SkeletalMeshEditorSubsystem)
            bone = editor.get_reference_pose_bone_transform(mesh, socket["bone"], True)
            editor.add_socket(mesh, socket["name"], socket["bone"], maths.make_relative_transform(place, bone))
            continue
        made = unreal.new_object(unreal.StaticMeshSocket, mesh)
        # Python can't set the name directly: it is read-only outside C++.
        unreal.SystemLibrary.get_default_object().call_method("SetNamePropertyByName", (made, "SocketName", socket["name"]))
        made.set_editor_property("relative_location", place.translation)
        made.set_editor_property("relative_rotation", place.rotation.rotator())
        made.set_editor_property("relative_scale", place.scale3d)
        mesh.add_socket(made)


def import_one(item):
    paths = unreal.Paths
    folder = Path(paths.convert_relative_path_to_full(paths.project_content_dir())) / item['to'].removeprefix('/Game/')
    saved = Path(paths.convert_relative_path_to_full(paths.project_saved_dir()))
    pending = saved / 'Supplydrop' / 'Imports' / (sha256(item['to'].encode()).hexdigest() + '.pending')
    if pending.exists():
        raise RuntimeError('Recover the interrupted update before importing this mesh.')
    if folder.exists() or unreal.EditorAssetLibrary.list_assets(item['to'], recursive=True):
        raise RuntimeError(f"{item['to']} already exists. Fetch will not overwrite it.")
    if item["kind"] == "sound":
        return import_sound(item)
    if item.get('sha256') and sha256(Path(item['fbx']).read_bytes()).hexdigest() != item['sha256']:
        raise RuntimeError('FBX changed since planning. Check the master and plan the import again.')
    if item.get('assembly') == 'metahuman-garment':
        return import_metahuman_garment(item)
    if item["kind"] == "animation":
        return import_motion(item)
    task = unreal.AssetImportTask()
    task.filename = item["fbx"]
    task.destination_path = item["to"]
    task.automated = True
    task.save = False
    if item["kind"] == "skeletal-mesh":
        ui = unreal.FbxImportUI()
        ui.import_mesh = True
        ui.import_as_skeletal = True
        ui.mesh_type_to_import = unreal.FBXImportType.FBXIT_SKELETAL_MESH
        # A creature brings a skeleton of its own.
        ui.import_animations = "clips" in item
        if not ui.import_animations:
            ui.skeleton = unreal.load_asset(item["skeleton"])
            if not ui.skeleton:
                raise RuntimeError(f"Could not load character skeleton {item['skeleton']}")
        ui.import_materials = True
        ui.import_textures = True
        ui.create_physics_asset = False
        task.options = ui
    log_dir = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_log_dir()))
    log = log_dir / Path(unreal.Paths.get_project_file_path()).with_suffix(".log").name
    start = log.stat().st_size if log.is_file() else 0
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    imported = [str(path) for path in task.imported_object_paths]
    if not imported:
        raise RuntimeError(f"Unreal imported nothing from {item['fbx']}; see the Output Log")
    warnings = []
    expected = unreal.SkeletalMesh if item["kind"] == "skeletal-mesh" else unreal.StaticMesh
    meshes = [asset for asset in map(unreal.load_asset, imported) if isinstance(asset, expected)]
    if len(meshes) != 1:
        raise RuntimeError(f"Expected one {item['kind']} in {item['to']}, got {len(meshes)}")
    mesh = meshes[0]
    override = item.get('nanite', 'inherit')
    if override != 'inherit':
        if not isinstance(mesh, unreal.StaticMesh) or override not in ('on', 'off'):
            raise RuntimeError('Only generated static meshes support Nanite overrides')
        editor = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)
        settings = editor.get_nanite_settings(mesh)
        settings.set_editor_property('enabled', override == 'on')
        editor.set_nanite_settings(mesh, settings, True)
        if editor.get_nanite_settings(mesh).get_editor_property('enabled') != (override == 'on'):
            raise RuntimeError('Unreal did not apply the requested Nanite setting')
    pbr = fix_materials(item)
    if not pbr:
        warnings.append("Missing PBR textures; kept the imported material parent.")
    if "clips" in item:
        name_clips(item, mesh)
        imported = list(unreal.EditorAssetLibrary.list_assets(item["to"]))
    if item.get("postProcess"):
        # Imported meshes get no post-process graph, so wrist rolls in clips twist the forearms into a ribbon.
        post = unreal.load_asset(item["postProcess"]).generated_class()
        mesh.set_editor_property("post_process_anim_blueprint", post)
    add_sockets(mesh, item.get("sockets") or [])
    if not unreal.EditorAssetLibrary.save_directory(item["to"]):
        raise RuntimeError(f"Could not save {item['to']}")
    if item["kind"] == "skeletal-mesh":
        warning = bind_pose_warning(log, start, item["fbx"])
        if warning:
            warnings.append(warning)
    nanite = mesh.get_editor_property("nanite_settings").get_editor_property("enabled")
    # shortcut: the baseline fits a mesh with one material, so a creature can't be updated in place yet.
    if pbr and "clips" not in item and item.get('masterId') and item.get('sha256'):
        try:
            slots = mesh.get_editor_property('static_materials' if isinstance(mesh, unreal.StaticMesh) else 'materials')
            if len(slots) != 1:
                raise ValueError('Expected one generated material slot')
            record_import(saved, folder, item, mesh.get_name(), str(slots[0].get_editor_property('material_slot_name')), nanite)
        except (OSError, ValueError, RuntimeError) as error:
            warnings.append(f'Imported, but could not record a baseline for reimport: {error}')
    return {"to": item["to"], "assets": imported, "nanite": nanite, "warnings": warnings}


def run(items):
    return {"imported": [import_one(item) for item in items]}
