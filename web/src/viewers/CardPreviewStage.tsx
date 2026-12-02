import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  Component,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { type Asset, assetKey } from "@/api";
import type { HoverTarget } from "@/BrowsePreview";
import { CardModel, type CardView } from "./CardModel";
import { Studio } from "./ModelView";

type StageProps = {
  main: HTMLElement;
  hoverTarget: HoverTarget | null;
  active: Asset[];
  preload: Asset[];
};

// One bad asset should not blank the other cards. No WebGL falls back to thumbnails for all of them.
class PreviewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export default function CardPreviewStage(props: StageProps) {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-1">
      <PreviewBoundary>
        <Canvas
          dpr={1}
          frameloop="demand"
          gl={{ autoClear: false }}
          className="pointer-events-none!"
        >
          <PreviewRegions {...props} />
        </Canvas>
      </PreviewBoundary>
    </div>
  );
}

function PreviewRegions({ main, hoverTarget, active, preload }: StageProps) {
  const activeKeys = new Set(active.map(assetKey));
  const views = useRef(new Map<string, { target: HTMLElement; view: CardView }>());
  const header = useRef<HTMLElement | null>(null);
  const invalidate = useThree((state) => state.invalidate);
  const register = useCallback(
    (key: string, view: CardView) => {
      const target = main.querySelector<HTMLElement>(`[data-preview-key="${CSS.escape(key)}"]`);
      if (!target) return;
      views.current.set(key, { target, view });
      invalidate();
      return () => {
        views.current.delete(key);
        target.removeAttribute("data-preview-ready");
        invalidate();
      };
    },
    [main, invalidate],
  );

  useEffect(() => {
    header.current = main.parentElement?.querySelector("header") ?? null;
    const resize = new ResizeObserver(() => invalidate());
    resize.observe(main);
    if (header.current) resize.observe(header.current);
    const scrolled = () => invalidate();
    window.addEventListener("scroll", scrolled, { passive: true, capture: true });
    return () => {
      resize.disconnect();
      window.removeEventListener("scroll", scrolled, true);
    };
  }, [main, invalidate]);

  useLayoutEffect(() => invalidate(), [active, invalidate]);
  useLayoutEffect(() => hoverTarget?.connect(invalidate), [hoverTarget, invalidate]);

  // One transparent canvas composites each scene into its card's viewport. Priority 1 takes over rendering.
  useFrame(({ gl, size, scene }, delta) => {
    gl.setScissorTest(false);
    gl.clear();
    gl.setScissorTest(true);
    const clipTop = header.current?.getBoundingClientRect().bottom ?? size.top;
    const canvasBottom = size.top + size.height;
    const canvasRight = size.left + size.width;
    let animated = false;
    for (const [key, { target, view }] of views.current) {
      if (hoverTarget ? hoverTarget.key() !== key : !activeKeys.has(key)) {
        target.removeAttribute("data-preview-ready");
        continue;
      }
      const rect = target.getBoundingClientRect();
      const left = Math.max(size.left, rect.left);
      const right = Math.min(canvasRight, rect.right);
      const top = Math.max(size.top, clipTop, rect.top);
      const bottom = Math.min(canvasBottom, rect.bottom);
      if (right <= left || bottom <= top) continue;
      if (view.advance) {
        view.advance(Math.min(delta, 0.1));
        animated = true;
      }
      Object.assign(view.scene, { environment: scene.environment });
      gl.setViewport(rect.left - size.left, canvasBottom - rect.bottom, rect.width, rect.height);
      gl.setScissor(left - size.left, canvasBottom - bottom, right - left, bottom - top);
      gl.render(view.scene, view.camera);
      if (!target.hasAttribute("data-preview-ready")) target.setAttribute("data-preview-ready", "");
    }
    gl.setScissorTest(false);
    if (animated) invalidate();
  }, 1);

  return (
    <>
      <Studio resolution={64} />
      {[...active, ...preload.filter((asset) => !activeKeys.has(assetKey(asset)))].map((asset) => (
        <PreviewBoundary key={assetKey(asset)}>
          <Suspense fallback={null}>
            <CardModel asset={asset} register={register} />
          </Suspense>
        </PreviewBoundary>
      ))}
    </>
  );
}
