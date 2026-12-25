import { AnimationClip, type KeyframeTrack, VectorKeyframeTrack } from "three";

/** What a loaded glTF file is read for here: its nodes as stored, whatever pose its scene is in by now. */
export type NodesFile = {
  parser: { json: { nodes?: { name?: string; translation?: number[] }[] } };
};

/**
 * A loop on the spot, as Unreal plays it until a game moves the character. Otherwise it would jump back at every start.
 * A clip that ends in another pose than it starts with is no loop and keeps its travel.
 */
export function onTheSpot(clip: AnimationClip) {
  const loops = clip.tracks.every(({ name, values }) => {
    if (!name.endsWith(".quaternion")) return true;
    const last = values.slice(-4);
    return Math.abs(last.reduce((sum, value, i) => sum + value * values[i], 0)) > 0.9999;
  });
  if (!loops) return clip;
  const tracks = clip.tracks.filter(({ name }) => name !== "root.position");
  return new AnimationClip(clip.name, clip.duration, tracks, clip.blendMode);
}

/** The clip as if the view went along with it: a body that travels stays in the picture, and still rises and falls. */
export function inView(clip: AnimationClip) {
  const tracks = onTheSpot(clip).tracks.map((track) => {
    if (track.name !== "root.position") return track;
    const held = track.clone();
    held.values = track.values.map((value, i) => (i % 3 === 1 ? value : track.values[i % 3]));
    return held;
  });
  return new AnimationClip(clip.name, clip.duration, tracks, clip.blendMode);
}

const humanoid = ["pelvis", "spine_01", "upperarm_l", "thigh_l"];
// Bones a clip may place on purpose, such as a weapon in the hand, are left out.
const body =
  /^(spine|neck|head|clavicle|upperarm|lowerarm|hand|wrist|thumb|index|middle|ring|pinky|thigh|calf|ankle|foot|ball)(_|$)/;
const still = 0.001;

function moves({ values }: KeyframeTrack) {
  return values.some((value, i) => Math.abs(value - values[i % 3]) > still);
}

/**
 * The clip as it plays on this model. Clips on Epic's mannequin skeleton store its bone lengths in every frame, which
 * would stretch any other body. As in Unreal, the body keeps its own lengths and the hips move by its own height.
 */
export function fitClip(clip: AnimationClip, clipFile: NodesFile, modelFile: NodesFile) {
  const offset = (file: NodesFile, bone: string) =>
    file.parser.json.nodes?.find(({ name }) => name === bone)?.translation;
  if (!humanoid.every((bone) => offset(clipFile, bone) && offset(modelFile, bone))) return clip;
  const hips = (file: NodesFile) => Math.hypot(...offset(file, "pelvis")!);
  const scale = hips(modelFile) / hips(clipFile);
  const tracks = clip.tracks.flatMap((track) => {
    const [bone, property] = track.name.split(".");
    if (property !== "position") return [track];
    if (bone === "pelvis")
      return [
        new VectorKeyframeTrack(
          track.name,
          track.times,
          track.values.map((value) => value * scale),
          track.getInterpolation(),
        ),
      ];
    return body.test(bone) && !moves(track) ? [] : [track];
  });
  return new AnimationClip(clip.name, clip.duration, tracks, clip.blendMode);
}
