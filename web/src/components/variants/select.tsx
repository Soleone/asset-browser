import { type ComponentProps } from "react";
import { cn } from "cn";
import { SelectTrigger } from "@/components/ui/select";

/** A select trigger that floats over a preview, so it stays legible on any image. */
export function OverlaySelectTrigger({
  className,
  ...props
}: ComponentProps<typeof SelectTrigger>) {
  return <SelectTrigger className={cn("bg-background/80 backdrop-blur", className)} {...props} />;
}
