"""Unreal MCP execute_python adapter. Append an awaited export_catalog(...) call."""

import base64
import hashlib
import json
from pathlib import Path
from time import monotonic, perf_counter


CLASS_KINDS = {
    "StaticMesh": "static-mesh",
    "SkeletalMesh": "skeletal-mesh",
    "Texture2D": "texture",
    "TextureCube": "texture",
    "Texture2DArray": "texture",
    "VolumeTexture": "texture",
    "Material": "material",
    "MaterialInstanceConstant": "material",
    "AnimSequence": "animation",
    "AnimMontage": "animation",
    "AnimComposite": "animation",
    "BlendSpace": "animation",
    "BlendSpace1D": "animation",
    "NiagaraSystem": "vfx",
    "ParticleSystem": "vfx",
    "SoundWave": "sound",
    "SoundCue": "sound",
    "MetaSoundSource": "sound",
}

# Each material is baked once into a small glTF (on Unreal's preview sphere) that the viewer dresses meshes with, so models
# export without materials. textureMaps is the fallback for a material that doesn't bake: which of its textures, by name,
# fill the base color, normal and ORM slots.
TEXTURE_ROLES = (("normal", ("normal", "_n")), ("orm", ("orm",)),
                 ("baseColor", ("albedo", "basecolor", "base color", "diffuse", "color", "_d", "_diff", "_bc", "_alb", "_col")))


def texture_role(parameter, texture):
    for role, words in TEXTURE_ROLES:
        if any(word in parameter.lower() for word in words if not word.startswith("_")):
            return role
    for role, words in TEXTURE_ROLES:
        if any(texture.lower().endswith(word) for word in words if word.startswith("_")):
            return role
    return None


def gltf_options(bake=unreal.GLTFMaterialBakeMode.DISABLED, **values):
    options = unreal.GLTFExportOptions()
    options.set_editor_property("bake_material_inputs", bake)
    # Unreal sizes a bake like the material's largest texture; 4K bakes take seconds and tens of MB, and the viewer shows 1024.
    size = unreal.GLTFMaterialBakeSize()
    size.x, size.y, size.auto_detect = 1024, 1024, False
    options.set_editor_property("default_material_bake_size", size)
    options.set_editor_property("use_mesh_quantization", True)
    for key, value in values.items():
        options.set_editor_property(key, value)
    return options


def export_file(asset, filename, exporter):
    task = unreal.AssetExportTask()
    task.object = asset
    task.filename = filename
    task.automated = True
    task.prompt = False
    task.replace_identical = True
    task.exporter = exporter
    if not unreal.Exporter.run_asset_export_task(task):
        raise RuntimeError(f"Export failed: {list(task.errors)[:3]}")


def mesh_facts(asset, metadata):
    extent = asset.get_bounds().box_extent
    metadata["sizeCm"] = [round(2 * value, 1) for value in (extent.x, extent.y, extent.z)]
    if isinstance(asset, unreal.StaticMesh):
        meshes = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)
        metadata["lods"] = meshes.get_lod_count(asset)
        metadata["collisionShapes"] = meshes.get_simple_collision_count(asset)
        slots = asset.static_materials
    else:
        metadata["skeleton"] = asset.skeleton.get_path_name()
        slots = asset.materials
    metadata["materialSlots"] = [slot.material_interface.get_path_name() if slot.material_interface else None for slot in slots]


def material_facts(asset, metadata):
    if isinstance(asset, unreal.MaterialInstanceConstant):
        textures = [(str(value.parameter_info.name), value.parameter_value) for value in asset.texture_parameter_values if value.parameter_value]
        if asset.parent:
            metadata["parent"] = asset.parent.get_path_name()
    else:
        textures = [(texture.get_name(), texture) for texture in unreal.MaterialEditingLibrary.get_used_textures(asset)]
    maps = {}
    for parameter, texture in textures:
        role = texture_role(parameter, texture.get_name())
        if role and role not in maps:
            maps[role] = texture.get_path_name()
    metadata["textureMaps"] = maps


def texture_facts(asset, metadata):
    metadata["width"] = asset.blueprint_get_size_x()
    metadata["height"] = asset.blueprint_get_size_y()
    metadata["compression"] = str(asset.get_editor_property("compression_settings")).split(".")[-1].split(":")[0]
    metadata["srgb"] = bool(asset.get_editor_property("srgb"))


