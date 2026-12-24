import type { CSSProperties, ReactNode } from "react";
import type { GenerationJob, JobStep, MeshSnapshot } from "@/api";
import { elapsed } from "@/FetchActivity";
import { useNow } from "@/hooks/use-now";
import { duration, jobTime, timeLeft } from "@/job-time";
import { modelLabel } from "@/loaded-model";

export function Ticking({ children }: { children: (now: number) => ReactNode }) {
  return children(useNow());
}

/** What a running job does now and how long it still needs, with a bar as long as it usually takes. */
export function JobLine({
  status,
  steps = [],
  startedAt,
}: {
  status: string;
  steps?: JobStep[];
  startedAt?: number;
}) {
  const now = useNow();
  const time = jobTime(steps, now);
  const { idle, left, over, farOver } = time;
  const counted = timeLeft(time);
  return (
    <span className="flex flex-col gap-1.5">
      <span className="flex flex-wrap justify-between gap-x-3 text-muted-foreground tabular-nums">
        <span>
          {status}
          {farOver !== undefined && `, usually ${duration(farOver)}`}
          {steps.length > 0 && left === undefined && !over && !idle && ", first run"}
        </span>
        <span className={`font-medium ${over ? "text-late" : "text-foreground"}`}>
          {counted
            ? over
              ? counted
              : `about ${counted}`
            : startedAt && `${elapsed(startedAt, now)} so far`}
        </span>
      </span>
      {left !== undefined && (
        <span aria-hidden className="flex gap-0.5">
          {steps.map((step, i) => (
            <StepBar key={`${step.id} ${i}`} step={step} now={now} />
          ))}
        </span>
      )}
    </span>
  );
}

function StepBar({ step: { usual = 0, startedAt, endedAt }, now }: { step: JobStep; now: number }) {
  const spent = startedAt && !endedAt ? (now - startedAt) / 1000 : 0;
  const late = spent > usual;
  return (
    <span
      className="h-1 grow-(--usual) overflow-hidden rounded-full bg-muted-foreground/25"
      style={{ "--usual": usual } as CSSProperties}
    >
      <span
        className={`block h-full w-(--done) ${late ? "bg-late" : "bg-primary"}`}
        style={
          { "--done": endedAt || late ? "100%" : `${(spent / usual) * 100 || 0}%` } as CSSProperties
        }
      />
    </span>
  );
}

/** Everything a running job does, with how long each step took and usually takes. */
export function JobSteps({ steps, state }: { steps: JobStep[]; state: MeshSnapshot }) {
  const now = useNow();
  return (
    <ol aria-label="Steps" className="flex flex-col gap-1 text-xs tabular-nums">
      {steps.map(({ id, name, loads, usual, startedAt, endedAt }, i) => {
        const running = startedAt && !endedAt;
        const usually = usual !== undefined && duration(usual);
        return (
          <li
            key={`${id} ${i}`}
            aria-current={running ? "step" : undefined}
            className={`flex justify-between gap-3 ${running ? "" : "text-muted-foreground"}`}
          >
            <span>{loads ? `Load ${modelLabel(state, loads)}` : name}</span>
            <span>
              {startedAt
                ? elapsed(startedAt, endedAt ?? now) + (usually ? `, usually ${usually}` : "")
                : usually && `about ${usually}`}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** A running job beside what it makes. */
export function JobProgress({
  job: { progress, steps, startedAt },
  state,
}: {
  job: Pick<GenerationJob, "progress" | "steps" | "startedAt">;
  state: MeshSnapshot;
}) {
  return (
    <div className="flex w-full max-w-prose flex-col gap-3 rounded-lg bg-muted px-3 py-2.5 text-sm">
      <p role="status" className="sr-only">
        {progress}
      </p>
      <JobLine status={progress} steps={steps} startedAt={startedAt} />
      {steps && steps.length > 1 && <JobSteps steps={steps} state={state} />}
    </div>
  );
}
