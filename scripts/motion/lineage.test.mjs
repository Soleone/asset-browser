import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftStore } from "../../src/drafts.js";
import { samples, resolveDirection } from "./direction.ts";
import { meshInput } from "./adapters.ts";
import { imageHistory } from "./lineage.mjs";

// Real draft sequencing with no worker, painter, size estimation or catalog access.
const tools = {
  onStep() {},
  async draw({ seed }) {
    return [{ seed, bytes: Buffer.from("fixture") }];
  },
  async run([step]) {
    assert.ok(["cutout", "mesh", "finish"].includes(step));
    return step === "finish" ? [{ delivery: { sizeCm: [10, 10, 10] }, warnings: [] }] : [];
  },
};

async function branch(store, id, input) {
  store.update(id, input);
  const frozen = structuredClone({ style: input.style, direction: input.direction });
  await store.run(id, "image", false, tools);
  const { takes, pick } = store.get(id);
  const image = takes.image.find((t) => t.id === pick.image);
  // Simulate a future image record. This test-only second write is NOT atomic.
  image.history = { image: image.id, ...frozen };
  store.note(id, { takes });
  await store.run(id, "cutout", true, tools);
  return { image: image.id, finish: store.get(id).pick.finish };
}

for (const medium of ["Prop", "Character"])
  test(`${medium}: repicks and historical finishes keep the originating image, style and direction`, async (t) => {
    const root = mkdtempSync(join(tmpdir(), "lineage-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const library = structuredClone(samples);
    const raw = medium === "Prop" ? "Utility knife alone" : "Returning sentry";
    const first = meshInput(resolveDirection(library, medium, raw, []), "Ink", "draw");
    library.Project.active = "station";
    const next = resolveDirection(library, medium, raw, []);
    const second = meshInput(next, "Gouache", "draw");
    const sameText = meshInput({ ...next, override: first.prompt }, first.style, "draw");
    const store = draftStore(root);
    const { id } = store.create({ ...first, imageModel: "flux2", takes: 1, size: 0.4 });
    const a = await branch(store, id, first);
    const b = await branch(store, id, second);
    const c = await branch(store, id, sameText);
    assert.equal(first.prompt, sameText.prompt);
    assert.notDeepEqual(first.direction, sameText.direction);
    library.Persona.records = [];
    library.Project.records = [];
    const reopened = draftStore(root);
    reopened.update(id, { prompt: "Unrelated next request", style: "Charcoal" });
    for (const [take, input] of [
      [a, first],
      [c, sameText],
      [b, second],
    ]) {
      const draft = reopened.pick(id, "image", take.image);
      assert.equal(draft.pick.finish, take.finish);
      assert.equal(draft.style, "Charcoal");
      assert.equal(draft.prompt, "Unrelated next request");
      const history = imageHistory(draft, take.finish);
      assert.deepEqual(history, {
        image: take.image,
        style: input.style,
        direction: input.direction,
      });
      history.direction.layers[0].revision = 999;
      assert.equal(imageHistory(draft, take.finish).direction.layers[0].revision, 1);
      assert.equal(imageHistory(draft, a.finish).image, a.image);
    }
    const current = reopened.get(id);
    const original = current.takes.image.find((t) => t.id === a.image);
    const other = current.takes.image.find((t) => t.id === c.image);
    for (const change of [
      (d) => delete d.takes.image[0].history,
      (d) => delete d.takes.image[0].history.style,
      (d) => delete d.takes.image[0].history.direction.raw,
      (d) => (d.takes.image[0].history.direction.medium = "Sound"),
      (d) => (d.takes.image[0].history = other.history),
      (d) => (d.takes.image[0].prompt = "changed"),
      (d) => (d.takes.image[0].model = "supplied"),
      (d) => (d.skinOf = { master: "other" }),
      (d) => d.takes.image.push(original),
      (d) => d.takes.cutout.shift(),
      (d) => (d.takes.mesh[0].from = "missing"),
    ]) {
      const broken = structuredClone(current);
      change(broken);
      assert.equal(imageHistory(broken, a.finish), null);
    }
    assert.equal(imageHistory(current, "unknown"), null);
    reopened.remove(id);
    assert.throws(() => reopened.get(id), /no longer exists/);
  });
