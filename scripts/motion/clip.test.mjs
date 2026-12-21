import test from "node:test";
import assert from "node:assert/strict";
import { Document, NodeIO } from "@gltf-transform/core";
import { readClip, rejections } from "./clip.mjs";

const parents = {
  root: "Armature",
  pelvis: "root",
  foot_l: "pelvis",
  ball_l: "foot_l",
  foot_r: "pelvis",
  ball_r: "foot_r",
};
const still = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };

// A six-joint skeleton with one second of motion. Every option breaks one thing a real file can get wrong.
async function glb({
  names = Object.keys(parents),
  bind = 0,
  takes = 1,
  rate = 30,
  move = {},
  skip,
  interpolation = "LINEAR",
} = {}) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const array = (type, values) =>
    doc.createAccessor().setType(type).setArray(new Float32Array(values)).setBuffer(buffer);
  const armature = doc.createNode("Armature");
  const nodes = new Map([["Armature", armature]]);
  for (const name of names) {
    const node = doc.createNode(name);
    nodes.get(parents[name] ?? "root").addChild(node);
    nodes.set(name, node);
  }
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, bind, 0, 0, 1];
  const skin = doc.createSkin().setInverseBindMatrices(
    array(
      "MAT4",
      names.flatMap(() => identity),
    ),
  );
  for (const name of names) skin.addJoint(nodes.get(name));
  armature.setSkin(skin);
  doc.createScene().addChild(armature);
  for (let take = 0; take < takes; take++) {
    const animation = doc.createAnimation(`Take${take}`);
    for (const name of names)
      for (const [path, value] of Object.entries(still)) {
        if (skip === `${name}.${path}`) continue;
        const moving = path === "translation" && move[name];
        const keys = moving ? Array.from({ length: 31 }, (_, i) => i / rate) : [0, 30 / rate];
        const copies = interpolation === "CUBICSPLINE" ? 3 : 1;
        const values = keys.flatMap((time) =>
          Array(copies)
            .fill(moving ? moving(time) : value)
            .flat(),
        );
        const sampler = doc
          .createAnimationSampler()
          .setInterpolation(interpolation)
          .setInput(array("SCALAR", keys))
          .setOutput(array(path === "rotation" ? "VEC4" : "VEC3", values));
        const channel = doc
          .createAnimationChannel()
          .setTargetNode(nodes.get(name))
          .setTargetPath(path)
          .setSampler(sampler);
        animation.addSampler(sampler).addChannel(channel);
      }
  }
  return new NodeIO().writeBinary(doc);
}

async function verdict(clipOptions, { expected, ...context } = {}) {
  const actor = await readClip(await glb());
  const clip = await readClip(await glb(clipOptions));
  return rejections(actor, clip, {
    expected: { actor: actor.sha256, clip: clip.sha256, ...expected },
    ...context,
  });
}
const sway = (time) => [0.02 * Math.sin(time), 0, 0];
const walk = (time) => [0, 0, time];

test("motion.clip: a standing gesture on the same skeleton is accepted", async () => {
  assert.deepEqual(await verdict({}), []);
  assert.deepEqual(await verdict({ move: { root: (t) => [0, 0, t / 1000] } }), []);
});

test("motion.clip: an incompatible skeleton, bind or track is refused by name", async () => {
  const five = Object.keys(parents).slice(0, 5);
  for (const [options, reasons] of [
    [{ names: five }, ["skeleton", "feet"]],
    [{ names: [...Object.keys(parents), "extra"] }, ["skeleton"]],
    [{ bind: 0.001 }, ["rest"]],
    [{ takes: 0 }, ["takes"]],
    [{ takes: 2 }, ["takes"]],
    [{ skip: "pelvis.scale" }, ["channels", "feet"]],
    [{ rate: 24, move: { pelvis: sway } }, ["timing", "feet"]],
    [{ interpolation: "CUBICSPLINE" }, ["timing", "feet"]],
    [{ move: { pelvis: () => [NaN, 0, 0] } }, ["values", "feet"]],
  ])
    assert.deepEqual(await verdict(options), reasons, JSON.stringify(options));
});

test("motion.clip: a step needs a sole check for that exact clip, with or without root travel", async () => {
  for (const move of [{ root: walk }, { pelvis: walk }, { foot_l: walk }]) {
    assert.deepEqual(await verdict({ move }), ["feet"]);
    const { sha256 } = await readClip(await glb({ move }));
    assert.deepEqual(await verdict({ move }, { walked: [sha256] }), []);
    assert.deepEqual(await verdict({ move }, { walked: ["another clip"] }), ["feet"]);
  }
});

test("motion.clip: files must match the digests recorded when they were made", async () => {
  assert.deepEqual(await verdict({}, { expected: { clip: "other" } }), ["changed"]);
  assert.deepEqual(await verdict({}, { expected: { actor: "other" } }), ["changed"]);
  assert.deepEqual(await verdict({}, { expected: { clip: undefined } }), ["unrecorded"]);
});
