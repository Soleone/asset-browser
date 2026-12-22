r"""Headless UE 5.9 Lane 1 MetaHuman assembly, wardrobe attachment, and render script.

Run inside UnrealEditor.exe via:
  set UE_METAHUMAN_CONFIG=D:\path\to\config.json
  UnrealEditor.exe Project.uproject -unattended -nop4 -nosplash -ExecCmds="py D:/path/to/ue_metahuman.py"

Config JSON keys:
  character_name: str (asset name under /Game/Lane1/)
  preset: str (MetaHuman Core Data preset name, e.g. "Celeste", "Ada", "Vivian")
  hair: str | None (optional wardrobe item name, e.g. "WI_Hair_L_Straight")
  hair_color: str | dict | None ("blonde", "platinum", "brunette", "black", "red", or {"melanin": float, "redness": float})
  garment_fbx: str | None (Windows path to metahuman_base_skel garment FBX)
  garment_textures: dict | None ({"base_color": ..., "normal": ..., "roughness": ..., "metallic": ..., "ao": ...})
  hide_default_clothing: bool (default True when garment_fbx is set)
  out_dir: str (Windows path for rendered PNGs and summary.json)
"""
import json
import math
import os
import sys
import time
import traceback
import unreal

HAIR_COLOR_PRESETS = {
    "platinum": {"melanin": 0.04, "redness": 0.05},
    "blonde": {"melanin": 0.14, "redness": 0.03},
    "strawberry": {"melanin": 0.18, "redness": 0.65},
    "red": {"melanin": 0.28, "redness": 0.90},
    "brunette": {"melanin": 0.55, "redness": 0.25},
    "black": {"melanin": 0.95, "redness": 0.05},
}


def log(msg):
    unreal.log(f"[UE_METAHUMAN] {msg}")


def look_at_rot(src, dst):
    dx, dy, dz = dst.x - src.x, dst.y - src.y, dst.z - src.z
    horiz = math.hypot(dx, dy)
    return unreal.Rotator(0.0, math.degrees(math.atan2(dz, horiz)), math.degrees(math.atan2(dy, dx)))


def load_config():
    cfg_path = os.environ.get("UE_METAHUMAN_CONFIG") or (sys.argv[1] if len(sys.argv) > 1 else None)
    if not cfg_path or not os.path.exists(cfg_path):
        raise RuntimeError(f"Missing UE_METAHUMAN_CONFIG JSON file: {cfg_path}")
    with open(cfg_path, "r", encoding="utf-8") as f:
        return json.load(f)


def import_texture(filepath, dest_path, dest_name, is_normal=False, srgb=True):
    if not filepath or not os.path.exists(filepath):
        return None
    task = unreal.AssetImportTask()
    task.filename = filepath
    task.destination_path = dest_path
    task.destination_name = dest_name
    task.replace_existing = True
    task.automated = True
    task.save = True
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    tex = unreal.EditorAssetLibrary.load_asset(f"{dest_path}/{dest_name}")
    if tex is None:
        return None
    if is_normal:
        tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_NORMALMAP)
        tex.set_editor_property("srgb", False)
    else:
        tex.set_editor_property("srgb", srgb)
    unreal.EditorAssetLibrary.save_loaded_asset(tex, only_if_is_dirty=False)
    return tex


def build_garment_material(dest_path, mat_name, textures):
    full_path = f"{dest_path}/{mat_name}"
    if unreal.EditorAssetLibrary.does_asset_exist(full_path):
        unreal.EditorAssetLibrary.delete_asset(full_path)

    factory = unreal.MaterialFactoryNew()
    mat = unreal.AssetToolsHelpers.get_asset_tools().create_asset(mat_name, dest_path, unreal.Material, factory)
    mel = unreal.MaterialEditingLibrary
    tex_dest = f"{dest_path}/Textures"

    def wire(key, prop, x, y, is_normal=False, srgb=True, sampler_type=None):
        tex = import_texture(textures.get(key), tex_dest, f"T_{mat_name}_{key}", is_normal=is_normal, srgb=srgb)
        if tex is None:
            return False
        node = mel.create_material_expression(mat, unreal.MaterialExpressionTextureSample, x, y)
        node.texture = tex
        if sampler_type is not None:
            node.sampler_type = sampler_type
        mel.connect_material_property(node, "RGB" if prop in (unreal.MaterialProperty.MP_BASE_COLOR, unreal.MaterialProperty.MP_NORMAL) else "R", prop)
        return True

    wired = {}
    wired["base_color"] = wire("base_color", unreal.MaterialProperty.MP_BASE_COLOR, -400, -200, srgb=True)
    wired["normal"] = wire(
        "normal",
        unreal.MaterialProperty.MP_NORMAL,
        -400,
        50,
        is_normal=True,
        srgb=False,
        sampler_type=unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL,
    )
    wired["roughness"] = wire(
        "roughness",
        unreal.MaterialProperty.MP_ROUGHNESS,
        -400,
        300,
        srgb=False,
        sampler_type=unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR,
    )
    wired["metallic"] = wire(
        "metallic",
        unreal.MaterialProperty.MP_METALLIC,
        -400,
        520,
        srgb=False,
        sampler_type=unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR,
    )
    wired["ao"] = wire(
        "ao",
        unreal.MaterialProperty.MP_AMBIENT_OCCLUSION,
        -400,
        740,
        srgb=False,
        sampler_type=unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR,
    )

    mel.recompile_material(mat)
    unreal.EditorAssetLibrary.save_asset(full_path, only_if_is_dirty=False)
    return mat, wired


