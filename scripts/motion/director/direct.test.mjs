import test from "node:test";
import assert from "node:assert/strict";
import { approved } from "../adapters.ts";
import { direct } from "./direct.mjs";
import { baseline, evaluate, inputFor } from "./evaluate.mjs";

const request = (medium, raw) => inputFor({ medium, raw });

test("frozen cases: retain the baseline as a comparison and satisfy the scoped contract", () => {
  assert.deepEqual(
    evaluate(baseline)
      .filter((r) => r.failures.length)
      .map((r) => r.id),
    [
      "point",
      "original",
      "beckon",
      "plain-beckon",
      "explicit-turn",
      "loud-draw",
      "unrelated-ambience",
      "dry",
      "material",
    ],
  );
  assert.deepEqual(
    evaluate(direct).filter((r) => r.failures.length),
    [],
  );
});

test("negative wording and object-only constraints do not silently strip compatible notes", () => {
  for (const [medium, raw] of [
    ["Sound", "A dry leaf crunches in a large echoing hall"],
    ["Sound", "Not loud, just a careful draw"],
    ["Prop", "The knife only, no wearer"],
    ["Sound", "Heavy rain over slow footsteps"],
  ]) {
    assert.deepEqual(direct(request(medium, raw)).omitted, [], raw);
  }
  assert.deepEqual(
    direct(request("Sound", "Airlock ambience without a voice")).omitted.map((l) => l.reason),
    ["environment-without-actor"],
  );
});

test("explicit overrides are final, not additional ingredients; notes cannot smuggle unrelated metadata", () => {
  const input = request("Motion", "Beckon them over");
  input.snapshot.override = "Walk away instead";
  input.snapshot.layers[0].privatePath = "do not copy";
  const result = direct(input);
  assert.equal(result.plan, null);
  assert.equal(result.snapshot.effective, "Walk away instead");
  assert.equal(result.omitted.length, 2);
  assert.equal(approved(result.snapshot).layers.length, 0);
  assert.doesNotMatch(JSON.stringify(result), /do not copy|sea wind|restrained shoulder/);
});

test("a stored direction replays without a library lookup or second expansion", () => {
  const input = request("Sound", "One loud sidearm draw");
  const output = direct(input);
  const frozen = JSON.parse(JSON.stringify(output.snapshot));
  input.snapshot.layers[0].text = "Entirely different acoustics";
  input.snapshot.layers[0].revision++;
  assert.deepEqual(output.snapshot, frozen);
  assert.deepEqual(approved(frozen), approved(output.snapshot));
  assert.equal(approved(frozen).effective.match(/reflections/g).length, 1);
  assert.deepEqual(
    output.omitted.map((l) => l.reason),
    ["explicit-volume"],
  );
  assert.equal(direct(request("Sound", "One sidearm draw")).omitted.length, 0);
});

test("unknown movement context and invalid worker inputs cannot trigger a stationary plan", () => {
  const input = request("Motion", "Beckon them over");
  for (const note of ["while walking", "take two steps", "with both hands", "kneeling down"]) {
    input.snapshot.layers[0].text = note;
    const output = direct(input);
    assert.equal(output.plan, null);
    assert.equal(output.reason, "context-may-require-different-action");
  }
  input.snapshot.layers[0].text = "Walk. Stop.";
  assert.throws(() => direct(input), /one sentence/);
  input.snapshot.layers[0].text = "x".repeat(500);
  assert.throws(() => direct(input), /500/);
});
