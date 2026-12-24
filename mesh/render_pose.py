"""Stage 4: render a skeletal mesh FBX in its bind pose, front view, as the pose reference for character images.

usage: blender -b --python render_pose.py -- SKM_Manny_Simple.fbx out.png
"""
import math, sys
from pathlib import Path

import bpy
from mathutils import Vector

source, out = (Path(a) for a in sys.argv[sys.argv.index("--") + 1:])
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=str(source))
sys.path.insert(0, str(Path(__file__).parent))
from open_hands import open_hands
open_hands(next(o for o in bpy.context.scene.objects if o.type == "ARMATURE"))
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
points = [o.matrix_world @ Vector(c) for o in meshes for c in o.bound_box]
low = Vector(min(p[i] for p in points) for i in range(3))
high = Vector(max(p[i] for p in points) for i in range(3))
center, height = (low + high) / 2, high.z - low.z

mat = bpy.data.materials.new("clay")
bsdf = mat.node_tree.nodes["Principled BSDF"]
bsdf.inputs["Base Color"].default_value = (0.75, 0.75, 0.75, 1)
bsdf.inputs["Roughness"].default_value = 0.7
for o in meshes:
    o.data.materials.clear()
    o.data.materials.append(mat)

scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 32
scene.render.resolution_x = scene.render.resolution_y = 1024
world = bpy.data.worlds.new("grey")
world.node_tree.nodes["Background"].inputs[0].default_value = (0.55, 0.55, 0.57, 1)
scene.world = world
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
cam.data.type = "ORTHO"
cam.data.ortho_scale = height * 1.1
# UE characters face +X in Unreal, which the FBX importer turns into -Y in Blender: look at the front from -Y.
cam.location = (center.x, center.y - height * 3, center.z)
cam.rotation_euler = (math.radians(90), 0, 0)
scene.collection.objects.link(cam)
scene.camera = cam
light = bpy.data.objects.new("key", bpy.data.lights.new("key", "SUN"))
light.data.energy = 2.5
light.rotation_euler = (math.radians(70), 0, math.radians(-20))
scene.collection.objects.link(light)
scene.render.filepath = str(out)
bpy.ops.render.render(write_still=True)
print("bounds", [round(v, 3) for v in low], [round(v, 3) for v in high])
