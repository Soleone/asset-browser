import test from "node:test";
import assert from "node:assert/strict";
import { scenariosForReview } from "./scenarios.mjs";
import { inspectRecipe, preview } from "./review.mjs";
import { meshInput } from "../adapters.ts";
import { proposeGesture } from "./gestures.mjs";
import { inputFor } from "./evaluate.mjs";

const examples = Object.fromEntries(scenariosForReview().map((row) => [row.id, row]));

test("handwritten controls: switch one source at a time without changing the raw request", () => {
  for (const kind of ["knife", "draw"]) {
    const rows = ["fort", "station", "recruit"].map((prefix) => examples[`${prefix}-${kind}`]);
    assert.equal(new Set(rows.map((r) => r.input.snapshot.raw)).size, 1);
    assert.equal(new Set(rows.map((r) => r.projected)).size, 3);
    assert.deepEqual(
      rows.map((r) => r.draft.snapshot.layers.map((l) => l.id)),
      [
        ["fort", "veteran"],
        ["station", "veteran"],
        ["fort", "recruit"],
      ],
    );
    for (const { projected } of rows)
      assert.doesNotMatch(projected, /The Veteran|The Recruit|weathered face|shoulder turn/);
  }
  for (const source of ["skin", "reference"]) {
    const { snapshot } = examples["fort-knife"].draft;
    assert.deepEqual(meshInput(snapshot, "ink", source), {
      kind: "prop",
      prompt: snapshot.raw,
      style: "ink",
    });
  }
});

test("historical previews need no library and stay independent of later drafts", () => {
  const fresh = scenariosForReview();
  const frozen = JSON.parse(JSON.stringify(fresh));
  for (const { input, response, draft, projected, hold } of frozen) {
    assert.deepEqual(preview(input, response), draft);
    if (!hold) assert.equal(projected, draft.snapshot.effective);
  }
  fresh[0].input.snapshot.layers[1].text = "new preference";
  assert.deepEqual(fresh[0].draft, frozen[0].draft);
  assert.deepEqual(scenariosForReview(), Object.values(examples));
  assert.equal(examples.none.projected, "  Wind through reeds  ");
  assert.equal(examples.final.projected, "Walk away instead");
  for (const key of ["environment", "exception"])
    assert.deepEqual(examples[key].draft.omitted, ["Persona"]);
});

test("simulated separate reviews recover the two authored profiles, never walking or conflicted actions", () => {
  const results = [];
  for (const { input, response, draft } of Object.values(examples)) {
    if (!draft.action) {
      assert.throws(
        () => inspectRecipe(input, response, { revision: draft.revision }),
        /Review this exact/,
      );
      continue;
    }
    const result = inspectRecipe(input, response, {
      revision: draft.revision,
      action: draft.action,
      stationary: true,
      side: "right",
      target: "ahead",
      posture: "restrained-stationary",
      ...(draft.action === "beckon" && { curls: 2 }),
    });
    results.push(result.action);
    const raw = result.action === "beckon" ? "Beckon twice" : "Point forward then signal stop";
    assert.deepEqual(result.plan, proposeGesture(inputFor({ medium: "Motion", raw })).plan);
  }
  assert.deepEqual(results, ["point-stop", "beckon"]);
  assert.equal(examples.conflict.projected, null);
  assert.match(examples.conflict.hold, /right-arm/);
  assert.match(examples.walking.projected, /Walk forward/);
});
