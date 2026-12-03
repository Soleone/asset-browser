export type PreviewMode = "thumbnails" | "hover" | "live";

export function initialPreviewMode(saved: string | null, reducedMotion: boolean): PreviewMode {
  if (saved === "thumbnails" || saved === "hover" || saved === "live") return saved;
  return reducedMotion ? "thumbnails" : "hover";
}

export function activePreviews(
  mode: PreviewMode,
  visible: string[],
  hovered: string | null,
): string[] {
  if (mode === "thumbnails") return [];
  if (mode === "hover") return hovered ? [hovered] : [];
  return visible;
}

export function previewNeighbors(keys: string[], current: string): string[] {
  const index = keys.indexOf(current);
  return index < 0
    ? []
    : keys.slice(Math.max(0, index - 1), index + 2).filter((key) => key !== current);
}
