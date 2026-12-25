import { type PointerEvent, useRef, useState } from "react";

type Point = { x: number; y: number };
type Bounds = { left: number; top: number; right: number; bottom: number };

export function dragBox(start: Point, end: Point): Bounds | null {
  if (Math.hypot(end.x - start.x, end.y - start.y) < 4) return null;
  return {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    right: Math.max(start.x, end.x),
    bottom: Math.max(start.y, end.y),
  };
}

export const boxHits = (box: Bounds, card: Bounds) =>
  box.left < card.right && box.right > card.left && box.top < card.bottom && box.bottom > card.top;

type CachedCard = { key: string; bounds: Bounds };
type DragState = Point & { pointer: number; area: Bounds; cards: CachedCard[] };

function measureBox(clientX: number, clientY: number, drag: DragState) {
  const { area } = drag;
  const rect = dragBox(drag, {
    x: Math.min(area.right, Math.max(area.left, clientX)) - area.left,
    y: Math.min(area.bottom, Math.max(area.top, clientY)) - area.top,
  });
  if (!rect) return null;
  const keys = new Set<string>();
  for (const card of drag.cards) {
    if (boxHits(rect, card.bounds)) keys.add(card.key);
  }
  return {
    keys,
    rect: {
      x: rect.left,
      y: rect.top,
      width: Math.max(1, rect.right - rect.left),
      height: Math.max(1, rect.bottom - rect.top),
    },
  };
}

export function useBoxSelection(replace: (keys: ReadonlySet<string>) => void) {
  const drag = useRef<DragState | null>(null);
  const pendingMove = useRef<{ x: number; y: number } | null>(null);
  const frame = useRef<number | null>(null);
  const [box, setBox] = useState<ReturnType<typeof measureBox>>(null);

  const flush = () => {
    frame.current = null;
    if (!drag.current || !pendingMove.current) return;
    const { x, y } = pendingMove.current;
    pendingMove.current = null;
    setBox(measureBox(x, y, drag.current));
  };

  return {
    box,
    pointerHandlers: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (
          event.target !== event.currentTarget ||
          !event.isPrimary ||
          event.button !== 0 ||
          event.pointerType === "touch"
        )
          return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        const area = event.currentTarget.getBoundingClientRect();
        const cards: CachedCard[] = [];
        for (const card of event.currentTarget.querySelectorAll<HTMLElement>("[data-box-asset]")) {
          const r = card.getBoundingClientRect();
          cards.push({
            key: card.dataset.boxAsset!,
            bounds: {
              left: r.left - area.left,
              right: r.right - area.left,
              top: r.top - area.top,
              bottom: r.bottom - area.top,
            },
          });
        }
        drag.current = {
          x: event.clientX - area.left,
          y: event.clientY - area.top,
          pointer: event.pointerId,
          area: { left: area.left, top: area.top, right: area.right, bottom: area.bottom },
          cards,
        };
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        if (drag.current?.pointer !== event.pointerId) return;
        pendingMove.current = { x: event.clientX, y: event.clientY };
        frame.current ??= requestAnimationFrame(flush);
      },
      onPointerUp(event: PointerEvent<HTMLElement>) {
        if (drag.current?.pointer !== event.pointerId) return;
        if (frame.current !== null) {
          cancelAnimationFrame(frame.current);
          frame.current = null;
        }
        pendingMove.current = null;
        const final = measureBox(event.clientX, event.clientY, drag.current);
        if (final) {
          window.getSelection()?.removeAllRanges();
          replace(final.keys);
        }
      },
      onLostPointerCapture(event: PointerEvent<HTMLElement>) {
        if (drag.current?.pointer !== event.pointerId) return;
        if (frame.current !== null) {
          cancelAnimationFrame(frame.current);
          frame.current = null;
        }
        pendingMove.current = null;
        drag.current = null;
        setBox(null);
      },
    },
  };
}
