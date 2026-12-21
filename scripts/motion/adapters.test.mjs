import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openCatalog } from "../../src/catalog.js";
import { customPacks } from "../../src/custom-packs.js";
import { generationJobs } from "../../src/generate.js";
import { draftStore } from "../../src/drafts.js";
import { brief, skinBrief } from "../../src/openai-images.js";
import { samples, resolveDirection, requests } from "./direction.ts";
import { approved, meshInput, motionPrompt } from "./adapters.ts";

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), "direction-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("generate.saved: only the approved wording reaches the fake worker; a pick keeps provenance and raw naming", async (t) => {
  const root = scratch(t);
  const file = join(root, "catalog.sqlite");
  const db = openCatalog(file);
  const packs = customPacks(db, file);
  const { pack } = packs.create("Foley");
  const original = process.env.ASSET_BROWSER_GENERATE_WORKER;
  process.env.ASSET_BROWSER_GENERATE_WORKER = fileURLToPath(
    new URL("../../test/fake-generate-worker.mjs", import.meta.url),
  );
  t.after(() => {
    if (original === undefined) delete process.env.ASSET_BROWSER_GENERATE_WORKER;
    else process.env.ASSET_BROWSER_GENERATE_WORKER = original;
  });
  const jobs = generationJobs(db, `${file}.previews`, packs);
  try {
    // The fake worker rejects the literal 'fail'. The raw name must not reach it.
    const resolved = resolveDirection(samples, "Sound", "fail", []);
    const direction = approved({ ...resolved, override: "One loud catch" });
    const input = { pack, prompt: resolved.raw, seed: 42, duration: 1, takes: 2 };
    const expected = structuredClone(direction);
    direction.layers[0].text = "private unselected note";
    direction.privatePath = "private project path";
    const job = jobs.enqueue(input, { draft: true, direction });
    direction.layers[0].revision++;
    direction.effective = "fail";
    await jobs.wait();
    assert.equal(job.state, "done", job.error);
    assert.equal(job.prompt, "fail");
    assert.equal(job.direction, undefined);
    const [first, second] = job.results;
    const picked = await jobs.pick({ id: job.id, take: first.id });
    const meta = JSON.parse(readFileSync(`${picked.file}.json`, "utf8"));
    assert.match(picked.file, /fail_42/);
    assert.equal(meta.prompt, "fail");
    assert.deepEqual(meta.direction, expected);
    assert.equal(meta.direction.effective, "One loud catch");
    assert.equal(meta.direction.overridden, true);
    assert.doesNotMatch(JSON.stringify(meta), /guardhouse|Veteran/);
    const retry = jobs.enqueue(input, { draft: true, direction: meta.direction, replace: job.id });
    await jobs.wait();
    assert.equal(retry.state, "done", retry.error);
    assert.equal(jobs.preview(job.id, second.id), undefined);
    const again = await jobs.pick({ id: retry.id, take: retry.results[0].id });
    assert.deepEqual(
      JSON.parse(readFileSync(`${again.file}.json`, "utf8")).direction,
      meta.direction,
    );

    // The worker rejects 'fail' but not '  fail  '. Detect normalization between review and dispatch.
    const raw = "  fail  ";
    const plain = approved(resolveDirection(samples, "Sound", raw, ["Project", "Persona"]));
    const spaced = jobs.enqueue(
      { ...input, prompt: raw, takes: 1 },
      { draft: true, direction: plain },
    );
    await jobs.wait();
    assert.equal(spaced.state, "done", spaced.error);
    const saved = await jobs.pick({ id: spaced.id, take: spaced.results[0].id });
    assert.deepEqual(JSON.parse(readFileSync(`${saved.file}.json`, "utf8")).direction, plain);
    const wrongMedium = approved(resolveDirection(samples, "Prop", input.prompt, []));
    assert.throws(() => jobs.enqueue(input, { direction: wrongMedium }), /sound direction/i);
    assert.throws(() => jobs.enqueue(input, { direction: resolved }), /sound direction/i);
    for (const layers of [
      [null],
      [expected.layers[0], expected.layers[0]],
      [{ ...expected.layers[0], revision: 0 }],
    ]) {
      assert.throws(
        () => jobs.enqueue(input, { direction: { ...expected, layers } }),
        /sound direction/i,
      );
    }
    assert.throws(
      () => jobs.enqueue(input, { direction: { ...expected, effective: " ".repeat(3) } }),
      /Enter a prompt/,
    );
    assert.throws(
      () => jobs.enqueue({ ...input, prompt: "different" }, { direction }),
      /different request/,
    );
  } finally {
    await jobs.shutdown();
    db.close();
  }
});

test("mesh: resume the frozen draft without reapplying notes; preserve style and supplied references", (t) => {
  const root = scratch(t);
  for (const medium of ["Prop", "Character"]) {
    const snapshot = resolveDirection(samples, medium, requests[medium], []);
    const input = meshInput(snapshot, "Ink", "draw");
    const store = draftStore(root);
    const draft = store.create({ ...input, imageModel: "flux2" });
    store.note(draft.id, { direction: input.direction });
    const resumed = draftStore(root).get(draft.id);
    assert.equal(resumed.prompt, snapshot.effective);
    assert.equal(resumed.direction.raw, snapshot.raw);
    const painted = brief[resumed.kind](resumed.prompt, resumed.style);
    assert.match(painted, /style: Ink/);
    assert.equal(painted.split(snapshot.layers[0].text).length, 2);
    assert.doesNotMatch(painted, /The Veteran|Breakwater/);
    const ref = store.create(meshInput(snapshot, "Ink", "reference"), Buffer.from("fixture"));
    assert.equal(store.next(ref), "cutout");
    assert.equal(ref.prompt, snapshot.raw);
    const skin = meshInput({ ...snapshot, raw: "Blue enamel" }, "Ink", "skin");
    assert.doesNotMatch(skinBrief(skin.kind, skin.prompt), /padded|weathered face/i);
  }
});

test("motion: don't approve invisible characters that the offline worker rejects", () => {
  const snapshot = resolveDirection(samples, "Motion", "Turn left", []);
  for (const gap of [
    "\t",
    "\x7f",
    "\u2028",
    "\u00a0",
    "\u202f",
    "\u200b",
    "\ufeff",
    "\u00ad",
    "\ud800",
    "\u202e",
  ]) {
    assert.throws(() => approved({ ...snapshot, override: `Turn${gap}left` }), /ordinary spaces/);
  }
  const text = "  Lève le bras 👋 .   ";
  assert.equal(approved({ ...snapshot, override: text }).effective, text);
  assert.equal(motionPrompt(text), "Lève le bras 👋");
  assert.equal(approved({ ...snapshot, medium: "Sound", override: "a\tb" }).effective, "a\tb");
});

test("motion: reject unsupported instructions without trimming; no automatic stationary controls", () => {
  const snapshot = resolveDirection(samples, "Motion", requests.Motion, []);
  assert.equal(approved(snapshot).effective, snapshot.effective);
  for (const override of ["Walk. Stop.", ".\n", "x".repeat(501)])
    assert.throws(() => approved({ ...snapshot, override }));
  const moving = resolveDirection(samples, "Motion", "Walk two steps", []);
  assert.doesNotMatch(approved(moving).effective, /planted|standing/);
  const walk = resolveDirection(samples, "Motion", "Walk two steps", ["Project", "Persona"]);
  assert.equal(approved(walk).effective, walk.raw);
  assert.throws(() => approved({ ...walk, medium: "Sound", override: "x".repeat(2001) }));
});
