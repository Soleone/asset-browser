"""Imports generated meshes (asset-browser generate --kind) into the open editor, ready to place.

fetch sends this file with a call to run(items) appended; each item is {"fbx", "to", "kind"} plus "skeleton" and
"postProcess" for characters. Runs inside the project's editor through MCP and saves what it imports.
"""
import unreal


def fix_materials(folder):
    for path in unreal.EditorAssetLibrary.list_assets(folder, recursive=True):
        asset = unreal.EditorAssetLibrary.load_asset(path)
        if isinstance(asset, unreal.Texture2D):
            if asset.get_name().endswith("_Normal"):
                # Blender bakes OpenGL normal maps; Unreal reads DirectX ones.
                asset.set_editor_property("flip_green_channel", True)
            elif asset.get_name().endswith(("_Roughness", "_Metallic")):
                # These are linear scalar values, not colors.
                asset.set_editor_property("srgb", False)
        elif isinstance(asset, unreal.MaterialInstanceConstant):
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