def import_garment_fbx(fbx_path, dest_path, asset_name, target_skeleton):
    full_path = f"{dest_path}/{asset_name}"
    if unreal.EditorAssetLibrary.does_asset_exist(full_path):
        unreal.EditorAssetLibrary.delete_asset(full_path)

    options = unreal.FbxImportUI()
    options.import_mesh = True
    options.import_textures = False
    options.import_materials = False
    options.import_as_skeletal = True
    options.mesh_type_to_import = unreal.FBXImportType.FBXIT_SKELETAL_MESH
    options.skeleton = target_skeleton

    task = unreal.AssetImportTask()
    task.filename = fbx_path
    task.destination_path = dest_path
    task.destination_name = asset_name
    task.replace_existing = True
    task.automated = True
    task.save = True
    task.options = options

    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    sm = unreal.EditorAssetLibrary.load_asset(full_path)
    if sm is None:
        raise RuntimeError(f"Failed to import garment FBX: {fbx_path}")
    return sm


def apply_hair_wardrobe(character, hair_name):
    if not hair_name:
        return None
    wi_name = hair_name if hair_name.startswith("WI_") else f"WI_{hair_name}"
    wi_path = f"/MetaHumanCharacter/Optional/Grooms/Bindings/Hair/{wi_name}"
    wi = unreal.EditorAssetLibrary.load_asset(wi_path)
    if wi is None:
        raise RuntimeError(f"Hair wardrobe item not found: {wi_path}")

    ic = character.internal_collection
    inst = ic.get_default_instance()
    item_key = ic.try_add_item_from_wardrobe_item("Hair", wi)
    inst.set_single_slot_selection("Hair", item_key)
    log(f"Applied hair wardrobe item {wi_path}")
    return wi_path


def apply_hair_color(actor, hair_color):
    if not hair_color:
        return {}
    if isinstance(hair_color, str):
        params = HAIR_COLOR_PRESETS.get(hair_color.lower())
        if params is None:
            raise RuntimeError(f"Unknown hair_color preset: {hair_color}")
    else:
        params = hair_color

    melanin = float(params.get("melanin", 0.14))
    redness = float(params.get("redness", 0.22))
    updated = {}

    for comp in actor.get_components_by_class(unreal.GroomComponent):
        cname = comp.get_name()
        low = cname.lower()
        if not any(k in low for k in ("hair", "eyebrow", "peachfuzz")):
            continue
        # Keep eyebrows slightly darker than pale blonde hair so they read naturally
        comp_mel = min(1.0, melanin + 0.14) if "eyebrow" in low else melanin
        comp_params = []
        for idx in range(comp.get_num_materials()):
            mat = comp.get_material(idx)
            if mat is None:
                continue
            mid = comp.create_dynamic_material_instance(idx, mat)
            if mid is None:
                continue
            mid.set_scalar_parameter_value("hairMelanin", comp_mel)
            mid.set_scalar_parameter_value("hairRedness", redness)
            mid.set_scalar_parameter_value("Ombre", 0.0)
            mid.set_scalar_parameter_value("Highlights", 0.0)
            mid.set_scalar_parameter_value("Region", 0.0)
            comp_params.append({"slot": idx, "hairMelanin": comp_mel, "hairRedness": redness})
        if comp_params:
            updated[cname] = comp_params
    return updated