def sound_facts(asset, metadata):
    metadata["durationSeconds"] = round(float(asset.get_editor_property("duration")), 3)
    if isinstance(asset, unreal.SoundWave):
        metadata["channels"] = int(asset.get_editor_property("num_channels"))
        metadata["sampleRate"] = int(asset.get_editor_property("imported_sample_rate"))
        metadata["looping"] = bool(asset.get_editor_property("looping"))


def export_media(asset, kind, base, bake_mesh=False):
    """Writes the asset's full preview file; returns (role, filename) or None."""
    if kind in ("static-mesh", "skeletal-mesh"):
        bake = unreal.GLTFMaterialBakeMode.USE_MESH_DATA if bake_mesh else unreal.GLTFMaterialBakeMode.DISABLED
        exported = unreal.GLTFExporter.export_to_gltf(asset, str(base) + ".glb", gltf_options(bake=bake), set())
        if bake_mesh and not exported:
            raise RuntimeError("Unreal could not export the mesh GLB")
        return "model", ".glb"
    if kind == "animation" and isinstance(asset, unreal.AnimSequence):
        unreal.GLTFExporter.export_to_gltf(asset, str(base) + ".glb", gltf_options(export_preview_mesh=False), set())
        return "animation", ".glb"
    if kind == "material":
        unreal.GLTFExporter.export_to_gltf(asset, str(base) + ".glb", gltf_options(bake=unreal.GLTFMaterialBakeMode.SIMPLE), set())
        return "material", ".glb"
    if kind == "texture" and isinstance(asset, unreal.Texture2D):
        # No forced exporter: Unreal then picks one that supports the texture's format and fails cleanly for the rest,
        # where forcing one crashes the editor. BMP, five times faster than Unreal's PNG encoder on a 4K texture, takes
        # 8-bit textures only; PNG takes the rest but float (HDR) ones.
        try:
            export_file(asset, str(base) + ".bmp", None)
            return "texture", ".bmp"
        except RuntimeError:
            export_file(asset, str(base) + ".png", None)
            return "texture", ".png"
    if kind == "sound" and isinstance(asset, unreal.SoundWave):
        export_file(asset, str(base) + ".wav", unreal.SoundExporterWAV())
        return "audio", ".wav"
    return None


# Loading an asset starts Unreal building it (a mesh, a texture, a material's shaders) in the background, and its export
# waits for that build, so the next few assets load early and build in parallel with the one exporting. 30 meshes took
# 41 s instead of 109 s this way; more ahead only holds more memory on a machine with few cores.
LOAD_AHEAD = 16

FACTS = {"static-mesh": mesh_facts, "skeletal-mesh": mesh_facts, "material": material_facts, "decal": material_facts,
         "texture": texture_facts, "sound": sound_facts}


def package_reader(registry):
    content = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_content_dir()))
    hard = unreal.AssetRegistryDependencyOptions(include_soft_package_references=False, include_hard_package_references=True,
                                                 include_searchable_names=False, include_hard_management_references=False)

    def read(package):
        files = [path for path in content.glob(package[len('/Game/'):] + '.*')
                 if path.is_file() and path.suffix in ('.uasset', '.umap', '.ubulk', '.uexp', '.uptnl')]
        if not any(path.suffix in ('.uasset', '.umap') for path in files):
            return None
        uses = sorted({str(name) for name in registry.get_dependencies(package, hard) or [] if str(name).startswith('/Game/')})
        return {"uses": uses, "bytes": sum(path.stat().st_size for path in files)}

    return read


def export_fetch_packages(registry, picked, output_path):
    read = package_reader(registry)
    pending = [path.split('.', 1)[0] for path in picked]
    packages = {}
    visited = set()
    while pending:
        package = pending.pop()
        if package in visited:
            continue
        visited.add(package)
        entry = read(package)
        if entry is not None:
            packages[package] = entry
            pending.extend(entry['uses'])
    Path(output_path).write_text(json.dumps({'packages': packages}), encoding='utf-8')
    return {'packages': len(packages)}


