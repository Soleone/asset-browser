import test from "node:test";
import assert from "node:assert/strict";
import { mannyModel } from "../../../web/src/motion.ts";
import { inputFor } from "./evaluate.mjs";
import { briefFor, preview, inspectRecipe } from "./review.mjs";

function fixture() {
  const { snapshot, performance } = inputFor({
    medium: "Motion",
    raw: "Use your right hand to beckon someone closer twice",
  });
  const input = { snapshot, performance, target: { model: mannyModel, frames: 90, fps: 30 } };
  const response = {
    request: briefFor(input).request,
    use: ["Persona"],
    cue: "keeping the shoulder turn small",
    action: "beckon",
  };
  const review = {
    revision: preview(input, response).revision,
    action: "beckon",
    stationary: true,
    side: "right",
    target: "ahead",
    curls: 2,
    posture: "restrained-stationary",
  };
  return { input, response, review };
}

test("minimal brief excludes unrelated fields and emits no plan or permission", () => {
  const { input, response } = fixture();
  input.snapshot.layers[1].voice = "unrelated private field";
  input.snapshot.layers[0].file = "D:/example.uproject";
  const brief = briefFor(input);
  assert.doesNotMatch(
    JSON.stringify(brief),
    /private field|uproject|Veteran|Breakwater|manny|revision|posture/i,
  );
  const draft = preview(input, response);
  assert.equal(draft.status, "needs-review");
  assert.deepEqual(draft.omitted, ["Project"]);
  assert.ok(!("plan" in draft));
  assert.doesNotMatch(JSON.stringify(draft), /private field|uproject|sea wind/);
  assert.throws(() => inspectRecipe(input, response), /Review this exact/);
});

test("a different acting cue changes the review, not the fixed motion", () => {
  const { input, response, review } = fixture();
  const first = preview(input, response);
  const change = { ...response, cue: "lifting the hand much higher and moving twice as fast" };
  const second = preview(input, change);
  assert.notEqual(first.revision, second.revision);
  assert.equal(second.comparison.textOnlyCue, change.cue);
  assert.equal(second.comparison.fixedDirection, first.comparison.fixedDirection);
  assert.equal(second.comparison.posture, "restrained-stationary");
  assert.deepEqual(second.comparison.assumptions, {
    side: "right",
    target: "ahead",
    stationary: true,
    curls: 2,
  });
  assert.deepEqual(
    inspectRecipe(input, change, { ...review, revision: second.revision }).plan,
    inspectRecipe(input, response, review).plan,
  );
  const noTarget = { snapshot: input.snapshot };
  const unsupported = preview(noTarget, { ...response, request: briefFor(noTarget).request });
  assert.equal(unsupported.comparison.unavailable, "Unsupported target or timing");
});

test("a suggestion cannot supply transforms, approvals, unknown roles, newlines or invalid motion prompts", () => {
  const { input, response } = fixture();
  for (const patch of [
    { stanceWidth: 0.36 },
    { side: "left" },
    { approved: true },
    { target: input.target },
    { action: "wave" },
    { use: ["Persona", "Persona"] },
    { use: ["Owner"] },
    { cue: "one\ntwo" },
    { cue: "one. two" },
    { cue: "x".repeat(501) },
    { cue: "" },
    { use: [] },
  ])
    assert.throws(() => preview(input, { ...response, ...patch }));
  const { snapshot } = inputFor({ medium: "Prop", raw: "His sidearm", exclude: ["Persona"] });
  const request = briefFor({ snapshot }).request;
  assert.throws(() => preview({ snapshot }, { ...response, action: null, request }), /Unselected/);
  assert.throws(
    () => preview({ snapshot }, { ...response, use: ["Project"], request }),
    /Unsupported action/,
  );
});

test("a changed cue, action, source revision, note or target invalidates the previous comparison", () => {
  const { input, response, review } = fixture();
  for (const change of [
    { cue: "instead take a step" },
    { action: "point-stop" },
    { use: ["Project"] },
  ]) {
    assert.throws(
      () => inspectRecipe(input, { ...response, ...change }, review),
      /Review this exact/,
    );
  }
  for (const change of [
    (i) => (i.snapshot.raw += " now"),
    (i) => i.snapshot.layers[0].revision++,
    (i) => (i.snapshot.layers[0].text = "on a moving train"),
    (i) => i.performance.revision++,
    (i) => (i.target.model = "simple"),
    (i) => (i.target.frames = 89),
  ]) {
    const changed = structuredClone(input);
    change(changed);
    assert.throws(() => preview(changed, response), /Stale/);
  }
});

