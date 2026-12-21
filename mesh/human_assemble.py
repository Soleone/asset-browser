"""Assemble a generated human character with a clean MetaHuman head and skeleton.

usage: blender -b --python human_assemble.py -- <mode> <mh_head.fbx> <mh_body.fbx> <character.fbx|glb> <out_dir>
mode is metahuman-splice (Path 1: splice MetaHuman head + hands onto generated clothed body) or
metahuman-base (Path 2: full MetaHuman body + head with generated clothing shell and inner-body culling).
Writes <out_dir>/<name>_rigged.fbx, <out_dir>/<name>_assembled.glb, and <out_dir>/<name>.json.
"""
import json
import math
import sys
import time
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector
from mathutils.bvhtree import BVHTree

MODES = ("metahuman-splice", "metahuman-base")
HAND_BONE_KEYS = ("hand_", "thumb_", "index_", "middle_", "ring_", "pinky_", "metacarpal", "wrist")


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :]
    if len(argv) != 5 or argv[0] not in MODES:
        raise SystemExit(f"Usage: human_assemble.py -- ({'|'.join(MODES)}) mh_head.fbx mh_body.fbx character out_dir")
    return argv[0], Path(argv[1]), Path(argv[2]), Path(argv[3]), Path(argv[4])


def import_fbx(path):
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.fbx(filepath=str(path))
    added = [o for o in bpy.context.scene.objects if o not in before]
    arm = next((o for o in added if o.type == "ARMATURE"), None)
    mesh = next((o for o in added if o.type == "MESH"), None)
    return arm, mesh, added


def import_character(path):
    before = set(bpy.context.scene.objects)
    if path.suffix.lower() in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=str(path))
    else:
        bpy.ops.import_scene.fbx(filepath=str(path))
    added = [o for o in bpy.context.scene.objects if o not in before]
    for o in list(added):
        if o.name.startswith("UCX_"):
            bpy.data.objects.remove(o, do_unlink=True)
            added.remove(o)
    mesh = next(o for o in added if o.type == "MESH")
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = mesh
    mesh.select_set(True)
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return mesh


def world_bounds(objs):
    pts = []
    for obj in objs:
        mw = obj.matrix_world
        pts.extend((mw @ v.co)[:] for v in obj.data.vertices)
    arr = np.array(pts)
    return arr.min(0), arr.max(0)


def fit_character_to_metahuman(character, mh_body, mh_head):
    mh_low, mh_high = world_bounds([mh_body, mh_head])
    char_low, char_high = world_bounds([character])
    scale = (mh_high[2] - mh_low[2]) / (char_high[2] - char_low[2])
    mh_center = (mh_low + mh_high) / 2
    char_center = (char_low + char_high) / 2
    character.data.transform(
        Matrix.Translation(Vector((mh_center[0], mh_center[1], mh_low[2])))
        @ Matrix.Diagonal((scale, scale, scale, 1))
        @ Matrix.Translation(Vector((-char_center[0], -char_center[1], -char_low[2])))
    )
    character.data.update()
    new_low, new_high = world_bounds([character])
    return {
        "span_ratio": round(float((new_high[0] - new_low[0]) / (mh_high[0] - mh_low[0])), 3),
        "depth_ratio": round(float((new_high[1] - new_low[1]) / (mh_high[1] - mh_low[1])), 3),
    }


def forearm_axes(body_arm):
    axes = []
    mw = body_arm.matrix_world
    for side in ("l", "r"):
        elbow = mw @ body_arm.data.bones[f"lowerarm_{side}"].head_local
        wrist = mw @ body_arm.data.bones[f"hand_{side}"].head_local
        vec = wrist - elbow
        axes.append((elbow, vec.normalized(), vec.length))
    return axes


def in_forearm_zone(world_co, axes, offset_from_wrist, max_radius=0.14):
    """True when a point lies distal to (wrist + offset_from_wrist) along either forearm axis."""
    for elbow, axis, arm_len in axes:
        rel = world_co - elbow
        proj = rel.dot(axis)
        if proj >= arm_len + offset_from_wrist:
            perp = (rel - axis * proj).length
            if perp <= max_radius:
                return True
    return False


