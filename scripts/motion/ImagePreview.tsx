import { useRef, useState } from "react";
import { Expand, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

const fit = { scale: 1, x: 0, y: 0 };
export function ImagePreview({ src, alt }: { src: string; alt: string }) {
  const [view, set] = useState(fit);
  const [size, measure] = useState("");
  const drag = useRef<{ x: number; y: number } | undefined>(undefined);
  const image = useRef<HTMLImageElement>(null);
  function zoom(next: number, x = 0, y = 0) {
    const scale = Math.min(16, Math.max(1, next));
    const factor = scale / view.scale;
    set(scale === 1 ? fit : { scale, x: x + (view.x - x) * factor, y: y + (view.y - y) * factor });
  }
  function actual() {
    const img = image.current;
    if (img?.clientWidth) zoom(img.naturalWidth / img.clientWidth);
  }
  return (
    <Dialog onOpenChange={() => set(fit)}>
      <DialogTrigger
        aria-label={`Enlarge: ${alt}`}
        className="group relative block w-full cursor-zoom-in rounded-lg"
      >
        <img className="w-full rounded-lg" alt={alt} src={src} loading="lazy" />
        <Expand className="absolute right-2 bottom-2 size-7 rounded-md bg-black/60 p-1.5 text-white" />
      </DialogTrigger>
      <DialogContent
        className="flex h-[94dvh] w-[96vw] flex-col gap-2 p-3 sm:max-w-[96vw]"
        onKeyDown={(e) => {
          if (e.key === "+" || e.key === "=") zoom(view.scale * 1.5);
          if (e.key === "-") zoom(view.scale / 1.5);
          if (e.key === "0") set(fit);
        }}
      >
        <DialogTitle className="truncate pr-9 text-sm">{alt}</DialogTitle>
        <div
          className="flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden rounded-md bg-neutral-950 select-none"
          style={{ cursor: view.scale === 1 ? "zoom-in" : "grab" }}
          onClick={(e) => {
            if (view.scale === 1) {
              const r = e.currentTarget.getBoundingClientRect();
              zoom(2, e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
            }
          }}
          onWheel={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            zoom(
              view.scale * Math.exp(-e.deltaY * 0.002),
              e.clientX - r.left - r.width / 2,
              e.clientY - r.top - r.height / 2,
            );
          }}
          onDoubleClick={() => set(fit)}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX - view.x, y: e.clientY - view.y };
          }}
          onPointerMove={(e) => {
            if (drag.current && view.scale > 1)
              set({ ...view, x: e.clientX - drag.current.x, y: e.clientY - drag.current.y });
          }}
          onLostPointerCapture={() => {
            drag.current = undefined;
          }}
        >
          <img
            ref={image}
            src={src}
            alt={alt}
            draggable={false}
            onLoad={(e) =>
              measure(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)
            }
            className="max-h-full max-w-full object-contain"
            style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})` }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Zoom out"
            onClick={() => zoom(view.scale / 1.5)}
          >
            <Minus />
          </Button>
          <Button variant="outline" size="sm" onClick={() => set(fit)}>
            Fit
          </Button>
          <Button variant="outline" size="sm" onClick={actual}>
            1:1
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Zoom in"
            onClick={() => zoom(view.scale * 1.5)}
          >
            <Plus />
          </Button>
          <span className="text-xs text-muted-foreground">{size}</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
