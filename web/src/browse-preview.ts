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
  const ordered =
    hovered && visible.includes(hovered)
      ? [hovered, ...visible.filter((key) => key !== hovered)]
      : visible;
  return ordered.slice(0, 4);
}
