// Run explicitly against the private comparison server. No fixtures in CI.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const url = "http://127.0.0.1:4376";

test("motion.compare: serve only the 18 distinct pinned takes under neutral labels", async () => {
  const key = JSON.parse(await readFile("/mnt/d/Supplydrop/Motion/runs/M24/key.json", "utf8"));
  const hashes = new Set();
  for (const letter of "ABCDEFGHI") {
    for (const take of [1, 2]) {
      const id = letter + take;
      const response = await fetch(`${url}/${id}.glb`);
      assert.equal(response.headers.get("content-type"), "model/gltf-binary");
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.toString("ascii", 0, 4), "glTF");
      const digest = createHash("sha256").update(bytes).digest("hex");
      assert.equal(digest, key[id].hash);
      assert.ok(key[id].path.endsWith(`Motion0${take}.glb`));
      hashes.add(digest);
    }
  }
  assert.equal(hashes.size, 18);
  for (const path of ["key.json", "motion/state", "A3.glb", "Take17.glb"]) {
    assert.equal((await fetch(`${url}/${path}`)).status, 404);
  }
  for (const path of ["motion/generate", "export/17"]) {
    assert.equal((await fetch(`${url}/${path}`, { method: "POST" })).status, 404);
  }
});
