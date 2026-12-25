import type { ComponentProps } from "react";
import { cn } from "cn";
import { RadioGroup } from "@/components/ui/radio-group";

/** Choices on one line, for a short pick like a report's kind. */
export function InlineRadioGroup({ className, ...props }: ComponentProps<typeof RadioGroup>) {
  return <RadioGroup className={cn("flex gap-6", className)} {...props} />;
}
