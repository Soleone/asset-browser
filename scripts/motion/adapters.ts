import type { Snapshot } from "./direction.ts";

// generate.py strips surrounding whitespace and a final period. Never store
// this worker form in place of the exact wording the person reviewed.
export function motionPrompt(effective: string) {
  return effective.trim().replace(/\.$/, "").trim();
}

export function subscriptionPrompt(medium: string, effective: string) {
  const framing =
    medium === "Character"
      ? "One full-body game character, front view, arms down and away from the body, hands open, feet apart, all extremities in frame."
      : "One game prop, whole object centered in frame, three-quarter view from slightly above.";
  return `Use the built-in image_gen tool once to draw one square reference image, then stop. ${framing} Grounded game art, realistic PBR materials, plain light grey background, soft neutral studio light, no cast shadows or text. Subject: ${effective}`;
}

export function directionError({
  raw,
  medium,
  effective,
}: Pick<Snapshot, "raw" | "medium" | "effective">) {
  const limit = medium === "Motion" ? 500 : 2000;
  if (!raw.trim() || !effective.trim() || raw.length > limit || effective.length > limit)
    return `Use 1 to ${limit} characters for the request and direction.`;
  if (medium === "Motion") {
    const prompt = motionPrompt(effective);
    if (!prompt || /[\r\n\0]/.test(effective) || prompt.includes("."))
      return "Motion needs one sentence.";
    // Python's isprintable excludes separators and controls except ASCII space.
    if (/[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/u.test(effective))
      return "Use printable characters and ordinary spaces for Motion.";
  }
}

// Explicit projections: neither the worker nor the painter needs the library or its IDs.
export function approved(snapshot: Snapshot) {
  const { raw, layers, resolver, medium } = snapshot;
  const effective = snapshot.override ?? snapshot.effective;
  const error = directionError({ raw, medium, effective });
  if (error) throw Error(error);
  return {
    medium,
    raw,
    effective,
    resolver,
    overridden: snapshot.override !== undefined,
    layers: layers.map(({ layer, id, revision }) => ({ layer, id, revision })),
  };
}

export function meshInput(
  snapshot: Snapshot,
  style: string,
  source: "draw" | "reference" | "skin",
) {
  if (snapshot.medium !== "Prop" && snapshot.medium !== "Character")
    throw Error("Expected a mesh request");
  const kind = snapshot.medium === "Prop" ? "prop" : "character";
  // Supplied references bypass painting. A skin describes a material change, not a new subject.
  if (source !== "draw") return { kind, prompt: snapshot.raw, style };
  const direction = approved(snapshot);
  return { kind, prompt: direction.effective, style, direction };
}
