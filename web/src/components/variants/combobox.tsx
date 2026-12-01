import { type ComponentProps } from "react";
import { cn } from "cn";
import { ComboboxContent } from "@/components/ui/combobox";

/** Combobox content as wide as its longest item, for a small trigger over a list of long names. */
export function WideComboboxContent({
  className,
  ...props
}: ComponentProps<typeof ComboboxContent>) {
  return <ComboboxContent className={cn("w-max min-w-64", className)} {...props} />;
}
