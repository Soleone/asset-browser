import { Component, type ReactNode, Suspense, lazy, useEffect, useRef, useState } from "react";
import { type Asset, assetKey } from "@/api";
import { Thumb } from "@/Thumb";
import { type PreviewMode, activePreviews } from "@/browse-preview";

const CardModel = lazy(() => import("@/viewers/CardModel"));

export function useBrowsePreviews(mode: PreviewMode, results: Asset[]) {
  const cards = useRef<HTMLElement>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [dwell, setDwell] = useState<string | null>(null);
  const [visible, setVisible] = useState<string[]>([]);

  useEffect(() => {
    if (mode === "thumbnails" || !hovered) return;
    const timer = setTimeout(() => setDwell(hovered), 250);
    return () => clearTimeout(timer);
  }, [hovered, mode]);

  useEffect(() => {
    if (mode !== "live" || !cards.current) return;
    const keys = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const key = (entry.target as HTMLElement).dataset.previewKey!;
          if (entry.intersectionRatio >= 0.5) keys.add(key);
          else keys.delete(key);
        }
        setVisible(results.map(assetKey).filter((key) => keys.has(key)));
      },
      { threshold: 0.5 },
    );
    for (const element of cards.current.querySelectorAll("[data-preview-key]")) {
      observer.observe(element);
    }
    return () => observer.disconnect();
  }, [mode, results]);

  return {
    cards,
    active: new Set(activePreviews(mode, visible, hovered === dwell ? dwell : null)),
    hover: (key: string | null) => {
      if (mode === "thumbnails") return;
      setDwell(null);
      setHovered(key);
    },
  };
}

// A failed model or unavailable WebGL should not take down browsing.
class PreviewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function BrowseThumb({ asset, live }: { asset: Asset; live: boolean }) {
  return (
    <div className="relative" data-preview-key={has3d(asset) ? assetKey(asset) : undefined}>
      <Thumb asset={asset} />
      {live && (
        <PreviewBoundary>
          <Suspense fallback={null}>
            <CardModel asset={asset} />
          </Suspense>
        </PreviewBoundary>
      )}
    </div>
  );
}

export const has3d = (asset: Asset) =>
  asset.media.some((entry) => entry.role === "model" || entry.role === "animation");
