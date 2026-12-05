import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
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

export function ListScopeButton(props: ComponentProps<typeof Button>) {
  return (
    <Button
      {...props}
      variant="outline"
      size="icon"
      className="active:translate-y-0! aria-pressed:bg-primary! aria-pressed:text-primary-foreground aria-pressed:hover:bg-primary/90!"
    />
  );
}
