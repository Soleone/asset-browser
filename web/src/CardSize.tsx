import { LayoutGrid } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { Slider } from "@/components/ui/slider";

const COLUMNS = [
  "grid-cols-[repeat(auto-fill,minmax(90px,1fr))]",
  "grid-cols-[repeat(auto-fill,minmax(120px,1fr))]",
  "grid-cols-[repeat(auto-fill,minmax(150px,1fr))]",
  "grid-cols-[repeat(auto-fill,minmax(200px,1fr))]",
  "grid-cols-[repeat(auto-fill,minmax(280px,1fr))]",
];
const MIDDLE = 2;

/** How large the cards in an element are. It is remembered under a name, and Ctrl with the wheel changes it too. */
export function useCardSize(name: string, element: HTMLElement | null) {
  const [size, setSize] = useState(() => Number(localStorage.getItem(name) ?? MIDDLE));
  const change = (next: number) => {
    const size = Math.min(COLUMNS.length - 1, Math.max(0, next));
    localStorage.setItem(name, String(size));
    setSize(size);
  };
  const step = useEffectEvent((by: number) => change(size + by));
  useEffect(() => {
    if (!element) return;
    // A wheel turns in many small steps on a touchpad.
    let turned = 0;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      turned += event.deltaY;
      if (Math.abs(turned) < 60) return;
      step(-Math.sign(turned));
      turned = 0;
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [element]);
  return { size, change, columns: COLUMNS[size] };
}

export function CardSizeSlider({
  size,
  onChange,
}: {
  size: number;
  onChange: (size: number) => void;
}) {
  return (
    <div className="flex w-28 shrink-0 items-center gap-2">
      <LayoutGrid aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <Slider
        aria-label="Card size"
        max={COLUMNS.length - 1}
        value={[size]}
        onValueChange={(next) => onChange([next].flat()[0])}
      />
    </div>
  );
}
