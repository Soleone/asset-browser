import type { ComponentProps } from "react";
import { PopoverContent } from "@/components/ui/popover";

export function FacetContent({
  wide,
  ...props
}: ComponentProps<typeof PopoverContent> & { wide: boolean }) {
  return (
    <PopoverContent
      {...props}
      align="start"
      className={`${wide ? "w-160" : "w-80"} max-w-[min(var(--available-width),calc(100vw-2rem))]`}
    />
  );
}
