"""Run with `python3 test/export_catalog_test.py`; no Unreal installation needed."""

import asyncio
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest


class Asset:
    def __init__(self, name, unreadable=False):
        self.asset_name = name
        self.package_name = f"/Game/{name}"
        self.asset_class_path = SimpleNamespace(asset_name="StaticMesh")
        self.unreadable = unreadable
        self.loads = 0

    def get_tag_value(self, tag):
        return None

    def get_asset(self):
        self.loads += 1
        if self.unreadable:
            raise RuntimeError("could not load mesh")
        return self


class ExportProfileTest(unittest.TestCase):
    def test_timings_keep_the_manifest_and_survive_resume(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            mesh, broken = Asset("Mesh"), Asset("Broken", unreadable=True)
            registry = SimpleNamespace(get_assets_by_path=lambda *a, **kw: [mesh, broken], get_dependencies=lambda *a: [])
            unreal = SimpleNamespace(GLTFMaterialBakeMode=SimpleNamespace(DISABLED=0),
                                     AssetRegistryHelpers=SimpleNamespace(get_asset_registry=lambda: registry),
                                     AssetRegistryDependencyOptions=lambda **kw: kw,
                                     Paths=SimpleNamespace(convert_relative_path_to_full=lambda path: path, project_content_dir=lambda: temp))

            async def thumbnails(tool, assetPaths):
                return [{"mimeType": "image/png", "data": ""} for _ in assetPaths]

            async def no_wait(seconds):
                pass

            source = Path(__file__).resolve().parents[1] / "unreal" / "export_catalog.py"
            env = {"unreal": unreal, "call_tool": thumbnails, "asyncio": SimpleNamespace(sleep=no_wait)}
            exec(compile(source.read_text(), str(source), "exec"), env)
            env["FACTS"] = {"static-mesh": lambda obj, data: data.update({"lods": 1})}
            baked = []

            def media(obj, kind, base, bake_mesh=False):
                if bake_mesh:
                    baked.append(obj.asset_name)
                return "model", ".glb"

            env["export_media"] = media

            def export(name, profile=False):
                manifest = root / name / "exported.json"
                manifest.parent.mkdir(exist_ok=True)
                result = asyncio.run(env["export_catalog"]("pack", "/Game", manifest, profile=profile))
                journal = manifest.with_stem("exported-done").with_suffix(".jsonl")
                entries = [json.loads(line) for line in journal.read_text().splitlines()]
                return result, json.loads(manifest.read_text()), entries

            baseline, expected, plain = export("baseline")
            result, manifest, entries = export("profile", True)
            self.assertEqual(manifest, expected)
            self.assertNotIn("profile", baseline)
            self.assertNotIn("profileMs", plain[0])
            self.assertEqual(set(entries[0]["profileMs"]), {"load", "facts", "media"})
            self.assertEqual(set(entries[1]["profileMs"]), {"load"})
            self.assertEqual(result["profile"]["byKind"]["static-mesh"]["assets"], 2)
            self.assertEqual(result["profile"]["byKind"]["static-mesh"]["errors"], 1)
            self.assertEqual(len(result["profile"]["slowest"]), 2)
            resumed, again, preserved = export("profile", True)
            self.assertEqual(resumed["profile"]["resumedAssets"], 2)
            self.assertEqual(resumed["profile"]["byKind"], {})
            self.assertEqual((again, preserved, mesh.loads, broken.loads), (manifest, entries, 2, 2))
            target = root / "backfill.json"
            asyncio.run(env["export_catalog"]("pack", "/Game", target, material_paths=["/Game/Mesh.Mesh"]))
            partial = json.loads(target.read_text())
            self.assertTrue(partial["materialBackfill"])
            self.assertEqual(partial["packages"], {})
            self.assertEqual([row["path"] for row in partial["assets"]], ["/Game/Mesh.Mesh"])
            self.assertNotIn("previews", partial["assets"][0])
            self.assertEqual((baked, mesh.loads, broken.loads), (["Mesh"], 3, 2))


if __name__ == "__main__":
    unittest.main()