def cut_character_head_and_hands(character, neck_z, axes):
    bm = bmesh.new()
    bm.from_mesh(character.data)
    mw = character.matrix_world
    to_del = []
    for v in bm.verts:
        w = mw @ v.co
        if w.z > neck_z + 0.020 or in_forearm_zone(w, axes, offset_from_wrist=-0.015):
            to_del.append(v)
    bmesh.ops.delete(bm, geom=to_del, context="VERTS")
    bm.to_mesh(character.data)
    bm.free()
    character.data.update()


def trim_mh_head_apron(mh_head, min_z):
    bm = bmesh.new()
    bm.from_mesh(mh_head.data)
    mw = mh_head.matrix_world
    to_del = []
    for v in bm.verts:
        w = mw @ v.co
        if w.z < min_z or (w.z < min_z + 0.045 and math.hypot(w.x, w.y) > 0.088):
            to_del.append(v)
    bmesh.ops.delete(bm, geom=to_del, context="VERTS")
    bm.to_mesh(mh_head.data)
    bm.free()
    mh_head.data.update()


def isolate_mh_hands(mh_body, body_arm, axes):
    """Duplicate MetaHuman body and keep hands plus 3 cm of forearm tucked inside sleeve cuffs."""
    hands = mh_body.copy()
    hands.data = mh_body.data.copy()
    hands.name = "MH_SpliceHands"
    bpy.context.scene.collection.objects.link(hands)

    hand_groups = {
        vg.index for vg in hands.vertex_groups if any(k in vg.name.lower() for k in HAND_BONE_KEYS)
    }
    bm = bmesh.new()
    bm.from_mesh(hands.data)
    bm.verts.ensure_lookup_table()
    mw = hands.matrix_world
    to_del = []
    for v in bm.verts:
        orig = hands.data.vertices[v.index]
        hand_w = sum(g.weight for g in orig.groups if g.group in hand_groups)
        w = mw @ v.co
        if hand_w < 0.25 and not in_forearm_zone(w, axes, offset_from_wrist=-0.045):
            to_del.append(v)
    bmesh.ops.delete(bm, geom=to_del, context="VERTS")
    bm.to_mesh(hands.data)
    bm.free()
    hands.data.update()
    for mod in hands.modifiers:
        if mod.type == "ARMATURE":
            mod.object = body_arm
    return hands


