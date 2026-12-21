"""Extract a skinned Browse model from a private copy of a generated FBX."""
import sys
from pathlib import Path

import bpy

source = Path(sys.argv[-1])
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=str(source))
bpy.ops.export_scene.gltf(filepath=str(source.with_suffix('.glb')), export_animations=False, export_morph=False)
