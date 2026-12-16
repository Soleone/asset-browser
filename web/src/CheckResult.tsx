import { Check, X } from "lucide-react";
import type { DraftTake } from "@/api";

/** What a collection's check said about a take. */
export function CheckResult({ review }: { review: NonNullable<DraftTake["review"]> }) {
  const Icon = review.ok ? Check : X;
  return (
    <p className="flex gap-2 text-sm">
      <Icon
        className={`mt-0.5 size-4 shrink-0 ${review.ok ? "text-success" : "text-destructive"}`}
        aria-label={review.ok ? "Passed the check" : "Didn't pass the check"}
      />
      <span className="wrap-anywhere">{review.reason}</span>
    </p>
  );
}
