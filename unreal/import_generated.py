"""Imports generated meshes (asset-browser generate --kind) into the open editor, ready to place.

fetch sends this file with a call to run(items) appended; each item is {"fbx", "to", "kind"} plus "skeleton" and
"postProcess" for characters. Runs inside the project's editor through MCP and saves what it imports.
"""
import unreal


def pbr_material(folder, textures, skeletal):
    # Interchange's Phong parent interprets roughness as shininess and drops metallic entirely.
    material = unreal.AssetToolsHelpers.get_asset_tools().create_asset(
        "M_GeneratedPBR", folder, unreal.Material, unreal.MaterialFactoryNew())
    material.set_editor_property("two_sided", True)
    material.set_editor_property("used_with_skeletal_mesh", skeletal)
    edit = unreal.MaterialEditingLibrary
    prop = unreal.MaterialProperty
    sampler = unreal.MaterialSamplerType
    inputs = [("BaseColor", prop.MP_BASE_COLOR, sampler.SAMPLERTYPE_COLOR, "RGB"),
              ("Normal", prop.MP_NORMAL, sampler.SAMPLERTYPE_NORMAL, "RGB"),
              ("Roughness", prop.MP_ROUGHNESS, sampler.SAMPLERTYPE_LINEAR_COLOR, "R"),
              ("Metallic", prop.MP_METALLIC, sampler.SAMPLERTYPE_LINEAR_COLOR, "R")]
    for row, (name, target, sample, output) in enumerate(inputs):
        node = edit.create_material_expression(material, unreal.MaterialExpressionTextureSample, -400, row * 300)
        node.set_editor_property("texture", textures[name])
        node.set_editor_property("sampler_type", sample)
        if not edit.connect_material_property(node, output, target):
            raise RuntimeError(f"Could not connect {name} in {folder}")
    errors = edit.recompile_material(material)
    if errors:
        raise RuntimeError(f"Could not compile {folder}/M_GeneratedPBR: {errors}")
    return material


def fix_materials(folder):
    # Each generated mesh imports into its own fresh folder with one material and one set of textures.
    assets = [unreal.EditorAssetLibrary.load_asset(p) for p in unreal.EditorAssetLibrary.list_assets(folder, recursive=True)]
    textures = {a.get_name().rsplit("_", 1)[-1]: a for a in assets if isinstance(a, unreal.Texture2D)}
    if "Normal" in textures:
        # Blender bakes OpenGL normal maps; Unreal reads DirectX ones.
        textures["Normal"].set_editor_property("flip_green_channel", True)
    if {"BaseColor", "Normal", "Roughness", "Metallic"} <= textures.keys():
        for name in ("Roughness", "Metallic"):
            textures[name].set_editor_property("srgb", False)
        material = pbr_material(folder, textures, any(isinstance(a, unreal.SkeletalMesh) for a in assets))
    else:
        material = None  # Older exports have just base color and normals. Keep their Phong parent.
    for asset in assets:
        if isinstance(asset, unreal.MaterialInstanceConstant):
            if material:
                unreal.MaterialEditingLibrary.set_material_instance_parent(asset, material)
            # Generated shells keep small gaps, which one-sided materials show as holes.
            overrides = asset.get_editor_property("base_property_overrides")
            overrides.set_editor_property("override_two_sided", True)
            overrides.set_editor_property("two_sided", True)
            asset.set_editor_property("base_property_overrides", overrides)
            unreal.MaterialEditingLibrary.update_material_instance(asset)


def import_one(item):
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
        ui.skeleton = unreal.load_asset(item["skeleton"])
        if not ui.skeleton:
            raise RuntimeError(f"Could not load character skeleton {item['skeleton']}")
        ui.import_animations = False
        ui.import_materials = True
        ui.import_textures = True
        ui.create_physics_asset = False
        task.options = ui
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    imported = [str(path) for path in task.imported_object_paths]
    if not imported:
        raise RuntimeError(f"Unreal imported nothing from {item['fbx']}; see the Output Log")
    fix_materials(item["to"])
    if item.get("postProcess"):
        # Imported meshes get no post-process graph, so wrist rolls in clips twist the forearms into a ribbon.
        post = unreal.load_asset(item["postProcess"]).generated_class()
        for path in imported:
            mesh = unreal.load_asset(path)
            if isinstance(mesh, unreal.SkeletalMesh):
                mesh.set_editor_property("post_process_anim_blueprint", post)
    unreal.EditorAssetLibrary.save_directory(item["to"])
    return {"to": item["to"], "assets": imported}


def run(items):
    return {"imported": [import_one(item) for item in items]}