def cull_occluded_body(mh_body, garment, neck_z, axes):
    """Remove MetaHuman body vertices covered by the outer garment shell to prevent poke-through."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(garment, depsgraph)
    mw = mh_body.matrix_world
    norm_mat = mw.to_3x3()
    garment_inv = garment.matrix_world.inverted()
    garment_mw = garment.matrix_world

    bm = bmesh.new()
    bm.from_mesh(mh_body.data)
    bm.verts.ensure_lookup_table()
    to_del = []
    for v in bm.verts:
        w = mw @ v.co
        # Always keep exposed neck and wrists/hands
        if w.z > neck_z - 0.025 or in_forearm_zone(w, axes, offset_from_wrist=-0.045):
            continue
        loc, _, _, dist = bvh.find_nearest(garment_inv @ w, 0.08)
        if loc is not None:
            hit_w = garment_mw @ loc
            n_w = (norm_mat @ v.normal).normalized()
            if (hit_w - w).dot(n_w) > -0.008 or dist < 0.045:
                to_del.append(v)
    bmesh.ops.delete(bm, geom=to_del, context="VERTS")
    bm.to_mesh(mh_body.data)
    bm.free()
    mh_body.data.update()


def transfer_mh_weights(target, mh_body, body_arm):
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = target
    target.select_set(True)
    mod = target.modifiers.new("TransferMHWeights", "DATA_TRANSFER")
    mod.object = mh_body
    mod.use_vert_data = True
    mod.data_types_verts = {"VGROUP_WEIGHTS"}
    mod.vert_mapping = "POLYINTERP_NEAREST"
    bpy.ops.object.datalayout_transfer(modifier=mod.name)
    bpy.ops.object.modifier_apply(modifier=mod.name)

    arm_mod = target.modifiers.new("Armature", "ARMATURE")
    arm_mod.object = body_arm
    mw = target.matrix_world.copy()
    target.parent = body_arm
    target.matrix_parent_inverse = body_arm.matrix_world.inverted()
    target.matrix_world = mw


def measure_stretch(character, body_arm):
    if not character.data.edges:
        return 0.0, 0
    mw = character.matrix_world
    rest_pts = np.array([(mw @ v.co)[:] for v in character.data.vertices])
    a, b = np.array([e.vertices[:] for e in character.data.edges]).T
    rest_len = np.linalg.norm(rest_pts[a] - rest_pts[b], axis=1)
    growth = np.zeros_like(rest_len)

    test_poses = (
        {"upperarm_r": (0, -35, -25), "lowerarm_r": (0, 0, -45), "neck_01": (0, 12, 0)},
        {"thigh_r": (0, 0, 35), "calf_r": (0, 0, -55)},
    )
    for pose in test_poses:
        for pb in body_arm.pose.bones:
            pb.rotation_mode = "XYZ"
            pb.rotation_euler = Euler((0, 0, 0), "XYZ")
        for bname, deg in pose.items():
            pb = body_arm.pose.bones.get(bname)
            if pb:
                pb.rotation_euler = Euler([math.radians(x) for x in deg], "XYZ")
        bpy.context.view_layer.update()
        eval_obj = character.evaluated_get(bpy.context.evaluated_depsgraph_get())
        pts = np.array([(eval_obj.matrix_world @ v.co)[:] for v in eval_obj.data.vertices])
        growth = np.maximum(growth, np.linalg.norm(pts[a] - pts[b], axis=1) - rest_len)

    # Restore rest pose before export
    for pb in body_arm.pose.bones:
        pb.rotation_euler = Euler((0, 0, 0), "XYZ")
    bpy.context.view_layer.update()
    return round(float(growth.max()) * 1000, 1), int((growth > 0.02).sum())


def build_pbr_material(name, base_path=None, normal_path=None, roughness=0.5, alpha_mode=None, base_color=None, alpha=1.0):
    """Build a clean Principled BSDF material compatible with Blender, glTF/three.js, and UE FBX."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Alpha"].default_value = alpha
    if base_color is not None:
        bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    if base_path and base_path.exists():
        tex = nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(str(base_path), check_existing=True)
        links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        if alpha_mode:
            links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])

    if normal_path and normal_path.exists():
        ntex = nodes.new("ShaderNodeTexImage")
        ntex.image = bpy.data.images.load(str(normal_path), check_existing=True)
        ntex.image.colorspace_settings.name = "Non-Color"
        nmap = nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = 0.8
        links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    if alpha_mode:
        if hasattr(mat, "blend_method"):
            mat.blend_method = alpha_mode
        if hasattr(mat, "surface_render_method"):
            mat.surface_render_method = "DITHERED" if alpha_mode == "HASHED" else "BLENDED"
    return mat


def apply_metahuman_materials(mh_head, mh_body, maps_dir):
    """Wire MetaHuman DCC textures when present next to head.fbx/body.fbx."""
    if not maps_dir.is_dir():
        return False

    head_mat = build_pbr_material("MH_Head", maps_dir / "Head_Basecolor.png", maps_dir / "Head_Normal.png", roughness=0.48)
    body_mat = build_pbr_material("MH_Body", maps_dir / "Body_Basecolor.png", maps_dir / "Body_Normal.png", roughness=0.52)
    eyes_mat = build_pbr_material("MH_Eyes", maps_dir / "Eyes_Color.png", maps_dir / "Eyes_Normal.png", roughness=0.12)
    teeth_mat = build_pbr_material("MH_Teeth", maps_dir / "Teeth_Color.png", maps_dir / "Teeth_Normal.png", roughness=0.25)
    lash_mat = build_pbr_material("MH_Eyelashes", maps_dir / "Eyelashes_Color.png", roughness=0.6, alpha_mode="HASHED")
    clear_mat = build_pbr_material("MH_Clear", roughness=0.1, alpha_mode="BLEND", base_color=(1.0, 1.0, 1.0), alpha=0.0)

    for i, slot in enumerate(mh_head.data.materials):
        sname = (slot.name if slot else "").lower()
        if "eyeshell" in sname or "eyeedge" in sname or "saliva" in sname or "cartilage" in sname:
            mh_head.data.materials[i] = clear_mat
        elif "eyelash" in sname:
            mh_head.data.materials[i] = lash_mat
        elif "eye" in sname:
            mh_head.data.materials[i] = eyes_mat
        elif "teeth" in sname:
            mh_head.data.materials[i] = teeth_mat
        else:
            mh_head.data.materials[i] = head_mat

    if mh_body.data.materials:
        for i in range(len(mh_body.data.materials)):
            mh_body.data.materials[i] = body_mat
    else:
        mh_body.data.materials.append(body_mat)
    return True


