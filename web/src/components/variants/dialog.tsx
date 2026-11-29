import type { ComponentProps } from "react";
import { cn } from "cn";
import { DialogContent } from "@/components/ui/dialog";

export function AnchoredDialogContent({
  className,
  ...props
}: ComponentProps<typeof DialogContent>) {
  return (
    <DialogContent
      className={cn(
        "top-16 max-h-[calc(100dvh-8rem)] translate-y-0 overflow-y-auto [scrollbar-gutter:stable]",
        className,
      )}
      {...props}
    />
  );
}