def hide_default_garments(actor):
    hidden = []
    for comp in actor.get_components_by_class(unreal.PrimitiveComponent):
        cname = comp.get_name()
        low = cname.lower()
        if any(k in low for k in ("garment", "outfit", "cloth", "shirt", "short", "top", "bottom")):
            comp.set_visibility(False, True)
            comp.set_hidden_in_game(True)
            hidden.append(cname)
    return hidden


def import_manny_anim(fbx_path, dest_path):
    def find_pair():
        sm = None
        anim = None
        if unreal.EditorAssetLibrary.does_directory_exist(dest_path):
            for asset_path in unreal.EditorAssetLibrary.list_assets(dest_path, recursive=True, include_folder=False):
                obj = unreal.EditorAssetLibrary.load_asset(asset_path)
                if isinstance(obj, unreal.SkeletalMesh) and sm is None:
                    sm = obj
                elif isinstance(obj, unreal.AnimSequence) and anim is None:
                    anim = obj
        return sm, anim

    sm, anim = find_pair()
    if sm is not None and anim is not None:
        return sm, anim
    if unreal.EditorAssetLibrary.does_directory_exist(dest_path):
        unreal.EditorAssetLibrary.delete_directory(dest_path)
    options = unreal.FbxImportUI()
    options.import_mesh = True
    options.import_as_skeletal = True
    options.import_animations = True
    options.import_textures = False
    options.import_materials = False
    options.create_physics_asset = False
    options.mesh_type_to_import = unreal.FBXImportType.FBXIT_SKELETAL_MESH
    options.anim_sequence_import_data.set_editor_property("import_bone_tracks", True)
    options.anim_sequence_import_data.set_editor_property("remove_redundant_keys", False)

    task = unreal.AssetImportTask()
    task.filename = fbx_path
    task.destination_path = dest_path
    task.replace_existing = True
    task.automated = True
    task.save = True
    task.options = options
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])

    sm, anim = find_pair()
    if sm is None or anim is None:
        raise RuntimeError(f"Failed to import Manny mesh/anim from {fbx_path}")
    return sm, anim


def retarget_anim_to_metahuman(manny_sm, manny_anim, mh_body_sm):
    rtg = unreal.EditorAssetLibrary.load_asset("/MetaHumanCharacter/Animation/Retargeting/RTG_MH_IKRig")
    if rtg is None:
        raise RuntimeError("Missing /MetaHumanCharacter/Animation/Retargeting/RTG_MH_IKRig")
    stale = f"/Game/MH_{manny_anim.get_name()}"
    if unreal.EditorAssetLibrary.does_asset_exist(stale):
        unreal.EditorAssetLibrary.delete_asset(stale)
    anim_data = unreal.EditorAssetLibrary.find_asset_data(manny_anim.get_path_name())
    retargeted = unreal.IKRetargetBatchOperation.duplicate_and_retarget(
        assets_to_retarget=[anim_data],
        source_mesh=manny_sm,
        target_mesh=mh_body_sm,
        ik_retarget_asset=rtg,
        search="",
        replace="",
        prefix="MH_",
        suffix="",
    )
    if not retargeted:
        raise RuntimeError("IKRetargetBatchOperation returned no assets")
    out_anim = unreal.EditorAssetLibrary.load_asset(str(retargeted[0].package_name))
    if out_anim is None:
        raise RuntimeError(f"Failed to load retargeted anim: {retargeted[0].package_name}")
    return out_anim


def ensure_studio_lighting():
    actor_sub = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    actors = actor_sub.get_all_level_actors()
    dir_light = next((a for a in actors if a.get_class().get_name() == "DirectionalLight"), None)
    if dir_light is None:
        dir_light = unreal.EditorLevelLibrary.spawn_actor_from_class(
            unreal.DirectionalLight, unreal.Vector(0.0, 0.0, 300.0), unreal.Rotator(0.0, 0.0, 0.0)
        )
    dir_light.set_actor_rotation(look_at_rot(unreal.Vector(140, 220, 240), unreal.Vector(0, 0, 140)), False)
    dir_light.light_component.set_intensity(3.5)

    sky_light = next((a for a in actors if a.get_class().get_name() == "SkyLight"), None)
    if sky_light is None:
        sky_light = unreal.EditorLevelLibrary.spawn_actor_from_class(
            unreal.SkyLight, unreal.Vector(0.0, 0.0, 300.0), unreal.Rotator(0.0, 0.0, 0.0)
        )
        sky_light.light_component.set_editor_property("real_time_capture", True)
    sky_light.light_component.set_intensity(1.0)

    if not any(a.get_class().get_name() == "SkyAtmosphere" for a in actors):
        unreal.EditorLevelLibrary.spawn_actor_from_class(
            unreal.SkyAtmosphere, unreal.Vector(0.0, 0.0, 0.0), unreal.Rotator(0.0, 0.0, 0.0)
        )