test("only the exact inspected assumptions select the authored comparison recipe", () => {
  const { input, response, review } = fixture();
  const result = inspectRecipe(input, response, review);
  assert.deepEqual(result.plan.keys, [0, 20, 25, 36, 46, 57, 69, 89]);
  assert.equal(result.plan.stanceWidth, 0.36);
  for (const patch of [
    { action: "point-stop" },
    { stationary: false },
    { target: "side" },
    { side: "left" },
    { curls: 1 },
    { posture: "source" },
  ])
    assert.throws(() => inspectRecipe(input, response, { ...review, ...patch }));
  for (const patch of [{ model: "simple" }, { frames: 61 }, { fps: 60 }]) {
    const other = { ...input, target: { ...input.target, ...patch } };
    const fresh = { ...response, request: briefFor(other).request };
    assert.throws(
      () => inspectRecipe(other, fresh, { ...review, revision: preview(other, fresh).revision }),
      /Unsupported target/,
    );
  }
  const withoutPersona = { ...response, use: ["Project"], cue: "in a coastal fortress" };
  const revision = preview(input, withoutPersona).revision;
  assert.throws(() => inspectRecipe(input, withoutPersona, { ...review, revision }), /posture/);
  assert.equal(
    inspectRecipe(input, withoutPersona, { ...review, revision, posture: "source" }).plan
      .stanceWidth,
    undefined,
  );
});

test("reordered JSON records replay the same review but changing array order still matters", () => {
  const original = fixture();
  const sorted = JSON.parse(
    JSON.stringify(original, (_, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
        : value,
    ),
  );
  const { input, response, review } = sorted;
  assert.deepEqual(briefFor(input), briefFor(original.input));
  assert.deepEqual(
    inspectRecipe(input, response, review),
    inspectRecipe(original.input, original.response, original.review),
  );
  input.snapshot.layers.reverse();
  assert.throws(() => preview(input, response), /Stale/);
});

test("reviews cannot smuggle in unreviewed changes or extra action assumptions", () => {
  const { input, response, review } = fixture();
  for (const extra of [{ sideOverride: "left" }, { stanceWidth: 0.52 }, { approved: true }])
    assert.throws(
      () => inspectRecipe(input, response, { ...review, ...extra }),
      /Unexpected review/,
    );
  for (const field of ["target", "performance"]) {
    const changed = structuredClone(input);
    changed[field].unreviewed = true;
    assert.throws(() => briefFor(changed), new RegExp(`Unexpected ${field}`));
  }
  const signal = { ...response, action: "point-stop" };
  const wrong = { ...review, action: signal.action, revision: preview(input, signal).revision };
  assert.throws(() => inspectRecipe(input, signal, wrong), /Unexpected review/);
  for (const id of [1, {}, "  "]) {
    const changed = structuredClone(input);
    changed.snapshot.layers[0].id = id;
    assert.throws(() => briefFor(changed), /Invalid context revision/);
  }
});

test("malformed persisted selections cannot become a verbatim bypass", () => {
  const { input } = fixture();
  for (const fields of [{ override: null }, { override: false }, { layers: {} }, { layers: "" }]) {
    const snapshot = { ...input.snapshot, ...fields };
    assert.throws(() => preview({ snapshot }), /Invalid request/);
  }
});

test("no context and explicit final edits skip interpretation and cannot carry controls", () => {
  const { input, response } = fixture();
  for (const snapshot of [
    { ...input.snapshot, layers: [] },
    { ...input.snapshot, override: "Leave the room instead" },
  ]) {
    assert.equal(briefFor({ snapshot }), null);
    assert.throws(() => preview({ snapshot }, response), /No interpretation/);
    const draft = preview({ snapshot });
    assert.equal(draft.snapshot.effective, snapshot.override ?? snapshot.raw);
    assert.equal(draft.action, null);
    assert.deepEqual(draft.snapshot.layers, []);
  }
});
