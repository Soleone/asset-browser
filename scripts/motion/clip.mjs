import { createHash } from "node:crypto";
import { NodeIO } from "@gltf-transform/core";

const fps = 30;
const feet = ["foot_l", "ball_l", "foot_r", "ball_r"];
// Accepted gestures shift a planted foot by less than this. Walking moves it by decimeters.
const plantedMm = 5;

// What a GLB itself says about its skeleton and motion, never its name or its receipt.
export async function readClip(bytes) {
  const root = (await new NodeIO().readBinary(bytes)).getRoot();
  const [skins, animations] = [root.listSkins(), root.listAnimations()];
  if (skins.length !== 1) throw Error("Expected one skeleton");
  const joints = skins[0].listJoints();
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    hierarchy: joints.map((joint) => [joint.getName(), joint.getParentNode()?.getName()]),
    inverseBinds: [...skins[0].getInverseBindMatrices().getArray()],
    takes: animations.map((animation) => readTake(animation, joints)),
  };
}

function readTake(animation, joints) {
  const channels = animation.listChannels();
  const times = channels.map((channel) => channel.getSampler().getInput().getArray());
  const seconds = Math.max(...times.map((keys) => keys.at(-1)));
  const frames = Math.round(seconds * fps) + 1;
  const targets = new Set(
    channels.map((channel) => `${channel.getTargetNode()?.getName()}.${channel.getTargetPath()}`),
  );
  const complete =
    targets.size === channels.length &&
    channels.length === joints.length * 3 &&
    joints.every((joint) =>
      ["translation", "rotation", "scale"].every((path) =>
        targets.has(`${joint.getName()}.${path}`),
      ),
    );
  const onFrames =
    frames > 1 &&
    channels.every((channel, i) => {
      const keys = times[i];
      // The exporter keeps only the first and last key of a track that barely changes.
      const held = keys.length === 2;
      return (
        channel.getSampler().getInterpolation() !== "CUBICSPLINE" &&
        (held || keys.length === frames) &&
        keys.every((time, k) => Math.abs(time - (held ? k * (frames - 1) : k) / fps) < 1e-4)
      );
    });
  const finite = channels.every((channel) =>
    channel.getSampler().getOutput().getArray().every(Number.isFinite),
  );
  const readable = complete && onFrames && finite;
  return {
    name: animation.getName(),
    seconds,
    frames,
    complete,
    onFrames,
    finite,
    ...(readable && travel(channels, joints, frames)),
  };
}

// Plays the skeleton to see how far the root and either foot leave their first position.
function travel(channels, joints, frames) {
  const byName = new Map(joints.map((joint) => [joint.getName(), joint]));
  const setters = { translation: "setTranslation", rotation: "setRotation", scale: "setScale" };
  const watched = ["root", ...feet].map((name) => byName.get(name));
  if (watched.includes(undefined)) return {};
  const far = watched.map(() => 0);
  let first;
  for (let frame = 0; frame < frames; frame++) {
    for (const channel of channels) {
      const output = channel.getSampler().getOutput();
      // Holding a two-key track until its end still reaches both of its extremes.
      const key = output.getCount() === frames ? frame : Number(frame === frames - 1);
      channel.getTargetNode()[setters[channel.getTargetPath()]](output.getElement(key, []));
    }
    const places = watched.map((joint) => joint.getWorldTranslation());
    first ??= places;
    places.forEach((place, i) => {
      far[i] = Math.max(far[i], Math.hypot(...place.map((x, axis) => x - first[i][axis])) * 1000);
    });
  }
  const [rootMm, ...footMm] = far;
  return { rootMm, footMm: Math.max(...footMm) };
}

// Every reason a take cannot play on a fitted character, so the person sees all of them at once.
// expected holds the digests recorded when the actor and clip were made.
// walked lists the clip digests whose soles were measured on this exact actor.
export function rejections(actor, clip, { expected, walked = [] }) {
  const reasons = [];
  if (!expected.actor || !expected.clip) reasons.push("unrecorded");
  else if (actor.sha256 !== expected.actor || clip.sha256 !== expected.clip)
    reasons.push("changed");
  const same = (key) => JSON.stringify(actor[key]) === JSON.stringify(clip[key]);
  if (!same("hierarchy")) reasons.push("skeleton");
  else if (!same("inverseBinds")) reasons.push("rest");
  if (clip.takes.length !== 1) return [...reasons, "takes"];
  const [take] = clip.takes;
  if (!take.complete) reasons.push("channels");
  if (!take.onFrames) reasons.push("timing");
  if (!take.finite) reasons.push("values");
  // The automatic fit levels the soles for one standing pose. A step needs its own sole check.
  if (!(take.footMm < plantedMm) && !walked.includes(clip.sha256)) reasons.push("feet");
  return reasons;
}
