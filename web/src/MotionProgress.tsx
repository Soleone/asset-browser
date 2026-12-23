import { Check, Circle, LoaderCircle } from "lucide-react";
import { type MeshJob, type Motion, motionPhases } from "@/api";
import { elapsed } from "@/FetchActivity";
import { useNow } from "@/hooks/use-now";
import { usualMotionSeconds } from "@/mesh-jobs";

const names = {
  load: "Load the motion model",
  generate: "Generate takes",
  fit: "Put them on Manny",
};

/** What a running motion job has done, does now and does next, with how long each takes. */
export function MotionProgress({
  job,
  phases,
  motions,
  loadSeconds,
}: {
  job: MeshJob;
  phases: NonNullable<MeshJob["phases"]>;
  motions: Motion[];
  /** How long the model took to load last time. */
  loadSeconds?: number;
}) {
  const now = useNow();
  const usual: Partial<Record<keyof typeof names, number>> = {
    load: loadSeconds,
    ...usualMotionSeconds(motions, job.takes ?? 1),
  };
  const current = motionPhases.findLastIndex((phase) => phases[phase]);
  return (
    <ol
      aria-label="Progress"
      className="flex max-w-prose flex-col gap-2 rounded-lg bg-muted px-3 py-2 text-sm"
    >
      {motionPhases.map((phase, index) => {
        const seconds = usual[phase];
        const about = seconds !== undefined && elapsed(0, seconds * 1000);
        const running = index === current;
        const Icon = running ? LoaderCircle : index < current ? Check : Circle;
        const time =
          index > current
            ? about && `about ${about}`
            : elapsed(phases[phase]!, running ? now : phases[motionPhases[index + 1]!]!) +
              (running && about ? ` of about ${about}` : "");
        return (
          <li
            key={phase}
            aria-current={running ? "step" : undefined}
            className={`flex items-center gap-2 ${running ? "" : "text-muted-foreground"}`}
          >
            <Icon
              className={`size-4 shrink-0 ${running ? "motion-safe:animate-spin" : ""}`}
              aria-hidden
            />
            {running ? job.progress : names[phase]}
            <span className="ml-auto pl-3 text-muted-foreground tabular-nums">{time}</span>
          </li>
        );
      })}
    </ol>
  );
}
