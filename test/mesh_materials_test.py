"""Run with $MESH_MODELS/trellis2/env/bin/python test/mesh_materials_test.py. No model weights needed."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import trimesh


class MeshMaterialsTest(unittest.TestCase):
    def test_cleanup_preserves_linear_material_values(self):
        blender = Path(os.environ["MESH_MODELS"]) / "blender"
        cleanup = Path(__file__).resolve().parents[1] / "mesh" / "cleanup.py"
        with TemporaryDirectory() as temp:
            root = Path(temp)
            sphere = trimesh.creation.icosphere(subdivisions=4)
            # A small bright cap on a brown ball: only the cap glows.
            cap = sphere.vertices[:, 2] > .8
            sphere.visual.vertex_colors = np.where(cap[:, None], [250, 230, 60, 255], [160, 90, 40, 255]).astype(np.uint8)
            sphere.export(root / "sphere.ply")
            # A coarse shell offset by one rebuild cell must fit the source before baking.
            shell = trimesh.creation.icosphere(subdivisions=2, radius=1.02)
            shell.export(root / "sphere_1000.ply")
            np.save(root / "sphere.material.npy", np.tile(np.uint8([73, 181]), (len(sphere.vertices), 1)))
            subprocess.run([blender, "-b", "--python-exit-code", "1", "--python", cleanup, "--", root / "sphere.ply",
                            root, "--height", "1", "--texture", "256", "--tris", "1000", "--low-resolution", "100",
                            "--occlusion", "--glow", "4"],
                           check=True)
            mesh = trimesh.load(root / "sphere_1000.glb", force="mesh", process=False)
            self.assertEqual(len(mesh.faces), len(shell.faces))
            np.testing.assert_allclose(mesh.extents, [1, 1, 1], atol=.001)
            packed = np.asarray(mesh.visual.material.metallicRoughnessTexture)
            np.testing.assert_allclose(np.median(packed[:, :, 1:3], axis=(0, 1)), [73, 181], atol=1)
            material = mesh.visual.material
            glow = np.asarray(material.emissiveTexture.convert("RGB")).max(2)
            color = np.asarray(material.baseColorTexture.convert("RGB"))
            self.assertGreater(glow[color[:, :, 0] > 245].min(), 200)
            self.assertEqual(np.median(glow[(color[:, :, 0] > 155) & (color[:, :, 0] < 165)]), 0)
            self.assertIsNotNone(material.occlusionTexture)
            # FBX must work after publishing without loose PNGs beside it.
            for path in root.glob("*.png"):
                path.unlink()
            subprocess.run([blender, "-b", "--python-exit-code", "1", "--python-expr", '''
import bpy, sys
import numpy as np
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=sys.argv[-1])
bsdf = bpy.data.materials[0].node_tree.nodes["Principled BSDF"]
packed = bsdf.inputs["Roughness"].links[0].from_node.image
assert packed.name.startswith("T_sphere_1000_ORM") and packed.size[0] == 256 and packed.colorspace_settings.name == "Non-Color"
ORM = np.median(np.array(packed.pixels).reshape(-1, 4), axis=0) * 255
assert ORM[0] > 200 and abs(ORM[1] - 73) <= 1 and abs(ORM[2] - 181) <= 1, ORM
assert bsdf.inputs["Emission Strength"].default_value == 4
assert "Emissive" in bsdf.inputs["Emission Color"].links[0].from_node.image.name
assert len(bpy.data.images) == 4, list(bpy.data.images)
''', "--", root / "sphere_1000.fbx"], check=True)

    def test_textures_come_from_the_color_grid(self):
        blender = Path(os.environ["MESH_MODELS"]) / "blender"
        cleanup = Path(__file__).resolve().parents[1] / "mesh" / "cleanup.py"
        with TemporaryDirectory() as temp:
            root = Path(temp)
            sphere = trimesh.creation.icosphere(subdivisions=3)
            sphere.visual.vertex_colors = [128, 128, 128, 255]
            sphere.export(root / "sphere.ply")
            np.save(root / "sphere.material.npy", np.full((len(sphere.vertices), 2), 128, np.uint8))
            # Stripes much finer than the vertices, with a gap that the surface runs through.
            cells = np.argwhere(np.ones((128, 128, 128), bool)).astype(np.uint16)
            away = np.linalg.norm((cells + .5 - 64) / 60, axis=1)
            cells = cells[(np.abs(away - 1) < .04) & ~((np.abs(cells[:, 0].astype(int) - 64) < 6) & (cells[:, 2] > 64))]
            red = cells[:, 2] // 6 % 2 == 0
            values = np.where(red[:, None], [250, 20, 20, 60, 200], [20, 20, 250, 60, 200]).astype(np.uint8)
            to_grid = np.diag([60., 60, 60, 1])
            to_grid[:3, 3] = 64
            np.savez(root / "sphere.grid.npz", coords=cells, values=values, to_grid=to_grid)
            subprocess.run([blender, "-b", "--python-exit-code", "1", "--python", cleanup, "--", root / "sphere.ply",
                            root, "--height", "1", "--texture", "512", "--tris", "1000"], check=True, stdout=subprocess.DEVNULL)
            material = trimesh.load(root / "sphere_1000.glb", force="mesh", process=False).visual.material
            color = np.asarray(material.baseColorTexture.convert("RGB")).reshape(-1, 3).astype(int)
            packed = np.asarray(material.metallicRoughnessTexture).reshape(-1, 3)
            painted = color.max(1) > 10
            for channel in (0, 2):
                self.assertGreater((color[painted, channel] > 230).mean(), .25)
            np.testing.assert_allclose(np.median(packed[painted][:, 1:], axis=0), [60, 200], atol=2)
            # Nothing is grey like the vertices, and the gap is filled.
            self.assertLess((np.abs(color[painted] - 128).max(1) < 15).mean(), .02)

    def test_glass_is_see_through_and_has_its_own_material(self):
        blender = Path(os.environ["MESH_MODELS"]) / "blender"
        cleanup = Path(__file__).resolve().parents[1] / "mesh" / "cleanup.py"
        with TemporaryDirectory() as temp:
            root = Path(temp)
            sphere = trimesh.creation.icosphere(subdivisions=4)
            sphere.visual.vertex_colors = [128, 128, 128, 255]
            sphere.export(root / "sphere.ply")
            np.save(root / "sphere.material.npy", np.full((len(sphere.vertices), 2), 128, np.uint8))
            cells = np.argwhere(np.ones((64, 64, 64), bool)).astype(np.uint16)
            values = np.tile(np.uint8([90, 120, 90, 60, 0, 250]), (len(cells), 1))
            values[cells[:, 2] > 40, 5] = 128
            to_grid = np.diag([30., 30, 30, 1])
            to_grid[:3, 3] = 32
            np.savez(root / "sphere.grid.npz", coords=cells, values=values, to_grid=to_grid)
            subprocess.run([blender, "-b", "--python-exit-code", "1", "--python", cleanup, "--", root / "sphere.ply",
                            root, "--size", "1", "--texture", "256", "--tris", "1000"], check=True, stdout=subprocess.DEVNULL)
            parts = trimesh.load(root / "sphere_1000.glb", process=False).geometry.values()
            solid, pane = sorted(parts, key=lambda part: part.visual.material.alphaMode == "BLEND")
            self.assertEqual([solid.visual.material.alphaMode, pane.visual.material.alphaMode], [None, "BLEND"])
            self.assertGreater(pane.triangles_center[:, 1].min(), solid.triangles_center[:, 1].max() - .1)
            opacity = np.asarray(pane.visual.material.baseColorTexture)[:, :, 3]
            self.assertEqual(set(np.unique(opacity)) & {128, 250, 255}, {128, 255})
            # Unreal masks the one material by the opacity in its base color.
            subprocess.run([blender, "-b", "--python-exit-code", "1", "--python-expr", '''
import bpy, sys
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=sys.argv[-1])
mesh = bpy.data.objects["sphere_1000"].data
assert len(mesh.materials) == 1
image = mesh.materials[0].node_tree.nodes["Principled BSDF"].inputs["Base Color"].links[0].from_node.image
assert image.channels == 4 and min(image.pixels[3::4]) < .6
''', "--", root / "sphere_1000.fbx"], check=True)

    def test_size_is_the_longest_side_however_it_lies(self):
        blender = Path(os.environ["MESH_MODELS"]) / "blender"
        cleanup = Path(__file__).resolve().parents[1] / "mesh" / "cleanup.py"
        with TemporaryDirectory() as temp:
            root = Path(temp)
            for name, turn, expected in [("flat", 0, [.18, .009, .036]), ("diagonal", np.pi / 4, None)]:
                key = trimesh.creation.box([1, .2, .05]).subdivide().subdivide()
                key.visual.vertex_colors = np.full((len(key.vertices), 4), 128, np.uint8)
                key.apply_transform(trimesh.transformations.rotation_matrix(turn, [0, 0, 1]))
                key.export(root / f"{name}.ply")
                subprocess.run([blender, "-b", "--python-exit-code", "1", "--python", cleanup, "--", root / f"{name}.ply",
                                root, "--size", ".18", "--pivot", "hangs", "--texture", "64", "--tris", "1000"], check=True)
                mesh = trimesh.load(root / f"{name}_1000.glb", force="mesh", process=False)
                self.assertAlmostEqual(mesh.bounds[1][1], 0, places=5)  # hangs from its top
                if expected:
                    np.testing.assert_allclose(mesh.extents, expected, atol=.001)
                else:
                    self.assertAlmostEqual(max(mesh.bounding_box_oriented.primitive.extents), .18, places=3)


if __name__ == "__main__":
    unittest.main()
