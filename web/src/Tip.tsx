import type { ComponentProps, ReactElement, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/soleone/tooltip/tooltip";

/** A tooltip on one element that opens at once, used everywhere in place of a title attribute and its delay. */
export function Tip({ label, children }: { label: ReactNode; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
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
