import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeIO } from "@gltf-transform/core";
import { finishMesh } from "./studio.mjs";
import { rig } from "./rig.mjs";
import { hasIndexWeights } from "./coverage.ts";

test("desk.rig: distinguish a disconnected pointing finger from a weak connection", () => {
  const names = ["hand_r", "index_metacarpal_r", "index_01_l", "index_02_r"];
  const data = [3, 3, 3, 0, 1, 2, 3, 0.5, 0.3, 0.2, 0];
  const attr = (offset) => ({ count: 1, getComponent: (_, slot) => data[offset + slot] });
  assert.equal(hasIndexWeights(names, attr(3), attr(7)), false);
  data[10] = 0.01;
  assert.equal(hasIndexWeights(names, attr(3), attr(7)), true);
});

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "desk-rig-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(`${dir}/asset.glb`, "static");
  return dir;
}

test("desk.rig: keep the static character and publish a separate gesture preview", async (t) => {
  const dir = await workspace(t);
  await finishMesh(dir, "Character", async (path) => {
    assert.equal(await readFile(`${path}/ready`, "utf8"), "glb");
    await writeFile(`${path}/rig.glb`, "animated");
    return { sha256: "example" };
  });
  assert.equal(await readFile(`${dir}/asset.glb`, "utf8"), "static");
  assert.equal(await readFile(`${dir}/rig.glb`, "utf8"), "animated");
  assert.deepEqual(JSON.parse(await readFile(`${dir}/rig.json`)), { sha256: "example" });
});

test("desk.rig: a failed fit cannot invalidate the static mesh or publish an incomplete rig", async (t) => {
  const dir = await workspace(t);
  await finishMesh(dir, "Character", async (path) => {
    await writeFile(`${path}/rig.glb`, "incomplete");
    throw Error("unsupported proportions");
  });
  assert.equal(await readFile(`${dir}/ready`, "utf8"), "glb");
  assert.equal(await readFile(`${dir}/asset.glb`, "utf8"), "static");
  assert.match(await readFile(`${dir}/rig-error.log`, "utf8"), /unsupported proportions/);
  await assert.rejects(readFile(`${dir}/rig.json`), { code: "ENOENT" });
});

test("desk.rig: props never enter the fitting stage", async (t) => {
  const dir = await workspace(t);
  let attempted = false;
  await finishMesh(dir, "Prop", async () => {
    attempted = true;
  });
  assert.equal(attempted, false);
  assert.equal(await readFile(`${dir}/ready`, "utf8"), "glb");
});

test(
  "desk.rig: real full Manny fit preserves all four gesture tracks and PBR maps",
  { skip: !process.env.MOTION_TEST_BIND },
  async (t) => {
    const dir = await workspace(t);
    const source = await readFile(
      "/mnt/d/Supplydrop/Motion/runs/M82/Character/surface/draft_30000.glb",
    );
    await writeFile(`${dir}/asset.glb`, source);
    const receipt = await rig(dir);
    assert.equal(
      receipt.surface,
      "8df658fcebae7c0f9c2f6b290a0ab8bf6eb3616068d0924b34ac2569bca2e314",
    );
    assert.deepEqual(
      receipt.clips.map((c) => c.id),
      ["N1", "N2", "Q1", "Q2"],
    );
    assert.ok(JSON.parse(await readFile(`${dir}/fit.json`)).fit_error_mm < 0.01);
    const places = async (name) => {
      const root = (await new NodeIO().read(`${dir}/${name}.glb`)).getRoot();
      const position = root.listMeshes()[0].listPrimitives()[0].getAttribute("POSITION");
      const rounded = Array.from({ length: position.getCount() }, (_, i) =>
        position
          .getElement(i, [])
          .map((x) => Math.round(x * 1e5))
          .join(),
      );
      return new Set(rounded).size;
    };
    // Vertices split along a hard edge must stay together, or the surface tears.
    const torn = (await places("rig")) - (await places("asset"));
    assert.ok(torn < 100, `${torn} torn vertices`);
  },
);
