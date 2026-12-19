import type { Snapshot } from "./direction.ts";

export function directionError({
  raw,
  medium,
  effective,
}: Pick<Snapshot, "raw" | "medium" | "effective">) {
  const limit = medium === "Motion" ? 500 : 2000;
  if (!raw.trim() || !effective.trim() || raw.length > limit || effective.length > limit)
    return `Use 1 to ${limit} characters for the request and direction.`;
  if (
    medium === "Motion" &&
    (!effective.trim().replace(/\.$/, "") ||
      /[\r\n\0]/.test(effective) ||
      effective.trim().replace(/\.$/, "").includes("."))
  )
    return "Motion needs one sentence.";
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