def main():
    cfg = load_config()
    out_dir = cfg["out_dir"]
    os.makedirs(out_dir, exist_ok=True)
    char_name = cfg.get("character_name", "Lane1Character")
    preset = cfg.get("preset", "Celeste")
    pkg_root = f"/Game/Lane1/{char_name}"
    char_asset_path = f"{pkg_root}/{char_name}"

    summary = {
        "character_name": char_name,
        "preset": preset,
        "engine_version": unreal.SystemLibrary.get_engine_version(),
        "steps": {},
    }
    t0 = time.time()

    level_sub = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    level_sub.new_level(f"{pkg_root}/RenderMap")
    world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
    unreal.SystemLibrary.execute_console_command(world, "Interchange.FeatureFlags.Import.FBX 0")

    if unreal.EditorAssetLibrary.does_asset_exist(char_asset_path):
        unreal.EditorAssetLibrary.delete_asset(char_asset_path)
    src_preset = f"/MetaHumanCharacter/Optional/Presets/{preset}"
    if not unreal.EditorAssetLibrary.duplicate_asset(src_preset, char_asset_path):
        raise RuntimeError(f"Could not duplicate preset {src_preset} -> {char_asset_path}")

    mh_sub = unreal.get_editor_subsystem(unreal.MetaHumanCharacterEditorSubsystem)
    character = unreal.EditorAssetLibrary.load_asset(char_asset_path)
    if character is None or not mh_sub.try_add_object_to_edit(character):
        raise RuntimeError(f"Could not open MetaHumanCharacter for editing: {char_asset_path}")

    if cfg.get("hair"):
        summary["steps"]["hair"] = apply_hair_wardrobe(character, cfg["hair"])

    t_prev = time.time()
    mh_sub.assemble_for_preview(character=character)
    summary["steps"]["assemble_for_preview"] = {"seconds": round(time.time() - t_prev, 2)}

    actor = mh_sub.spawn_meta_human_actor(character, keep_transient=True)
    actor.set_actor_location(unreal.Vector(0.0, 0.0, 0.0), False, False)
    actor.set_actor_rotation(unreal.Rotator(0.0, 0.0, 0.0), False)

    sk_comps = actor.get_components_by_class(unreal.SkeletalMeshComponent)
    body_comp = next((c for c in sk_comps if "body" in c.get_name().lower()), sk_comps[0])
    face_comp = next((c for c in sk_comps if "face" in c.get_name().lower()), None)
    summary["steps"]["actor_components"] = [c.get_name() for c in actor.get_components_by_class(unreal.PrimitiveComponent)]

    if cfg.get("hair_color"):
        summary["steps"]["hair_color"] = apply_hair_color(actor, cfg["hair_color"])

    garment_fbx = cfg.get("garment_fbx")
    if cfg.get("hide_default_clothing", bool(garment_fbx)):
        summary["steps"]["hidden_default_garments"] = hide_default_garments(actor)

    outfit_comp = None
    hands_comp = None
    if garment_fbx:
        target_skel = body_comp.skeletal_mesh_asset.skeleton
        outfit_sm = import_garment_fbx(garment_fbx, pkg_root, f"SK_{char_name}_Garment", target_skel)
        outfit_actor = unreal.EditorLevelLibrary.spawn_actor_from_class(
            unreal.SkeletalMeshActor, unreal.Vector(0.0, 0.0, 0.0), unreal.Rotator(0.0, 0.0, 0.0)
        )
        outfit_comp = outfit_actor.skeletal_mesh_component
        outfit_comp.set_skeletal_mesh_asset(outfit_sm)
        outfit_comp.set_leader_pose_component(body_comp)
        if cfg.get("garment_textures"):
            mat, wired = build_garment_material(pkg_root, f"M_{char_name}_Garment", cfg["garment_textures"])
            for idx in range(outfit_comp.get_num_materials()):
                outfit_comp.set_material(idx, mat)
            summary["steps"]["garment_material"] = wired
        summary["steps"]["garment_attached"] = True

        hands_fbx = cfg.get("hands_fbx")
        if hands_fbx and os.path.exists(hands_fbx):
            body_mat = body_comp.get_material(0)
            body_comp.set_visibility(False, False)
            body_comp.visibility_based_anim_tick_option = unreal.VisibilityBasedAnimTickOption.ALWAYS_TICK_POSE_AND_REFRESH_BONES
            hands_sm = import_garment_fbx(hands_fbx, pkg_root, f"SK_{char_name}_Hands", target_skel)
            hands_actor = unreal.EditorLevelLibrary.spawn_actor_from_class(
                unreal.SkeletalMeshActor, unreal.Vector(0.0, 0.0, 0.0), unreal.Rotator(0.0, 0.0, 0.0)
            )
            hands_comp = hands_actor.skeletal_mesh_component
            hands_comp.set_skeletal_mesh_asset(hands_sm)
            hands_comp.set_leader_pose_component(body_comp)
            if body_mat is not None:
                for idx in range(hands_comp.get_num_materials()):
                    hands_comp.set_material(idx, body_mat)
            summary["steps"]["hands_only_body"] = True

    motion_anim = None
    motion_len = 0.0
    motion_fbx = cfg.get("motion_fbx")
    if motion_fbx and os.path.exists(motion_fbx):
        if face_comp is not None:
            face_comp.set_leader_pose_component(body_comp)
        for comp in (body_comp, outfit_comp, hands_comp, *sk_comps):
            if comp is not None:
                comp.set_update_animation_in_editor(True)
                comp.visibility_based_anim_tick_option = unreal.VisibilityBasedAnimTickOption.ALWAYS_TICK_POSE_AND_REFRESH_BONES
        manny_sm, manny_anim = import_manny_anim(motion_fbx, f"{pkg_root}/MannySource_{int(time.time())}")
        motion_anim = retarget_anim_to_metahuman(manny_sm, manny_anim, body_comp.skeletal_mesh_asset)
        motion_len = float(motion_anim.get_play_length())
        summary["steps"]["motion"] = {"fbx": motion_fbx, "play_length_s": round(motion_len, 3)}

    ensure_studio_lighting()

    head_tf = body_comp.get_socket_transform("head", unreal.RelativeTransformSpace.RTS_WORLD)
    hz = head_tf.translation.z
    log(f"head bone world z={hz:.2f}")

    rt = unreal.RenderingLibrary.create_render_target2d(
        world, 1024, 1024, unreal.TextureRenderTargetFormat.RTF_RGBA8_SRGB
    )
    cap_actor = unreal.EditorLevelLibrary.spawn_actor_from_class(
        unreal.SceneCapture2D, unreal.Vector(0, 220, 100), unreal.Rotator(0, 0, -90)
    )
    cap = cap_actor.capture_component2d
    cap.texture_target = rt
    cap.capture_source = unreal.SceneCaptureSource.SCS_FINAL_COLOR_LDR
    cap.capture_every_frame = False
    cap.capture_on_movement = False
    cap.always_persist_rendering_state = True
    pp = cap.post_process_settings
    pp.override_auto_exposure_bias = True
    pp.auto_exposure_bias = -0.3
    cap.post_process_settings = pp

    motion_fracs = [0.10, 0.35, 0.60, 0.85]
    state = {"ticks": 0, "start": time.time(), "stage": "warmup", "motion_idx": 0, "wait_ticks": 0, "handle": None, "done": False}

    def snap(filename, cam_loc, target_loc, fov):
        cap_actor.set_actor_location(cam_loc, False, False)
        cap_actor.set_actor_rotation(look_at_rot(cam_loc, target_loc), False)
        cap.fov_angle = fov
        cap.capture_scene()
        unreal.RenderingLibrary.export_render_target(world, rt, out_dir, filename)
        return os.path.exists(os.path.join(out_dir, filename))

    def finish_run(status="ok", error=None, tb=None):
        state["done"] = True
        summary["status"] = status
        if error:
            summary["error"] = error
        if tb:
            summary["traceback"] = tb
        if mh_sub.is_object_added_for_editing(character):
            mh_sub.remove_object_to_edit(character)
        summary["total_seconds"] = round(time.time() - t0, 2)
        with open(os.path.join(out_dir, "summary.json"), "w", encoding="utf-8") as f:
            json.dump(summary, f, indent=2)
        if state["handle"] is not None:
            unreal.unregister_slate_post_tick_callback(state["handle"])
        unreal.SystemLibrary.quit_editor()

    def on_tick(delta_seconds):
        if state["done"]:
            return
        state["ticks"] += 1
        elapsed = time.time() - state["start"]
        try:
            if state["stage"] == "warmup":
                if state["ticks"] < 30 or elapsed < 12.0:
                    if state["ticks"] % 10 == 0:
                        cap.capture_scene()
                    return
                if cfg.get("hair_color"):
                    summary["steps"]["hair_color"] = apply_hair_color(actor, cfg["hair_color"])
                cap.capture_scene()
                summary["steps"]["renders"] = {
                    "full_front": snap("full_front.png", unreal.Vector(0.0, 255.0, hz * 0.58), unreal.Vector(0.0, 0.0, hz * 0.55), 42.0),
                    "full_34": snap("full_34.png", unreal.Vector(135.0, 225.0, hz * 0.58), unreal.Vector(0.0, 0.0, hz * 0.55), 42.0),
                    "head_front": snap("head_front.png", unreal.Vector(0.0, 62.0, hz + 5.0), unreal.Vector(0.0, 0.0, hz + 4.0), 32.0),
                    "head_34": snap("head_34.png", unreal.Vector(34.0, 52.0, hz + 6.0), unreal.Vector(0.0, 0.0, hz + 4.0), 32.0),
                }
                summary["steps"]["warmup"] = {"ticks": state["ticks"], "seconds": round(elapsed, 2)}
                if motion_anim is None:
                    finish_run("ok")
                    return
                for key in level_sub.get_viewport_config_keys():
                    level_sub.editor_set_viewport_realtime(True, key)
                state["stage"] = "motion"
                state["motion_idx"] = 0
                state["wait_ticks"] = 0
                return

            if state["stage"] == "motion":
                idx = state["motion_idx"]
                if idx >= len(motion_fracs):
                    finish_run("ok")
                    return
                t_pos = motion_fracs[idx] * motion_len
                if state["wait_ticks"] == 0:
                    body_mesh = body_comp.skeletal_mesh_asset
                    body_comp.set_update_animation_in_editor(True)
                    body_comp.animation_data = unreal.SingleAnimationPlayData(
                        anim_to_play=motion_anim,
                        saved_looping=True,
                        saved_playing=False,
                        saved_position=t_pos,
                        saved_play_rate=0.0,
                    )
                    body_comp.set_animation_mode(unreal.AnimationMode.ANIMATION_SINGLE_NODE, True)
                    # Force synchronous bone/socket evaluation at saved_position even when the editor window is unfocused.
                    body_comp.set_skeletal_mesh_asset(None)
                    body_comp.set_skeletal_mesh_asset(body_mesh)
                    for follower in (face_comp, outfit_comp, hands_comp):
                        if follower is not None:
                            follower.set_leader_pose_component(body_comp, force_update=True)
                    state["wait_ticks"] = 1
                    state["pose_start"] = time.time()
                    return
                if state["wait_ticks"] < 6 or (time.time() - state["pose_start"]) < 0.2:
                    state["wait_ticks"] += 1
                    cap.capture_scene()
                    return
                pelvis = body_comp.get_socket_transform("pelvis", unreal.RelativeTransformSpace.RTS_WORLD).translation
                hand_r = body_comp.get_socket_transform("hand_r", unreal.RelativeTransformSpace.RTS_WORLD).translation
                log(f"motion_{idx} t={t_pos:.2f} pos={body_comp.get_position():.2f} pelvis=({pelvis.x:.1f},{pelvis.y:.1f},{pelvis.z:.1f}) hand_r=({hand_r.x:.1f},{hand_r.y:.1f},{hand_r.z:.1f})")
                target = unreal.Vector(pelvis.x, pelvis.y, 92.0)
                cam = unreal.Vector(pelvis.x + 150.0, pelvis.y + 215.0, 108.0)
                summary["steps"]["renders"][f"motion_{idx}"] = snap(f"motion_{idx}.png", cam, target, 42.0)
                summary["steps"]["motion"].setdefault("frames", []).append({
                    "frame": f"motion_{idx}",
                    "time_s": round(t_pos, 3),
                    "pelvis": [round(pelvis.x, 1), round(pelvis.y, 1), round(pelvis.z, 1)],
                })
                state["motion_idx"] += 1
                state["wait_ticks"] = 0
        except Exception as exc:
            finish_run("error", str(exc), traceback.format_exc())

    state["handle"] = unreal.register_slate_post_tick_callback(on_tick)
    log("Registered slate post-tick callback")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        unreal.log_error(f"[UE_METAHUMAN] Fatal error: {exc}\n{traceback.format_exc()}")
        unreal.SystemLibrary.quit_editor()
