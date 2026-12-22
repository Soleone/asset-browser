import type { ReactNode } from "react";

/** Floats over the bottom of the results, so what it offers stays in reach while they scroll. */
export function FloatingBar({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none sticky bottom-4 z-20 flex justify-center px-4 pb-4">
      <div className="pointer-events-auto flex flex-wrap items-center gap-1 rounded-xl border bg-popover py-1.5 pr-1.5 pl-3 text-sm text-popover-foreground shadow-lg">
        {children}
      </div>
    </div>
  );
}