async def export_catalog(pack, root, output_path, media=True, report_progress=False, profile=False, material_paths=None):
    registry = unreal.AssetRegistryHelpers.get_asset_registry()
    output = Path(output_path)
    read_package = package_reader(registry)
    media_dir = output.parent / (output.stem + "-media")
    progress_file = output.parent / (output.stem + "-progress.json")
    last_phase = None
    last_update = 0

    def show(phase, finished, total):
        nonlocal last_phase, last_update
        if not report_progress:
            return
        now = monotonic()
        if phase == last_phase and finished != total and now - last_update < 2:
            return
        last_phase, last_update = phase, now
        try:
            progress_file.write_text(json.dumps({"phase": phase, "finished": finished, "total": total}), encoding="utf-8")
        except OSError:
            pass  # Progress is advisory; never stop an export if its status file is busy.

    rows = []
    preview_rows = []
    packages = {}
    found = registry.get_assets_by_path(root, recursive=True, include_only_on_disk_assets=True) or []
    if material_paths is not None:
        targets = set(material_paths)
        found = [asset for asset in found if str(asset.asset_class_path.asset_name) in ("StaticMesh", "SkeletalMesh")
                 and f"{asset.package_name}.{asset.asset_name}" in targets]
    # One line per finished asset, so an export cut short by a stop, a timeout or a crash goes on where it was.
    journal = output.parent / (output.stem + "-done.jsonl")
    total = sum(1 for asset in found if str(asset.asset_class_path.asset_name) in CLASS_KINDS)
    done = {}
    if journal.exists():
        for line in journal.read_text(encoding="utf-8").splitlines():
            try:
                entry = json.loads(line)
            except ValueError:
                continue  # the line a stop cut off
            done[entry["row"]["path"]] = {**entry, "total": total}
        # Rewritten clean, so a new line doesn't join the cut-off one.
        journal.write_text("".join(json.dumps(entry, ensure_ascii=False) + "\n" for entry in done.values()), encoding="utf-8")
    prep_started = monotonic()
    if media:
        # The editor needs to finish building animations before exporting any of them.
        animations = [asset for asset in found if str(asset.asset_class_path.asset_name) == "AnimSequence"]
        show("preparing animations", 0, len(animations))
        for index, asset in enumerate(animations, 1):
            try:
                asset.get_asset()
            except Exception:
                pass  # an animation that doesn't load records its error when its own export tries it
            show("preparing animations", index, len(animations))
        show("waiting for Unreal compilation", 0, 0)
        for _ in range(20):
            await asyncio.sleep(0.5)
    assets_started = monotonic()
    package_seconds = 0
    by_kind = {}
    slow = []
    show("exporting assets", len(done), total)
    finished = len(done)
    upcoming = [asset for asset in found if str(asset.asset_class_path.asset_name) in CLASS_KINDS
                and f"{asset.package_name}.{asset.asset_name}" not in done]
    next_load = 0
    loaded_ahead = {}  # path: (load seconds, the asset or the error loading it raised)
    for asset in found:
        package = str(asset.package_name)
        if material_paths is None and package not in packages:
            lookup_started = perf_counter() if profile else 0
            # Fetch copies a picked asset with every /Game package it needs, so record the whole graph, not just catalog rows.
            entry = read_package(package)
            if entry is not None:
                packages[package] = entry
            if profile:
                package_seconds += perf_counter() - lookup_started
        asset_class = str(asset.asset_class_path.asset_name)
        kind = CLASS_KINDS.get(asset_class)
        if not kind:
            continue
        if kind == "material" and str(asset.get_tag_value("MaterialDomain")).endswith("DeferredDecal"):
            kind = "decal"
        name = str(asset.asset_name)
        metadata = {"unrealClass": asset_class}
        for tag in ("Skeleton", "SequenceLength", "ImportedSize", "Triangles", "Vertices"):
            value = asset.get_tag_value(tag)
            if value:
                metadata[tag] = str(value)
        row = {"path": f"{package}.{name}", "name": name, "kind": kind, "metadata": metadata}
        if row["path"] in done:
            row = done[row["path"]]["row"]
        else:
            while next_load < len(upcoming) and len(loaded_ahead) < LOAD_AHEAD:
                early = upcoming[next_load]
                next_load += 1
                load_started = perf_counter()
                try:
                    result = early.get_asset()
                except Exception as error:
                    result = error  # recorded below, when its turn comes
                loaded_ahead[f"{early.package_name}.{early.asset_name}"] = (perf_counter() - load_started, result)
            load_seconds, loaded = loaded_ahead.pop(row["path"])
            timing = {}
            step = "load"
            started = perf_counter() - load_seconds if profile else 0
            try:
                if isinstance(loaded, Exception):
                    raise loaded
                if profile:
                    now = perf_counter()
                    timing[step] = now - started
                    step, started = "facts", now
                if kind in FACTS:
                    FACTS[kind](loaded, metadata)
                if profile:
                    now = perf_counter()
                    timing[step] = now - started
                    step, started = "media", now
                if media:
                    media_dir.mkdir(parents=True, exist_ok=True)
                    base = media_dir / hashlib.sha256(row["path"].encode()).hexdigest()[:24]
                    written = export_media(loaded, kind, base, bake_mesh=material_paths is not None)
                    if written:
                        row["media"] = [{"role": written[0], "file": f"{media_dir.name}/{base.name}{written[1]}"}]
            except Exception as error:
                metadata["exportError"] = str(error)[:300]
            entry = {"total": total, "row": row}
            if profile:
                timing[step] = perf_counter() - started
                entry["profileMs"] = {name: round(seconds * 1000, 1) for name, seconds in timing.items()}
                started = perf_counter()
            with journal.open("a", encoding="utf-8") as lines:
                lines.write(json.dumps(entry, ensure_ascii=False) + "\n")
            if profile:
                timing["journal"] = perf_counter() - started
                totals = by_kind.setdefault(kind, {"assets": 0, "errors": 0, "load": 0, "facts": 0, "media": 0, "journal": 0})
                totals["assets"] += 1
                totals["errors"] += "exportError" in metadata
                for step, seconds in timing.items():
                    totals[step] += seconds
                elapsed = sum(timing.values())
                if len(slow) < 5 or elapsed > slow[-1]["seconds"]:
                    slow.append({"seconds": elapsed, "kind": kind, "path": row["path"], "ms": entry["profileMs"]})
                    slow = sorted(slow, key=lambda sample: sample["seconds"], reverse=True)[:5]
            finished += 1
            show("exporting assets", finished, total)
        rows.append(row)
        # A sound's thumbnail is a generic icon, so it is the one kind without a preview.
        if material_paths is None and kind != "sound":
            preview_rows.append(row)
        await asyncio.sleep(0)
    if not rows and material_paths is None:
        raise ValueError(f"No supported assets found under {root}; no manifest written")

    output.parent.mkdir(parents=True, exist_ok=True)
    preview_dir = output.parent / (output.stem + "-previews")
    image_count = 0
    thumbs_started = monotonic()
    show("reading thumbnails", 0, len(preview_rows))
    for start in range(0, len(preview_rows), 16):
        batch = preview_rows[start:start + 16]
        # These are the thumbnails saved inside each package, not drawn here: a pack saved while its shaders compiled
        # keeps a grey one. The render command draws replacements from the exported media.
        thumbnails = await call_tool(
            "EditorToolset.EditorAppToolset.GetAssetThumbnails", assetPaths=[row["path"] for row in batch]
        )
        if len(thumbnails) != len(batch):
            raise RuntimeError("Unexpected thumbnail batch length")
        for row, thumbnail in zip(batch, thumbnails):
            extension = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}.get(thumbnail["mimeType"])
            if not extension or not thumbnail["data"]:
                continue
            data = base64.b64decode(thumbnail["data"])
            filename = hashlib.sha256(data).hexdigest() + extension
            preview_dir.mkdir(exist_ok=True)
            (preview_dir / filename).write_bytes(data)
            row["previews"] = [f"{preview_dir.name}/{filename}"]
            image_count += 1
        show("reading thumbnails", start + len(batch), len(preview_rows))
        await asyncio.sleep(0)
    show("writing manifest", 0, 0)
    thumbs_done = monotonic()
    manifest = {"pack": pack, "assets": rows, "packages": packages}
    if material_paths is not None:
        manifest["materialBackfill"] = True
    output.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    result = {"manifest": str(output), "assets": len(rows), "withPreviews": image_count,
              "withMedia": sum(1 for row in rows if "media" in row), "packages": len(packages),
              "exportErrors": sum(1 for row in rows if "exportError" in row["metadata"]),
              "seconds": {"animation prep": round(assets_started - prep_started), "assets": round(thumbs_started - assets_started),
                          "thumbnails": round(thumbs_done - thumbs_started), "writing manifest": round(monotonic() - thumbs_done)}}
    if profile:
        result["profile"] = {"resumedAssets": len(done), "packageLookupSeconds": round(package_seconds, 3),
                             "byKind": {kind: {key: round(value, 3) for key, value in totals.items()}
                                        for kind, totals in by_kind.items()}, "slowest": slow}
    return result
