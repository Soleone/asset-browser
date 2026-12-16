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
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=sys.argv[-1])
bsdf = bpy.data.materials[0].node_tree.nodes["Principled BSDF"]
for name in ("Roughness", "Metallic"):
    image = bsdf.inputs[name].links[0].from_node.image
    assert image.size[0] == 256 and image.colorspace_settings.name == "Non-Color", name
assert bsdf.inputs["Emission Strength"].default_value == 4
assert "Emissive" in bsdf.inputs["Emission Color"].links[0].from_node.image.name
assert any("AmbientOcclusion" in image.name for image in bpy.data.images)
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
                                root, "--size", ".18", "--texture", "64", "--tris", "1000"], check=True)
                mesh = trimesh.load(root / f"{name}_1000.glb", force="mesh", process=False)
                if expected:
                    np.testing.assert_allclose(mesh.extents, expected, atol=.001)
                else:
                    self.assertAlmostEqual(max(mesh.bounding_box_oriented.primitive.extents), .18, places=3)


if __name__ == "__main__":
    unittest.main()
