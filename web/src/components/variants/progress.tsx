import { cn } from "cn";

/** A thin bar of how much is done, the browser's own progress element in the theme's colors. */
export function ProgressBar({
  value,
  max,
  failed = false,
  className,
}: {
  value: number;
  max: number;
  failed?: boolean;
  className?: string;
}) {
  return (
    <progress
      value={value}
      max={Math.max(max, 1)}
      className={cn(
        "h-1.5 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-webkit-progress-bar]:bg-muted",
        failed
          ? "[&::-moz-progress-bar]:bg-destructive [&::-webkit-progress-value]:bg-destructive"
          : "[&::-moz-progress-bar]:bg-success [&::-webkit-progress-value]:bg-success",
        className,
      )}
    />
  );
}