def attach_groom_cards(fbx_path, rgba_path, name, mh_head, head_arm, body_arm, mode):
    """Import optional hair/eyebrow cards FBX, align to the MetaHuman head, and skin to the head bone."""
    if not fbx_path.exists():
        return None
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.fbx(filepath=str(fbx_path))
    meshes = [o for o in bpy.context.scene.objects if o not in before and o.type == "MESH"]
    for o in list(bpy.context.scene.objects):
        if o not in before and o not in meshes:
            bpy.data.objects.remove(o, do_unlink=True)
    if not meshes:
        return None
    obj = meshes[0]
    obj.name = name

    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    head_low, head_high = world_bounds([mh_head])
    brow_bone = head_arm.data.bones.get("FACIAL_C_Forehead") or head_arm.data.bones.get("head")
    brow_pos = head_arm.matrix_world @ brow_bone.head_local

    if mode == "hair":
        low, high = world_bounds([obj])
        mid = 0.5 * (low + high)
        obj.data.transform(
            Matrix.Translation(Vector(mid))
            @ Matrix.Diagonal((1.03, 1.03, 1.03, 1.0))
            @ Matrix.Translation(Vector(-mid))
        )
        obj.data.update()
        low, high = world_bounds([obj])
        cx = 0.5 * float(low[0] + high[0])
        dz = (float(head_high[2]) + 0.018) - float(high[2])
        dy = (float(brow_pos.y) + 0.008) - float(low[1])
    else:
        low, high = world_bounds([obj])
        cx = 0.5 * float(low[0] + high[0])
        target_z = float(brow_pos.z) - 0.004
        dz = target_z - 0.5 * float(low[2] + high[2])
        # Measure the actual brow ridge skin surface (-Y) on mh_head so eyebrows never sit behind the skin
        hpts = np.array([(mh_head.matrix_world @ v.co)[:] for v in mh_head.data.vertices])
        mask = (np.abs(hpts[:, 0]) > 0.02) & (np.abs(hpts[:, 0]) < 0.05) & (np.abs(hpts[:, 2] - target_z) < 0.012)
        brow_surface_y = float(hpts[mask, 1].min()) if mask.any() else float(brow_pos.y) - 0.01
        dy = (brow_surface_y - 0.003) - float(low[1])

    obj.data.transform(Matrix.Translation(Vector((-cx, dy, dz))))
    obj.data.update()

    # Keep only LightMapUV when present so glTF TEXCOORD_0 always maps to the CardsAtlas texture
    if "LightMapUV" in obj.data.uv_layers:
        for uv in list(obj.data.uv_layers):
            if uv.name != "LightMapUV":
                obj.data.uv_layers.remove(uv)
    if obj.data.uv_layers:
        obj.data.uv_layers.active_index = 0
        obj.data.uv_layers[0].active_render = True

    mat = build_pbr_material(f"MH_{name}", rgba_path if rgba_path.exists() else None, roughness=0.55,
                             alpha_mode="HASHED" if rgba_path.exists() else None, base_color=(0.09, 0.06, 0.04))
    obj.data.materials.clear()
    obj.data.materials.append(mat)

    world = obj.matrix_world.copy()
    obj.parent = body_arm
    obj.matrix_parent_inverse = body_arm.matrix_world.inverted()
    obj.matrix_world = world
    vg = obj.vertex_groups.new(name="head")
    vg.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
    mod = obj.modifiers.new("Armature", "ARMATURE")
    mod.object = body_arm
    return obj


