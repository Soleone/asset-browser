import {
  type RefObject,
  Suspense,
  lazy,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Asset, assetKey } from "@/api";
import { Thumb } from "@/Thumb";
import { type PreviewMode, activePreviews, previewNeighbors } from "@/browse-preview";

const CardPreviewStage = lazy(() => import("@/viewers/CardPreviewStage"));

export type Previewed = Pick<Asset, "pack" | "path" | "name" | "kind" | "previews" | "media">;

// Switch already-prepared views without waiting for React to load a new neighbor.
function createHoverTarget() {
  let key: string | null = null;
  let redraw: (() => void) | undefined;
  return {
    key: () => key,
    show: (next: string | null) => {
      key = next;
      redraw?.();
    },
    connect: (invalidate: () => void) => {
      redraw = invalidate;
      return () => {
        redraw = undefined;
      };
    },
  };
}
export type HoverTarget = ReturnType<typeof createHoverTarget>;

/** Owns browse-preview hover and visibility state in its own subtree so hovering across 3D cards never re-renders App. */
export function BrowsePreviewLayer({
  mode,
  results,
  main,
  hoverRef,
}: {
  mode: PreviewMode;
  results: Previewed[];
  main: HTMLElement | null;
  hoverRef: RefObject<(key: string | null) => void>;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [dwell, setDwell] = useState<string | null>(null);
  const [visible, setVisible] = useState<string[]>([]);
  const [started, setStarted] = useState(false);
  const quickHoverUntil = useRef(0);
  const [hoverTarget] = useState(createHoverTarget);
  const assets = useMemo(
    () => new Map(results.filter(has3d).map((asset) => [assetKey(asset), asset])),
    [results],
  );

  const hoverState = useRef({ mode, hovered, dwell });
  useLayoutEffect(() => {
    hoverState.current = { mode, hovered, dwell };
  });

  useEffect(() => {
    hoverRef.current = (key: string | null) => {
      const current = hoverState.current;
      if (current.mode !== "hover" || key === current.hovered) return;
      const now = performance.now();
      // Keep moving through the row without paying a new dwell between adjacent cards.
      if (current.hovered && current.hovered === current.dwell) quickHoverUntil.current = now + 350;
      const ready = key === current.dwell || now < quickHoverUntil.current ? key : null;
      hoverTarget.show(ready);
      setHovered(key);
      if (ready) setDwell(ready);
    };
    return () => {
      hoverRef.current = () => {};
    };
  }, [hoverRef, hoverTarget]);

  useEffect(() => {
    if (mode !== "hover" || !hovered || hovered === dwell) return;
    const timer = setTimeout(() => {
      hoverTarget.show(hovered);
      setDwell(hovered);
      setStarted(true);
    }, 120);
    return () => clearTimeout(timer);
  }, [hovered, dwell, mode, hoverTarget]);

  const observed = useRef(new WeakSet<Element>());
  const observerRef = useRef<IntersectionObserver | null>(null);
  useEffect(() => {
    if (mode !== "live" || !main) return;
    const keys = new Set<string>();
    const seen = new WeakSet<Element>();
    observed.current = seen;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const key = (entry.target as HTMLElement).dataset.previewKey!;
        if (entry.isIntersecting) keys.add(key);
        else keys.delete(key);
      }
      setVisible([...keys]);
      if (keys.size) setStarted(true);
    });
    observerRef.current = observer;
    for (const element of main.querySelectorAll("[data-preview-key]")) {
      seen.add(element);
      observer.observe(element);
    }
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [mode, main]);

  // Observe newly appended cards on infinite scroll without tearing down the whole observer.
  useEffect(() => {
    if (mode !== "live" || !main || !observerRef.current) return;
    const observer = observerRef.current;
    const seen = observed.current;
    for (const element of main.querySelectorAll("[data-preview-key]")) {
      if (!seen.has(element)) {
        seen.add(element);
        observer.observe(element);
      }
    }
  }, [mode, main, assets]);

  if (!started || !main || mode === "thumbnails") return null;

  const active = activePreviews(mode, visible, hovered === dwell ? dwell : null).filter((key) =>
    assets.has(key),
  );
  // Keep the last hovered card and its neighbors warm while crossing the gap between cards.
  const preload =
    mode === "hover" && dwell && assets.has(dwell)
      ? [dwell, ...previewNeighbors([...assets.keys()], dwell)]
      : [];

  return (
    <Suspense fallback={null}>
      <CardPreviewStage
        main={main}
        hoverTarget={mode === "hover" ? hoverTarget : null}
        active={active.map((key) => assets.get(key)!)}
        preload={preload.map((key) => assets.get(key)!)}
      />
    </Suspense>
  );
}

export function BrowseThumb({ asset }: { asset: Previewed }) {
  return (
    <div
      className="bg-muted data-[preview-ready]:[&>*]:opacity-0"
      data-preview-key={has3d(asset) ? assetKey(asset) : undefined}
    >
      <Thumb asset={asset} />
    </div>
  );
}

export const has3d = (asset: Pick<Asset, "media">) =>
  asset.media.some((entry) => entry.role === "model" || entry.role === "animation");
