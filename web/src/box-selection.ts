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

function measureBox(event: PointerEvent<HTMLElement>, start: Point) {
  const area = event.currentTarget.getBoundingClientRect();
  const rect = dragBox(start, {
    x: Math.min(area.right, Math.max(area.left, event.clientX)) - area.left,
    y: Math.min(area.bottom, Math.max(area.top, event.clientY)) - area.top,
  });
  if (!rect) return null;
  const viewport = {
    left: rect.left + area.left,
    right: rect.right + area.left,
    top: rect.top + area.top,
    bottom: rect.bottom + area.top,
  };
  const keys = new Set<string>();
  for (const card of event.currentTarget.querySelectorAll<HTMLElement>("[data-box-asset]")) {
    if (boxHits(viewport, card.getBoundingClientRect())) keys.add(card.dataset.boxAsset!);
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
  const start = useRef<(Point & { pointer: number }) | null>(null);
  const [box, setBox] = useState<ReturnType<typeof measureBox>>(null);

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
        start.current = {
          x: event.clientX - area.left,
          y: event.clientY - area.top,
          pointer: event.pointerId,
        };
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        if (start.current?.pointer === event.pointerId) setBox(measureBox(event, start.current));
      },
      onPointerUp(event: PointerEvent<HTMLElement>) {
        if (start.current?.pointer !== event.pointerId) return;
        const final = measureBox(event, start.current);
        if (final) {
          window.getSelection()?.removeAllRanges();
          replace(final.keys);
        }
      },
      onLostPointerCapture(event: PointerEvent<HTMLElement>) {
        if (start.current?.pointer !== event.pointerId) return;
        start.current = null;
        setBox(null);
      },
    },
  };
}
