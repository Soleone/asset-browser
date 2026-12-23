"""Renders an object from four sides into one picture, for previews and checks."""
import math
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector


def use_cycles(samples):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
            if any(d.type == kind for d in prefs.devices):
                for d in prefs.devices:
                    d.use = d.type == kind
                scene.cycles.device = "GPU"
                return kind
        except TypeError:
            continue
    return "CPU"


def render_preview(low, path, sides):
    """Four views of one object standing at the origin. sides: its width, depth and height in meters."""
    scene = bpy.context.scene
    for o in scene.objects:
        o.hide_render = o is not low
    scene.render.resolution_x = scene.render.resolution_y = 512
    scene.render.film_transparent = False
    world = bpy.data.worlds.new("grey")
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.4, 0.4, 0.42, 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 1.0
    scene.world = world
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy = 3
    sun.rotation_euler = (math.radians(50), 0, math.radians(30))
    scene.collection.objects.link(sun)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    size = max(sides)
    cam.data.clip_start = size * 0.1  # the default hides things under 5 cm
    center = Vector((0, 0, sides[2] / 2))
    # Close enough that the sphere around it fills the view, so nothing long or flat ends up tiny and nothing is cut off.
    distance = 1.05 * Vector(sides).length / 2 / math.sin(cam.data.angle / 2)
    tiles = []
    for i, yaw in enumerate((30, 120, 210, 300)):
        direction = Vector((math.cos(math.radians(yaw)), math.sin(math.radians(yaw)), 0.45)).normalized()
        cam.location = center + direction * distance
        cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
        tile = str(path.with_name(f"_{low.name}_tile{i}.png"))
        scene.render.filepath = tile
        bpy.ops.render.render(write_still=True)
        img = bpy.data.images.load(tile)
        tiles.append(np.array(img.pixels[:]).reshape(512, 512, 4))
        bpy.data.images.remove(img)
        Path(tile).unlink()
    sheet = np.concatenate([np.concatenate(tiles[2:], 1), np.concatenate(tiles[:2], 1)], 0)
    out = bpy.data.images.new("sheet", 1024, 1024)
    out.pixels = sheet.ravel()
    out.filepath_raw = str(path)
    out.file_format = "PNG"
    out.save()
    bpy.data.objects.remove(sun)
    bpy.data.objects.remove(cam)
    for o in scene.objects:
        o.hide_render = False
