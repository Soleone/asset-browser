"""Exports the head and body human_assemble.py fits outfits to, from a new MetaHuman 180 cm tall.

Runs inside UnrealEditor.exe like ue_metahuman.py. The JSON file UE_METAHUMAN_CONFIG names has out_dir, which gets
head.fbx, body.fbx and summary.json. It isn't auto-rigged, which would need Epic's servers: only the head's size is used.
"""
import json
import os
import traceback

import unreal

FOLDER = "/Game/Base"
NAME = "MHC_Base"


def export_fbx(mesh, path):
    options = unreal.FbxExportOption()
    options.level_of_detail = False
    options.collision = False
    task = unreal.AssetExportTask()
    task.object = mesh
    task.filename = path
    task.automated = True
    task.replace_identical = True
    task.prompt = False
    task.options = options
    if not unreal.Exporter.run_asset_export_task(task):
        raise RuntimeError(f"Could not export {path}")


def export_base(out_dir):
    if unreal.EditorAssetLibrary.does_directory_exist(FOLDER):
        unreal.EditorAssetLibrary.delete_directory(FOLDER)
    characters = unreal.get_editor_subsystem(unreal.MetaHumanCharacterEditorSubsystem)
    character = unreal.AssetToolsHelpers.get_asset_tools().create_asset(
        NAME, FOLDER, unreal.MetaHumanCharacter, unreal.MetaHumanCharacterFactoryNew())
    if character is None or not characters.try_add_object_to_edit(character):
        raise RuntimeError("Could not create a MetaHuman")
    try:
        constraints = list(characters.get_body_constraints(character))
        height = next(c for c in constraints if str(c.name).lower() == "height")
        height.is_active = True
        height.target_measurement = 180.0
        characters.set_body_constraints(character, constraints)
        characters.commit_body_state(character)

        params = unreal.MetaHumanGeometryExportParams()
        params.project_path = f"{FOLDER}/Meshes"
        params.head_skeletal_mesh = True
        params.body_skeletal_mesh = True
        params.full_body_skeletal_mesh = False
        params.overwrite_existing_assets = True
        unreal.MetaHumanCharacterExportBlueprintLibrary.export_geometry(character, params)
        for part in ("Head", "Body"):
            mesh = unreal.EditorAssetLibrary.load_asset(f"{FOLDER}/Meshes/{NAME}_{part}")
            if mesh is None:
                raise RuntimeError(f"Unreal made no MetaHuman {part.lower()}")
            export_fbx(mesh, os.path.join(out_dir, f"{part.lower()}.fbx"))
    finally:
        characters.remove_object_to_edit(character)


with open(os.environ["UE_METAHUMAN_CONFIG"], encoding="utf-8") as f:
    out = json.load(f)["out_dir"]
summary = {"status": "ok"}
try:
    export_base(out)
except Exception as error:
    summary = {"status": "error", "error": str(error), "traceback": traceback.format_exc()}
with open(os.path.join(out, "summary.json"), "w", encoding="utf-8") as f:
    json.dump(summary, f, indent=2)
unreal.SystemLibrary.quit_editor()
