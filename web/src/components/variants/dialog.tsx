import { type ComponentProps, useCallback } from "react";
import { cn } from "cn";
import { DialogContent } from "@/components/ui/dialog";
import { TabsContent } from "@/components/ui/tabs";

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

/** Tabbed dialog content whose header and tabs stay put while only the active panel scrolls. */
export function TabbedDialogContent({ className, ...props }: ComponentProps<typeof DialogContent>) {
  return (
    <AnchoredDialogContent
      className={cn("flex flex-col overflow-hidden [scrollbar-gutter:auto]", className)}
      {...props}
    />
  );
}

/**
 * The panel of a `TabbedDialogContent`: the one part that scrolls. Its thin scrollbar sits in the
 * dialog's right padding, so rows end where the header does instead of short of it.
 */
export function ScrollingTabsContent({ className, ...props }: ComponentProps<typeof TabsContent>) {
  return (
    <TabsContent
      className={cn(
        "-mr-3 min-h-0 overflow-y-auto [scrollbar-gutter:stable] [scrollbar-width:thin]",
        className,
      )}
      {...props}
    />
  );
}

/** An anchored dialog that grows out of the rect it was opened from, in place of the usual zoom. */
export function GrowingDialogContent({
  from,
  className,
  ...props
}: ComponentProps<typeof DialogContent> & { from: DOMRect | null }) {
  // Runs when the popup mounts, not when its content changes.
  const grow = useCallback(
    (popup: HTMLDivElement | null) => {
      if (!popup || !from || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const to = popup.getBoundingClientRect();
      const dx = from.x + from.width / 2 - (to.x + to.width / 2);
      const dy = from.y + from.height / 2 - (to.y + to.height / 2);
      popup.animate(
        [
          {
            transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})`,
            opacity: 0.4,
          },
          { transform: "none", opacity: 1 },
        ],
        { duration: 250, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      );
    },
    [from],
  );
  return (
    <AnchoredDialogContent
      ref={grow}
      className={cn("data-open:animate-none", className)}
      {...props}
    />
  );
}
