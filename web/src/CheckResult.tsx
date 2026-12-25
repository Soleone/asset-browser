import { Check, TriangleAlert, X } from "lucide-react";
import type { DraftTake } from "@/api";

/** What a check, or the user, said about a take. */
export function CheckResult({ review }: { review: NonNullable<DraftTake["review"]> }) {
  const Icon = review.ok ? Check : X;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="flex gap-2">
        <Icon
          className={`mt-0.5 size-4 shrink-0 ${review.ok ? "text-success" : "text-destructive"}`}
          aria-label={
            review.fix
              ? "You wanted this fixed"
              : review.ok
                ? "Passed the check"
                : "Didn't pass the check"
          }
        />
        <span className="wrap-anywhere">{review.reason}</span>
      </p>
      {review.colors && (
        <p className="flex gap-2">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <span className="wrap-anywhere">{review.colors}</span>
        </p>
      )}
    </div>
  );
}
