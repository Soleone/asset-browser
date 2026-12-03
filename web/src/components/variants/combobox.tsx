import { type ComponentProps } from "react";
import { cn } from "cn";
import { ComboboxContent } from "@/components/ui/combobox";

/** Keep room for long names even when filtering hides the widest option. */
export function WideComboboxContent({
  className,
  ...props
}: ComponentProps<typeof ComboboxContent>) {
  return <ComboboxContent className={cn("w-80 min-w-0", className)} {...props} />;
}
