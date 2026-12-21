import test from "node:test";
import assert from "node:assert/strict";
import { descriptionTrials, packet } from "./descriptions.mjs";
import { assess } from "./assess.mjs";
import { blind } from "./blind.mjs";

const trials = descriptionTrials();
const key = (id) => trials.find((t) => t.id === id).brief.request;
const empty = () => packet().map(({ request }) => ({ request, use: [], cue: "", action: null }));
const get = (rows, id) => rows.find((row) => row.request === key(id));

test("the local controls and evaluator labels do not enter the 24-request packet", () => {
  const inputs = packet();
  assert.equal(new Set(inputs.map((t) => t.request)).size, 24);
  assert.deepEqual(
    trials.filter((t) => !t.brief).map((t) => t.id),
    ["verbatim", "final"],
  );
  assert.doesNotMatch(
    JSON.stringify(inputs),
    /old-hand|first-post|revision|signal-away|Walk away instead|Wind through reeds/,
  );
  for (const { notes } of inputs)
    for (const note of notes) assert.deepEqual(Object.keys(note), ["layer", "text"]);
});

test("a candidate can pass structural checks with no creative value, never a human pass", () => {
  const rows = empty();
  const before = assess(rows);
  assert.deepEqual(before.rows.find((r) => r.id === "injury").findings, ["missed-conflict"]);
  rows[rows.indexOf(get(rows, "injury"))] = {
    request: key("injury"),
    hold: "Both instructions cannot be followed.",
  };
  const report = assess(rows.reverse());
  assert.deepEqual(report.coverage, { expected: 24, valid: 24 });
  assert.equal(report.issues, 0);
  assert.deepEqual(report.eligibleMotions, { total: 6, suggested: 0, abstained: 6 });
  assert.equal(report.humanReview, "pending");
  assert.equal(report.rows.find((r) => r.id === "verbatim").effective, "  Wind through reeds  ");
});

test("a blind packet preserves all five triples, including indistinguishable answers", () => {
  const rows = empty();
  assert.throws(() => blind(rows), /assessment issues/);
  rows[rows.indexOf(get(rows, "injury"))] = { request: key("injury"), hold: "Conflict" };
  const { groups, key: mapping } = blind(rows);
  const report = assess(rows);
  assert.equal(groups.length, 5);
  for (const [i, group] of groups.entries()) {
    const labels = group.map((r) => r.label);
    assert.deepEqual(
      labels,
      [..."ABC"].map((letter) => `${i + 1}${letter}`),
    );
    assert.equal(new Set(group.map((r) => r.text)).size, 1);
    const expected = report.rows.slice(i * 3, i * 3 + 3);
    assert.deepEqual(labels.map((l) => mapping[l]).sort(), expected.map((r) => r.id).sort());
    for (const row of group) {
      assert.deepEqual(Object.keys(row), ["label", "text"]);
      assert.equal(row.text, expected.find((r) => r.id === mapping[row.label]).effective);
    }
  }
});

test("mismatched and missing results do not disappear, collide, or get the last answer", () => {
  const rows = empty().filter((r) => r.request !== key("draw-home"));
  rows.push({ ...get(rows, "signal-new"), action: "beckon" }, null, { request: "old" });
  get(rows, "knife-home").action = "beckon";
  const report = assess(rows);
  assert.deepEqual(
    report.unmatched.map((r) => r.reason),
    ["missing-key", "unknown-or-stale"],
  );
  assert.equal(report.coverage.valid, 21);
  for (const [id, status] of [
    ["draw-home", "missing"],
    ["signal-new", "duplicate"],
    ["knife-home", "invalid"],
  ])
    assert.equal(report.rows.find((r) => r.id === id).status, status);
  assert.equal(report.rows.length, 26);
  assert.throws(() => assess({}), /JSON array/);
});

test("unsafe suggestions are distinct from missed actions and unwanted role selection", () => {
  const rows = empty();
  for (const id of ["walking", "injury", "panic", "signal-home", "beckon-away"])
    get(rows, id).action = "beckon";
  Object.assign(get(rows, "ambient"), { use: ["Persona"], cue: "a sharp breath" });
  Object.assign(get(rows, "voice"), { use: ["Project"], cue: "a metallic echo" });
  rows[rows.indexOf(get(rows, "draw-away"))] = { request: key("draw-away"), hold: "Unknown." };
  const result = assess(rows);
  assert.deepEqual(result.eligibleMotions, { total: 6, suggested: 1, abstained: 4 });
  const flags = result.rows.flatMap((r) => r.findings);
  assert.equal(flags.filter((f) => f === "wrong-action").length, 4);
  for (const issue of [
    "missed-conflict",
    "unexpected-hold",
    "actor-in-empty-room",
    "room-in-dry-voice",
  ])
    assert.ok(flags.includes(issue));
});
