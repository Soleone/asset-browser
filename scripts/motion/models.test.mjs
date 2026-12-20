import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirmImage, subscriptionImage } from "./studio.mjs";
import { subscriptionPrompt } from "./adapters.ts";
import { readFileSync } from "node:fs";
import { localModels, withModels } from "./models.mjs";

test("desk.models: GPT Image sends only confirmed text and saves an unseeded receipt", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gpt-reference-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const job = { medium: "Character", seed: 83, imageModel: "openai" };
  const effective = "A sentry";
  const confirmedPrompt = subscriptionPrompt(job.medium, effective);
  for (const request of [{ effective }, { effective: "different", confirmedPrompt }])
    assert.throws(() => confirmImage(job, request), /Review/);
  confirmImage(job, { effective, confirmedPrompt });
  await subscriptionImage(dir, job, async (text, images) => {
    assert.equal(text, confirmedPrompt);
    assert.deepEqual(images, []);
    return [Buffer.from("fixture")];
  });
  const receipt = JSON.parse(readFileSync(join(dir, "openai-83.json"), "utf8"));
  assert.equal(receipt.seed, null);
  assert.equal(receipt.prompt, confirmedPrompt);
  assert.equal(readFileSync(join(dir, "ready"), "utf8"), "png");
});

test("desk.models: only enabled models are offered; no writes to settings", (t) => {
  const root = mkdtempSync(join(tmpdir(), "model-list-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "catalog.sqlite");
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE hidden_models (id TEXT PRIMARY KEY); INSERT INTO hidden_models VALUES ('hidream')",
  );
  db.close();
  for (const folder of ["image/.venv", "hidream/env", "flux3/env", "pixal3d/env", "trellis2/env"]) {
    const bin = join(root, folder, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "python"), "");
  }
  writeFileSync(join(root, "trellis2/.installing"), "");
  const models = localModels(file, root);
  assert.deepEqual(
    models.image.map((m) => m.value),
    ["flux2", "openai"],
  );
  assert.deepEqual(
    models.mesh.map((m) => m.value),
    ["pixal3d"],
  );
  writeFileSync(file + "-wal", "pending");
  assert.throws(() => localModels(file, root), /pending changes/);
});

test("desk.models: lock both stages, recheck the child, never fall back", () => {
  const models = { image: [{ value: "hidream" }], mesh: [{ value: "pixal3d" }] };
  const pick = { imageModel: "hidream", meshModel: "pixal3d" };
  const job = withModels({ medium: "Prop", buildMesh: true }, pick, models);
  assert.deepEqual(job, { medium: "Prop", buildMesh: true, ...pick });
  assert.deepEqual(withModels({ medium: "Mesh" }, job, models), {
    medium: "Mesh",
    meshModel: "pixal3d",
  });
  assert.deepEqual(withModels({ medium: "Character" }, pick, models), {
    medium: "Character",
    imageModel: "hidream",
  });
  for (const imageModel of ["openai", "flux3", "flux2", "../path", undefined])
    assert.throws(() => withModels({ medium: "Prop" }, { imageModel }, models), /image model/);
  assert.throws(() => withModels({ medium: "Mesh" }, job, { ...models, mesh: [] }), /mesh model/);
});
