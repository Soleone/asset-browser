import { AnimationClip, type KeyframeTrack, VectorKeyframeTrack } from "three";

/** What a loaded glTF file is read for here: its nodes as stored, whatever pose its scene is in by now. */
export type NodesFile = {
  parser: { json: { nodes?: { name?: string; translation?: number[] }[] } };
};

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
