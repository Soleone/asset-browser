"""Unreal MCP execute_python adapter. Append an awaited export_catalog(...) call."""

import base64
import hashlib
import json
from pathlib import Path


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


async def export_catalog(pack, root, output_path):
    registry = unreal.AssetRegistryHelpers.get_asset_registry()
    output = Path(output_path)
    rows = []
    preview_rows = []
    for asset in registry.get_assets_by_path(root, recursive=True, include_only_on_disk_assets=True) or []:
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
        row = {"path": f"{asset.package_name}.{name}", "name": name, "kind": kind, "metadata": metadata}
        rows.append(row)
        # A sound's thumbnail is a generic icon, so it is the one kind without a preview.
        if kind != "sound":
            preview_rows.append(row)
    if not rows:
        raise ValueError(f"No supported assets found under {root}; no manifest written")

    output.parent.mkdir(parents=True, exist_ok=True)
    preview_dir = output.parent / (output.stem + "-previews")
    image_count = 0
    for start in range(0, len(preview_rows), 16):
        batch = preview_rows[start:start + 16]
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
        await asyncio.sleep(0)
    output.write_text(json.dumps({"pack": pack, "assets": rows}, indent=2, ensure_ascii=False), encoding="utf-8")
    return {"manifest": str(output), "assets": len(rows), "withPreviews": image_count}
