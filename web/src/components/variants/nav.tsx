import type { ComponentProps } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { PopoverContent, PopoverTitle } from "@/components/ui/popover";
import { FixedSelectTrigger } from "@/components/variants/select";

/** A full-width row to browse by, with its count at the end. */
export function NavButton({
  current,
  className,
  ...props
}: ComponentProps<typeof Button> & { current?: boolean }) {
  return (
    <Button
      {...props}
      variant={current ? "secondary" : "ghost"}
      size="sm"
      aria-current={current ? "page" : undefined}
      className={cn("w-full justify-start gap-2 px-2 text-sm font-normal", className)}
    />
  );
}

/** A project's name as the heading of its rows. */
export function NavSelectTrigger(props: ComponentProps<typeof FixedSelectTrigger>) {
  return (
    <FixedSelectTrigger
      {...props}
      className="w-full border-transparent bg-transparent px-2 font-medium hover:bg-muted dark:bg-transparent dark:hover:bg-muted"
    />
  );
}

/** A short menu of NavButtons. */
export function NavMenuContent({
  wide,
  ...props
}: ComponentProps<typeof PopoverContent> & { wide?: boolean }) {
  return (
    <PopoverContent
      {...props}
      className={cn(
        "max-h-(--available-height) gap-0 overflow-y-auto p-1",
        wide ? "grid w-120 grid-cols-2" : "w-64",
      )}
    />
  );
}

export function NavMenuTitle(props: ComponentProps<typeof PopoverTitle>) {
  return <PopoverTitle {...props} className="px-2 py-1 text-xs text-muted-foreground" />;
}
