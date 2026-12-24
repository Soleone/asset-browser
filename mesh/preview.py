"""Extract a skinned Browse model from a private copy of a generated FBX."""
import sys
from pathlib import Path

import bpy

source = Path(sys.argv[-1])
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=str(source))
# The FBX packs occlusion, roughness and metallic into one texture in the roughness slot.
for material in bpy.data.materials:
    nodes, links = material.node_tree.nodes, material.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    packed = bsdf and next((link.from_node for link in bsdf.inputs["Roughness"].links if link.from_node.type == "TEX_IMAGE"
                            and "_ORM" in link.from_node.image.name), None)
    if packed:
        parts = nodes.new("ShaderNodeSeparateColor")
        links.new(packed.outputs["Color"], parts.inputs["Color"])
        links.new(parts.outputs["Green"], bsdf.inputs["Roughness"])
        links.new(parts.outputs["Blue"], bsdf.inputs["Metallic"])
bpy.ops.export_scene.gltf(filepath=str(source.with_suffix('.glb')), export_animations=False, export_morph=False)
