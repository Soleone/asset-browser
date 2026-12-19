import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inputFor, evaluate } from "./evaluate.mjs";
import { proposeGesture } from "./gestures.mjs";

const beckon = { medium: "Motion", raw: "Beckon someone closer" };
const propose = (example) => proposeGesture(inputFor(example));

test("M35 control eligibility: four expected plans and no accidental controls", () => {
  const rows = evaluate((input) => ({ snapshot: input.snapshot, ...proposeGesture(input) }));
  assert.deepEqual(
    rows.filter((r) => r.action).map((r) => r.id),
    ["point", "original", "beckon", "plain-beckon"],
  );
  assert.deepEqual(
    rows.flatMap((r) => r.failures.filter((f) => /plan|posture|controls|mutated/.test(f))),
    [],
  );
});

test("a posture binding needs the active persona and its exact revision; no mutable templates escape", () => {
  const input = inputFor(beckon);
  const first = proposeGesture(input);
  first.plan.wrist[2][0] = 999;
  first.plan.primary.poses[1] = "fist";
  const again = proposeGesture(input);
  assert.equal(again.plan.wrist[2][0], 0.73);
  assert.equal(again.plan.primary.poses[1], "offer");
  for (const patch of [{ revision: 2 }, { personaId: "other" }, { posture: "relaxed" }]) {
    const unbound = proposeGesture({ ...input, performance: { ...input.performance, ...patch } });
    assert.equal(unbound.posture, "source");
    assert.ok(!("stanceWidth" in unbound.plan));
    assert.ok(!("quietTurn" in unbound.plan));
  }
  assert.equal(proposeGesture({ ...input, performance: undefined }).posture, "source");
  assert.equal(
    proposeGesture({ ...input, snapshot: inputFor({ ...beckon, exclude: ["Persona"] }).snapshot })
      .posture,
    "source",
  );
});

test("only fully consumed action phrases get a proposal", () => {
  for (const raw of [
    "Point straight ahead, then signal stop!",
    "POINT FORWARD WITH YOUR RIGHT HAND AND SIGNAL STOP.",
    "Beckon them over twice",
    "Beckon closer with your right hand",
  ]) {
    assert.ok(propose({ ...beckon, raw }).plan, raw);
  }
  for (const raw of [
    "Don't point forward and signal stop",
    "Beckon once",
    "Beckon closer and run",
    "Beckon while stepping back",
    "Beckon someone closer with both hands",
    "Walk to a beckoning guard",
    "She says ‘beckon’",
    "Point forward and stop walking",
    "Point to the left then signal stop",
    "Beckon twice\nmove forward",
  ]) {
    assert.equal(propose({ ...beckon, raw }).plan, null, raw);
  }
  assert.equal(propose({ medium: "Sound", raw: "Beckon" }).plan, null);
  assert.equal(propose({ ...beckon, override: "Beckon" }).plan, null);
});

const root = process.env.MOTION_REFERENCE_RUNS;
for (const [id, path, sha, example] of [
  [
    "N",
    "M27/planted.json",
    "192303bdfa84f7052851eb2dc5f2f7b36397c26cdeb347f5a06a56afaaa82592",
    { medium: "Motion", raw: "Point forward and then signal stop" },
  ],
  [
    "P",
    "M28/base.json",
    "2b4fc89ec8084c01c2f7602f5d3ff2945a00374c81bd58c4c082d78b4d2b6917",
    { ...beckon, exclude: ["Persona"] },
  ],
  [
    "Q",
    "M28/profile.json",
    "a7807d8d33f3f37375c9e1ea5514316a021cce8d58a06a80c26b626156a8c42a",
    beckon,
  ],
]) {
  test(
    `pinned ${id}: match every control and the authored acting brief`,
    { skip: !root && "Set MOTION_REFERENCE_RUNS to the private runs directory" },
    () => {
      const bytes = readFileSync(join(root, path));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), sha);
      assert.deepEqual(propose(example).plan, JSON.parse(bytes));
    },
  );
}
