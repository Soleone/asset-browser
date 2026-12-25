import { type ComponentProps, type ReactElement, type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/soleone/tooltip/tooltip";

/** A tooltip on one element that opens at once, used everywhere in place of a title attribute and its delay. */
export function Tip({ label, children }: { label: ReactNode; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>
        <span className="wrap-anywhere">{label}</span>
      </TooltipContent>
    </Tooltip>
  );
}

/** Text cut off with an ellipsis, with a tooltip holding all of it only while it is cut off.
 * Defers mounting the Base UI Tooltip until hovered/focused and actually truncated, keeping large grids lightweight. */
export function Clipped({ text, className = "" }: { text: string; className?: string }) {
  const [active, setActive] = useState(false);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const cut = () => ref.current !== null && ref.current.scrollWidth > ref.current.clientWidth;
  if (!active) {
    return (
      <span
        ref={ref}
        className={`truncate ${className}`}
        onPointerEnter={() => {
          if (cut()) {
            setActive(true);
            setOpen(true);
          }
        }}
      >
        {text}
      </span>
    );
  }
  return (
    <Tooltip open={open} onOpenChange={(next) => setOpen(next && cut())}>
      <TooltipTrigger render={<span ref={ref} className={`truncate ${className}`} />}>
        {text}
      </TooltipTrigger>
      <TooltipContent>
        <span className="wrap-anywhere">{text}</span>
      </TooltipContent>
    </Tooltip>
  );
}

/** An icon button named by its tooltip. */
export function IconButton({
  label,
  variant = "ghost",
  size = "icon",
  ...props
}: ComponentProps<typeof Button> & { label: string }) {
  return (
    <Tip label={label}>
      <Button variant={variant} size={size} aria-label={label} {...props} />
    </Tip>
  );
}
