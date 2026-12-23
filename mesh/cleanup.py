"""Stage 3: raw generated mesh -> UE-ready FBX, headless in Blender.

usage: blender -b --python cleanup.py -- in.glb out_dir (--size 0.18 | --height 1.8) [--tris 5000 20000] [--texture 2048] [--occlusion] [--glow 5 [--glow-colors #40e0d0]]
For each budget writes <out_dir>/<name>_<tris>.fbx with baked textures and UCX_ convex hulls,
the same mesh as .glb (without the hulls, for web viewers), <name>_<tris>-preview.png (4 Cycles views) and <name>.json with sizes and timings.
"""
import argparse, json, math, os, subprocess, sys, time
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

import bmesh
import bpy
import numpy as np
import xatlas  # not bundled with Blender: setup installs it into Blender's Python
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import collision
import glow
import tones
from surface_fit import refit

# Where the origin of a prop that doesn't just stand on its base lies between its least and greatest x, y and z. Its front faces -y.
PIVOTS = {"hangs": (.5, .5, 1), "wall": (.5, 1, .5), "door": (0, .5, 0), "lid": (.5, 1, 0)}

parser = argparse.ArgumentParser()
parser.add_argument("input", type=Path)
parser.add_argument("out", type=Path)
measure = parser.add_mutually_exclusive_group(required=True)
measure.add_argument("--size", type=float, help="real length of the longest side in meters, however it lies")
measure.add_argument("--height", type=float, help="real height in meters")
parser.add_argument("--tris", type=int, nargs="+", default=[5000, 20000])
parser.add_argument("--texture", type=int, default=2048)
parser.add_argument("--low-resolution", type=int, default=0, help="CuMesh rebuild grid, for one-cell surface refitting")
parser.add_argument("--reference", type=Path, help="front-view character cutout for detail recovery")
parser.add_argument("--match", type=Path, help="cutout whose colors the mesh gets")
parser.add_argument("--occlusion", action="store_true", help="bake ambient occlusion too")
parser.add_argument("--pivot", choices=["stands", *PIVOTS], default="stands", help="how the prop is used, which decides its origin")
parser.add_argument("--glow", type=float, default=0, help="strength of the glow, 0 for none")
parser.add_argument("--glow-colors", nargs="+", help="colors of the parts that glow, else the brightest ones")
args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
args.out.mkdir(parents=True, exist_ok=True)
name = args.input.stem
TRELLIS_PYTHON = Path(os.environ["MESH_MODELS"]) / "trellis2/env/bin/python"
stats = {"input": str(args.input)}


def timed(key):
    start = time.perf_counter()
    return lambda: stats.__setitem__(key, round(time.perf_counter() - start, 2))


