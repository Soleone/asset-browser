import test from "node:test";
import assert from "node:assert/strict";
import { samples, saveBrief, selected, resolveDirection } from "./direction.ts";

test("a different world retains the persona; earlier directions survive revision and removal", () => {
  const desk = structuredClone(samples);
  const first = resolveDirection(desk, "Prop", "Sidearm", []);
  desk.Project.active = "station";
  const second = resolveDirection(desk, "Prop", "Sidearm", []);
  assert.deepEqual(first.layers[1], second.layers[1]);
  assert.match(second.effective, /polymer/);
  const veteran = selected(desk.Persona);
  desk.Persona = saveBrief(desk.Persona, { ...veteran, cues: { Prop: "Decorative grip." } });
  assert.equal(selected(desk.Persona).revision, 2);
  assert.match(resolveDirection(desk, "Prop", "Sidearm", []).effective, /Decorative/);
  desk.Persona.records = [];
  assert.equal(selected(desk.Persona), undefined);
  assert.equal(first.layers[1].revision, 1);
  assert.match(first.effective, /leather.*padded/s);
});

test("same name does not reattach a deleted identity; duplicates require a new name", () => {
  const draft = { name: "The Veteran", revision: 0, id: "another", general: "Noisy", cues: {} };
  assert.throws(() => saveBrief(samples.Persona, draft), /different name/);
  const group = saveBrief({ records: [], active: "" }, draft);
  assert.equal(selected(group).id, "another");
  assert.equal(selected(group).revision, 1);
});

test("medium notes replace general text without leaking other notes; omitted and missing context preserve raw wording", () => {
  const desk = structuredClone(samples);
  const raw = "  Harbor wind  ";
  const sound = resolveDirection(desk, "Sound", raw, ["Persona"]);
  assert.equal(sound.layers.length, 1);
  assert.match(sound.effective, /guardhouse/);
  const station = structuredClone(desk);
  station.Project.active = "station";
  const ambient = resolveDirection(station, "Sound", "Airlock ambience", ["Persona"]);
  assert.equal(
    ambient.effective,
    "Airlock ambience\nTight metallic reflections in a pressurized station.",
  );
  assert.doesNotMatch(JSON.stringify(sound), /brass|Veteran|windswept/);
  assert.equal(resolveDirection(desk, "Sound", raw, ["Project", "Persona"]).effective, raw);
  desk.Project.active = "";
  desk.Persona.active = "missing";
  assert.equal(resolveDirection(desk, "Sound", raw, []).effective, raw);
});
