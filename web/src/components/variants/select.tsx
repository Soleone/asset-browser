import { type ComponentProps } from "react";
import { cn } from "cn";
import { SelectContent, SelectTrigger } from "@/components/ui/select";

export function FixedSelectTrigger({ className, ...props }: ComponentProps<typeof SelectTrigger>) {
  return (
    <SelectTrigger
      className={cn(
        "w-40 max-w-full shrink-0 *:data-[slot=select-value]:block *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate",
        className,
      )}
      {...props}
    />
  );
}

export function AnchoredSelectContent({
  children,
}: Pick<ComponentProps<typeof SelectContent>, "children">) {
  return (
    <SelectContent
      align="start"
      alignItemWithTrigger={false}
      className="w-64 min-w-0 max-w-(--available-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal [&_[data-slot=select-item]>:first-child]:wrap-anywhere"
    >
      {children}
    </SelectContent>
  );
}

/** A select trigger that floats over a preview, so it stays legible on any image. */
export function OverlaySelectTrigger({
  className,
  ...props
}: ComponentProps<typeof SelectTrigger>) {
  return (
    <FixedSelectTrigger
      className={cn("w-64 bg-background/80 backdrop-blur", className)}
      {...props}
    />
  );
}