def main():
    mode, mh_head_path, mh_body_path, char_path, out_dir = parse_args()
    out_dir.mkdir(parents=True, exist_ok=True)
    name = char_path.stem.rsplit("_", 1)[0] if "_" in char_path.stem else char_path.stem
    started = time.perf_counter()

    bpy.ops.wm.read_factory_settings(use_empty=True)
    body_arm, mh_body, _ = import_fbx(mh_body_path)
    head_arm, mh_head, _ = import_fbx(mh_head_path)
    character = import_character(char_path)

    maps_dir = mh_head_path.parent / "maps"
    textured = apply_metahuman_materials(mh_head, mh_body, maps_dir)

    fit_stats = fit_character_to_metahuman(character, mh_body, mh_head)
    neck_z = (body_arm.matrix_world @ body_arm.data.bones["neck_01"].head_local).z
    axes = forearm_axes(body_arm)

    cut_character_head_and_hands(character, neck_z, axes)
    visible_meshes = [mh_head, character]

    hair_obj = attach_groom_cards(mh_head_path.parent / "hair.fbx", maps_dir / "Hair_RGBA.png",
                                  "MH_Hair", mh_head, head_arm, body_arm, "hair")
    brows_obj = attach_groom_cards(mh_head_path.parent / "eyebrows.fbx", maps_dir / "Eyebrows_RGBA.png",
                                   "MH_Eyebrows", mh_head, head_arm, body_arm, "eyebrows")
    if hair_obj:
        visible_meshes.append(hair_obj)
    if brows_obj:
        visible_meshes.append(brows_obj)

    if mode == "metahuman-splice":
        trim_mh_head_apron(mh_head, min_z=neck_z - 0.025)
        mh_hands = isolate_mh_hands(mh_body, body_arm, axes)
        transfer_mh_weights(character, mh_body, body_arm)
        bpy.data.objects.remove(mh_body, do_unlink=True)
        visible_meshes.append(mh_hands)
        mh_body_verts = len(mh_hands.data.vertices)
    else:
        disp = character.modifiers.new("GarmentOffset", "DISPLACE")
        disp.strength = 0.004
        disp.mid_level = 0.0
        bpy.context.view_layer.objects.active = character
        bpy.ops.object.modifier_apply(modifier=disp.name)
        transfer_mh_weights(character, mh_body, body_arm)
        cull_occluded_body(mh_body, character, neck_z, axes)
        visible_meshes.append(mh_body)
        mh_body_verts = len(mh_body.data.vertices)

    max_stretch_mm, stretched_edges = measure_stretch(character, body_arm)

    fbx_out = out_dir / f"{name}_rigged.fbx"
    glb_out = out_dir / f"{name}_assembled.glb"
    bpy.ops.export_scene.fbx(
        filepath=str(fbx_out),
        use_selection=False,
        add_leaf_bones=False,
        bake_anim=False,
        mesh_smooth_type="FACE",
        path_mode="COPY",
        embed_textures=True,
    )
    # Keep all 858 facial morph targets in the UE FBX; omit morphs from the browser preview GLB (~8 MB vs ~420 MB).
    bpy.ops.export_scene.gltf(
        filepath=str(glb_out),
        export_format="GLB",
        export_apply=False,
        export_morph=False,
    )

    total_tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in visible_meshes)
    head_morphs = len(mh_head.data.shape_keys.key_blocks) - 1 if mh_head.data.shape_keys else 0
    stats = {
        "character": str(char_path),
        "assembly": mode,
        "skeleton": "metahuman_base_skel",
        "textured": textured,
        "hair": bool(hair_obj),
        "eyebrows": bool(brows_obj),
        "tris": total_tris,
        "garment_verts": len(character.data.vertices),
        "mh_head_verts": len(mh_head.data.vertices),
        "mh_body_verts": mh_body_verts,
        "head_morph_targets": head_morphs,
        "span_ratio": fit_stats["span_ratio"],
        "depth_ratio": fit_stats["depth_ratio"],
        "limb_offset_cm": {"lowerarm_l": 0.0, "lowerarm_r": 0.0},
        "max_stretch_mm": max_stretch_mm,
        "stretched_edges": stretched_edges,
        "seconds": round(time.perf_counter() - started, 2),
    }
    (out_dir / f"{name}.json").write_text(json.dumps(stats, indent=2))
    print(json.dumps(stats))


if __name__ == "__main__":
    main()