def tri_count(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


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


def longest_side(points):
    """Along the world's axes or, where that box is tighter, the mesh's own: a spear often stands diagonally."""
    centered = points - points.mean(0)
    own = centered @ np.linalg.svd(centered.T @ centered)[0]
    return max(min((np.ptp(points, 0), np.ptp(own, 0)), key=np.prod))


def picture(path):
    image = bpy.data.images.load(str(path))
    width, height = image.size
    pixels = np.empty(width * height * 4, np.float32)
    image.pixels.foreach_get(pixels)
    bpy.data.images.remove(image)
    return pixels.reshape(height, width, 4)[::-1]


# --- import as one high-poly object, in meters, origin at the base until the export -----------------------------
done = timed("import_s")
bpy.ops.wm.read_factory_settings(use_empty=True)
if args.input.suffix.lower() in (".glb", ".gltf"):
    bpy.ops.import_scene.gltf(filepath=str(args.input))
else:
    bpy.ops.wm.ply_import(filepath=str(args.input))
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
bpy.ops.object.select_all(action="DESELECT")
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
high = bpy.context.view_layer.objects.active
high.parent = None
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
# Attach TRELLIS's linear data before welding changes vertex order. Older PLYs only have base color.
channels = ()
material_path = args.input.with_suffix(".material.npy")
if args.input.suffix == ".ply" and material_path.exists():
    channels = ("Roughness", "Metallic")
    values = np.load(material_path)
    if values.shape != (len(high.data.vertices), len(channels)) or values.dtype != np.uint8:
        raise ValueError(f"{material_path} does not match {args.input}")
    for channel, data in zip(channels, values.T):
        attr = high.data.attributes.new(channel, "FLOAT", "POINT")
        attr.data.foreach_set("value", data.astype(np.float32) / 255)
# Where on the mesh model's own surface every point is, to read its color grid there. full_color.py tells
# them from texels without a point by the distance it adds.
grid_path = args.input.with_suffix(".grid.npz")
if grid_path.exists():
    places = np.array([v.co[:] for v in high.data.vertices], np.float32) + 10
    high.data.attributes.new("Place", "FLOAT_VECTOR", "POINT").data.foreach_set("vector", places.ravel())
# Exporters split vertices at flat-shaded edges and UV seams; decimation needs them welded.
# Generated high-poly meshes also have large patches of inward-wound faces, which otherwise bake inverted normals.
bm = bmesh.new()
bm.from_mesh(high.data)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(high.data)
bm.free()
high.data.shade_smooth()
for o in list(bpy.context.scene.objects):
    if o is not high:
        bpy.data.objects.remove(o)
corners = np.array([v.co[:] for v in high.data.vertices])
low_c, high_c = corners.min(0), corners.max(0)
scale = args.size / longest_side(corners) if args.size else args.height / (high_c[2] - low_c[2])
height = float(high_c[2] - low_c[2]) * scale
base = Vector(((low_c[0] + high_c[0]) / 2, (low_c[1] + high_c[1]) / 2, low_c[2]))
fit = Matrix.Diagonal((scale, scale, scale, 1)) @ Matrix.Translation(-base)
high.data.transform(fit)
high.data.update()
stats["height_m"] = height
stats["size_m"] = [round(float(x), 4) for x in (high_c - low_c) * scale]
stats["input_tris"] = tri_count(high)

# A mesh with vertex colors and no image texture (TRELLIS export) gets a material that shows them.
has_image = any(n.type == "TEX_IMAGE" for m in high.data.materials if m and m.node_tree for n in m.node_tree.nodes)
if not has_image and high.data.color_attributes:
    mat = bpy.data.materials.new("vertex_color")
    nodes = mat.node_tree.nodes
    attr = nodes.new("ShaderNodeVertexColor")
    attr.layer_name = high.data.color_attributes[0].name
    mat.node_tree.links.new(attr.outputs["Color"], nodes["Principled BSDF"].inputs["Base Color"])
    high.data.materials.clear()
    high.data.materials.append(mat)
match = lambda colors: colors
if high.data.color_attributes:
    attribute = high.data.color_attributes[0]
    colors = np.empty(len(attribute.data) * 4, np.float32)
    attribute.data.foreach_get("color_srgb", colors)
    colors = colors.reshape(-1, 4)
    if args.match:
        points = np.array([v.co[:] for v in high.data.vertices])
        match = tones.matching(points, colors[:, :3], picture(args.match))
        colors[:, :3] = match(colors[:, :3])
        attribute.data.foreach_set("color_srgb", colors.ravel())
    stats["palette"] = glow.palette(np.clip(colors[:, :3], 0, 1))
done()
stats["device"] = use_cycles(16)

# --- one low-poly per budget: decimate, unwrap, bake base color from the high-poly ------------------
def make_low(tris):
    # TRELLIS meshes are open shells with non-manifold patches, where Blender's decimate stalls far above the budget
    # (90k to 380k tris for a 5k target). mesh_trellis.py simplifies them on the GPU and leaves <name>_<tris>.ply
    # beside the input; use that when it's there.
    simplified = args.input.with_name(f"{name}_{tris}.ply")
    if simplified.exists():
        bpy.ops.wm.ply_import(filepath=str(simplified))
        low = bpy.context.view_layer.objects.active
        low.data.transform(fit)
        low.data.materials.clear()
    else:
        low = high.copy()
        low.data = high.data.copy()
        bpy.context.collection.objects.link(low)
        mod = low.modifiers.new("decimate", "DECIMATE")
        mod.ratio = min(1.0, tris / max(1, tri_count(high)))
        bpy.context.view_layer.objects.active = low
        bpy.ops.object.modifier_apply(modifier=mod.name)
    # Simplified TRELLIS meshes come with many triangles wound inward. Blender renders both sides, so its previews
    # look fine, but Unreal culls back faces and the mesh shows up shredded.
    bm = bmesh.new()
    bm.from_mesh(low.data)
    before = [f.normal.copy() for f in bm.faces]
    bmesh.ops.triangulate(bm, faces=bm.faces)  # xatlas takes triangles
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    stats[f"lod{tris}_flipped"] = sum(f.normal.dot(n) < 0 for f, n in zip(bm.faces, before))
    bm.to_mesh(low.data)
    bm.free()
    if args.low_resolution > 0 and simplified.exists():
        bpy.context.view_layer.update()
        stats[f"lod{tris}_refit"] = refit(low.data, high, max(high.dimensions) / args.low_resolution)
    # Flat shading shows every facet of a 20k-triangle mesh; smooth all but real creases.
    low.data.shade_smooth()
    low.data.set_sharp_from_angle(angle=math.radians(40))
    low.name = f"{name}_{tris}"
    bpy.context.view_layer.objects.active = low
    bpy.ops.object.select_all(action="DESELECT")
    low.select_set(True)
    stats[f"lod{tris}_uv_coverage"], stats[f"lod{tris}_uv_charts"] = unwrap(low)
    return low


def unwrap(low):
    """UVs from xatlas: smart_project cut simplified meshes into thousands of tiny islands that left most of the texture
    black, so texels were coarse and seams bled black into the colour."""
    mesh = low.data
    vertices = np.empty(len(mesh.vertices) * 3, np.float32)
    mesh.vertices.foreach_get("co", vertices)
    faces = np.empty(len(mesh.polygons) * 3, np.int32)
    mesh.polygons.foreach_get("vertices", faces)
    atlas = xatlas.Atlas()
    atlas.add_mesh(vertices.reshape(-1, 3), faces.reshape(-1, 3))
    pack = xatlas.PackOptions()
    pack.resolution = args.texture
    pack.padding = 4
    atlas.generate(pack_options=pack)
    _, indices, uvs = atlas[0]
    while mesh.uv_layers:
        mesh.uv_layers.remove(mesh.uv_layers[0])
    mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", uvs[indices.reshape(-1)].reshape(-1))
    return round(atlas.utilization, 3), atlas.chart_count


def recover_detail(low, image):
    # Use the same low mesh and UVs that will be exported. Vertex colors alone undersample eyes and teeth.
    mesh = low.data
    indices = np.array([loop.vertex_index for loop in mesh.loops]).reshape(-1, 3)
    with TemporaryDirectory() as temp:
        geometry = Path(temp) / "surface.npz"
        np.savez(geometry, height=height, positions=np.array([v.co[:] for v in mesh.vertices])[indices],
                 normals=np.array([v.normal[:] for v in mesh.vertices])[indices],
                 uv=np.array([p.uv[:] for p in mesh.uv_layers.active.data]).reshape(-1, 3, 2))
        status = subprocess.check_output([TRELLIS_PYTHON, Path(__file__).with_name("reference_detail.py"), geometry,
                                         args.reference, image.filepath_raw], text=True)
    stats["reference_detail"] = status.strip() == "applied"
    if stats["reference_detail"]:
        image.reload()


def bake_textures(low, size):
    """Base color, and the high-poly's surface detail as a tangent-space normal map, so a low budget still shows it."""
    mat = bpy.data.materials.new(f"M_{low.name}")
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.8
    low.data.materials.clear()
    low.data.materials.append(mat)
    bpy.ops.object.select_all(action="DESELECT")
    high.select_set(True)
    low.select_set(True)
    bpy.context.view_layer.objects.active = low
    bake = bpy.context.scene.render.bake
    bake.use_selected_to_active = True
    # Refitted meshes sit within ~1 grid cell of the high-poly; a 1% cage avoids shooting across collars/necks.
    refitted = stats.get(f"lod{low.name.rsplit('_', 1)[-1]}_refit", False)
    bake.cage_extrusion = (0.01 if refitted else 0.02) * max(stats["size_m"])
    bake.margin = 16  # wide enough that lower mips of small charts do not pull in the black background

    def new_map(kind, float_buffer=False):
        image = bpy.data.images.new(f"T_{low.name}_{kind}", size, size, float_buffer=float_buffer, alpha=glass and kind == "BaseColor")
        image.colorspace_settings.name = "sRGB" if kind == "BaseColor" else "Non-Color"
        tex = nodes.new("ShaderNodeTexImage")
        tex.image = image
        nodes.active = tex
        return tex

    @contextmanager
    def showing(attribute, output):
        # Emission copies the values without lighting.
        tree = high.active_material.node_tree
        surface = tree.nodes["Material Output"].inputs["Surface"]
        original = surface.links[0].from_socket
        attr = tree.nodes.new("ShaderNodeAttribute")
        attr.attribute_name = attribute
        emission = tree.nodes.new("ShaderNodeEmission")
        tree.links.new(attr.outputs[output], emission.inputs["Color"])
        tree.links.new(emission.outputs[0], surface)
        yield
        tree.links.new(original, surface)
        tree.nodes.remove(emission)
        tree.nodes.remove(attr)

    def full_color():
        """The mesh model's own values at every texel: red, green, blue, roughness, metallic and opacity."""
        tex = new_map("Place", float_buffer=True)
        cycles = bpy.context.scene.cycles
        # One sample is a point on the surface. The average of several can be anywhere, also when some of them miss,
        # and so can what a margin makes up.
        samples, cycles.samples = cycles.samples, 1
        margin, bake.margin = bake.margin, 0
        with showing("Place", "Vector"):
            bpy.ops.object.bake(type="EMIT")
        cycles.samples, bake.margin = samples, margin
        pixels = np.empty(size * size * 4, np.float32)
        tex.image.pixels.foreach_get(pixels)
        bpy.data.images.remove(tex.image)
        nodes.remove(tex)
        with TemporaryDirectory() as temp:
            places, colors = Path(temp) / "places.npy", Path(temp) / "colors.npy"
            np.save(places, pixels.reshape(size, size, 4)[:, :, :3])
            subprocess.check_call([TRELLIS_PYTHON, Path(__file__).with_name("full_color.py"), grid_path, places, colors])
            values = np.load(colors).reshape(size * size, -1)
        values[:, :3] = match(values[:, :3])
        return values

    def paint_map(kind, values, opacity=1):
        tex = new_map(kind)
        pixels = np.ones((size * size, 4), np.float32)
        pixels[:, :3], pixels[:, 3] = values, opacity
        tex.image.pixels.foreach_set(pixels.ravel())
        store(tex.image)
        return tex

    def bake_map(kind, bake_type):
        tex = new_map(kind)
        image = tex.image
        bpy.ops.object.bake(type=bake_type, pass_filter={"COLOR"} if bake_type == "DIFFUSE" else set())
        if kind == "Normal":
            # Tangent-space normals with Z < 0.1 (blue < 0.55) are inverted backface/cross-wall ray hits; flatten them.
            pixels = np.empty(len(image.pixels), np.float32)
            image.pixels.foreach_get(pixels)
            pixels = pixels.reshape(-1, 4)
            bad = pixels[:, 2] < 0.55
            if bad.any():
                pixels[bad, :3] = (0.5, 0.5, 1.0)
                image.pixels.foreach_set(pixels.ravel())
        store(image)
        return tex

    def store(image):
        image.filepath_raw = str(args.out / f"{image.name}.png")
        image.file_format = "PNG"
        image.save()

    glass = False
    values = full_color() if grid_path.exists() else None
    # A character would show its empty head behind its glasses.
    opacity = 1 if values is None or values.shape[1] < 6 or args.reference else values[:, 5]
    glass = bool(np.mean(opacity < 1) > .002)
    base = bake_map("BaseColor", "DIFFUSE") if values is None else paint_map("BaseColor", values[:, :3], opacity)
    if args.reference:
        recover_detail(low, base.image)
    links.new(base.outputs["Color"], bsdf.inputs["Base Color"])
    pixels = np.array(base.image.pixels[:], np.float32).reshape(-1, 4)
    if args.reference and "palette" in stats:
        # The eyes of a character are often only in its picture.
        stats["palette"] += glow.standout(pixels[:, :3], stats["palette"])
    if args.glow and "palette" in stats:
        stats["glow"] = {"strength": args.glow, "colors": args.glow_colors or glow.brightest(stats["palette"])}
        pixels[:, :3] *= glow.mask(pixels[:, :3], stats["palette"], stats["glow"]["colors"])[:, None]
        links.new(paint_map("Emissive", pixels[:, :3]).outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = args.glow
    normal_map = nodes.new("ShaderNodeNormalMap")
    links.new(bake_map("Normal", "NORMAL").outputs["Color"], normal_map.inputs["Color"])
    links.new(normal_map.outputs["Normal"], bsdf.inputs["Normal"])
    # FBX needs separate images; glTF packs G/B on export.
    for column, channel in enumerate(channels):
        if values is None:
            with showing(channel, "Fac"):
                tex = bake_map(channel, "EMIT")
        else:
            tex = paint_map(channel, values[:, 3 + column, None])
        links.new(tex.outputs["Color"], bsdf.inputs[channel])
    if args.occlusion:
        scene = bpy.context.scene
        scene.world = scene.world or bpy.data.worlds.new("occlusion")
        # Only nearby parts shade each other: crevices go dark, the open inside of a crate doesn't go black.
        scene.world.light_settings.distance = 0.15 * max(high.dimensions)
        samples, scene.cycles.samples = scene.cycles.samples, 64
        occlusion = bake_map("AmbientOcclusion", "AO").outputs["Color"]
        scene.cycles.samples = samples
        # Where Blender's glTF export looks for it.
        group = nodes.new("ShaderNodeGroup")
        group.node_tree = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        group.node_tree.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
        links.new(occlusion, group.inputs["Occlusion"])
    if glass:
        stats["glass"] = True
        split_glass(low, opacity.reshape(size, size), base.name)


def split_glass(low, opacity, base):
    """Glass gets a material of its own, since viewers blend all of a see-through one without sorting what is behind."""
    mesh, size = low.data, len(opacity)
    pane = low.active_material.copy()
    links = pane.node_tree.links
    links.new(pane.node_tree.nodes[base].outputs["Alpha"], pane.node_tree.nodes["Principled BSDF"].inputs["Alpha"])
    mesh.materials.append(pane)
    corners = np.array([p.uv[:] for p in mesh.uv_layers.active.data]).reshape(-1, 3, 2)
    points = np.concatenate([corners * .8 + corners.mean(1, keepdims=True) * .2, corners.mean(1, keepdims=True)], 1)
    x, y = np.clip((points * size).astype(int), 0, size - 1).transpose(2, 0, 1)
    mesh.polygons.foreach_set("material_index", (opacity[y, x] < 1).any(1).astype(np.int32))


@contextmanager
def one_material(low):
    """In Unreal the opacity in the base color does it all."""
    mesh = low.data
    if len(mesh.materials) == 1:
        yield
        return
    faces = np.empty(len(mesh.polygons), np.int32)
    mesh.polygons.foreach_get("material_index", faces)
    pane = mesh.materials.pop(index=1)
    mesh.polygons.foreach_set("material_index", np.zeros_like(faces))
    yield
    mesh.materials.append(pane)
    mesh.polygons.foreach_set("material_index", faces)


@contextmanager
def packed_maps(low):
    """Occlusion, roughness and metallic in one texture's red, green and blue, which Unreal reads at the cost of one.
    glTF keeps the separate ones, since Blender packs them itself."""
    bsdf = low.active_material.node_tree.nodes["Principled BSDF"]
    links = low.active_material.node_tree.links
    maps = {}
    for channel in ("AmbientOcclusion", *channels):
        image = bpy.data.images.get(f"T_{low.name}_{channel}")
        if image:
            pixels = np.empty(len(image.pixels), np.float32)
            image.pixels.foreach_get(pixels)
            maps[channel] = pixels[::4]
    if "Roughness" not in maps:
        yield
        return
    values = np.ones((len(maps["Roughness"]), 4), np.float32)
    for column, channel in enumerate(("AmbientOcclusion", "Roughness", "Metallic")):
        if channel in maps:
            values[:, column] = maps[channel]
    image = bpy.data.images.new(f"T_{low.name}_ORM", args.texture, args.texture)
    image.colorspace_settings.name = "Non-Color"
    image.pixels.foreach_set(values.ravel())
    image.filepath_raw = str(args.out / f"{image.name}.png")
    image.file_format = "PNG"
    image.save()
    node = low.active_material.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    # FBX has no slot for it, and only textures in a slot are embedded. The importer finds it by its name.
    sockets = {channel: bsdf.inputs[channel].links[0].from_socket for channel in channels}
    links.new(node.outputs["Color"], bsdf.inputs["Roughness"])
    links.remove(bsdf.inputs["Metallic"].links[0])
    yield
    for channel, socket in sockets.items():
        links.new(socket, bsdf.inputs[channel])
    low.active_material.node_tree.nodes.remove(node)


def pivot(low):
    points = np.array([v.co[:] for v in low.data.vertices])
    return Vector(points.min(0) + np.array(PIVOTS[args.pivot]) * np.ptp(points, 0))


def convex_hull(points):
    bm = bmesh.new()
    for point in points:
        bm.verts.new(point)
    bmesh.ops.convex_hull(bm, input=bm.verts, use_existing_faces=False)
    return bm


def add_collision(low):
    mesh = low.data
    points = np.array([v.co[:] for v in mesh.vertices])
    whole = convex_hull(points)
    pieces = []
    if not args.reference:  # characters collide by their skeleton
        mesh.calc_loop_triangles()
        triangles = np.array([t.vertices[:] for t in mesh.loop_triangles])
        pieces = [convex_hull(piece) for piece in collision.parts(points, triangles, whole.calc_volume())]
    hulls = []
    for index, bm in enumerate(pieces or [whole]):
        # Unreal reads the name as collision for the mesh it names.
        hull = bpy.data.objects.new(f"UCX_{low.name}_{index:02}", bpy.data.meshes.new("hull"))
        bm.to_mesh(hull.data)
        bpy.context.collection.objects.link(hull)
        hulls.append(hull)
    stats["collision_parts"] = len(hulls)
    return hulls


def export_fbx(objects, path):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.ops.export_scene.fbx(
        filepath=str(path), use_selection=True, apply_scale_options="FBX_SCALE_UNITS",
        axis_forward="-Y", axis_up="Z", mesh_smooth_type="FACE", path_mode="COPY", embed_textures=True,
        bake_space_transform=False, add_leaf_bones=False,
    )


def export_glb(low, path):
    bpy.ops.object.select_all(action="DESELECT")
    low.select_set(True)
    bpy.ops.export_scene.gltf(filepath=str(path), use_selection=True, export_format="GLB")


def render_preview(low, path):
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
    size = max(stats["size_m"])
    cam.data.clip_start = size * 0.1  # the default hides things under 5 cm
    center = Vector((0, 0, stats["size_m"][2] / 2))
    # Close enough that the sphere around it fills the view, so nothing long or flat ends up tiny and nothing is cut off.
    distance = 1.05 * Vector(stats["size_m"]).length / 2 / math.sin(cam.data.angle / 2)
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


for tris in args.tris:
    done = timed(f"lod{tris}_s")
    low = make_low(tris)
    bake_textures(low, args.texture)
    render_preview(low, args.out / f"{low.name}-preview.png")
    if args.pivot in PIVOTS:
        low.data.transform(Matrix.Translation(-pivot(low)))
    hulls = add_collision(low)
    with one_material(low), packed_maps(low):
        export_fbx([low, *hulls], args.out / f"{low.name}.fbx")
    export_glb(low, args.out / f"{low.name}.glb")
    stats[f"lod{tris}_tris"] = tri_count(low)
    # Edges with one face are holes or ragged rims: the shape faults a better seed avoids.
    bm = bmesh.new()
    bm.from_mesh(low.data)
    stats[f"lod{tris}_open_edges"] = sum(e.is_boundary for e in bm.edges)
    bm.free()
    for hull in hulls:
        bpy.data.objects.remove(hull)
    low.hide_set(True)
    done()

(args.out / f"{name}.json").write_text(json.dumps(stats, indent=2))
print(json.dumps(stats))
