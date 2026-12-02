import type { ReactNode } from "react";
import type { ImportJob, QueuePack, UsageWindow } from "@/api";
import { type Shown, elapsed, shownPhase, workingIds } from "@/ImportQueue";
import { Clipped } from "@/Tip";
import { UsageRing } from "@/components/soleone/usage-ring/usage-ring";

const count = (n: number) => n.toLocaleString();
const clock = (time: number) => new Date(time).toTimeString().slice(0, 5);

// The bar's order and colors: done is the accent, waiting is the empty track.
const SEGMENTS: { phase: Shown; label: string; fill: string; swatch: string }[] = [
  { phase: "imported", label: "imported", fill: "fill-primary", swatch: "bg-primary" },
  { phase: "working", label: "working", fill: "fill-primary/45", swatch: "bg-primary/45" },
  {
    phase: "waiting",
    label: "waiting",
    fill: "fill-transparent",
    swatch: "border border-muted-foreground",
  },
  { phase: "retry", label: "to retry", fill: "fill-destructive", swatch: "bg-destructive" },
  {
    phase: "left-out",
    label: "left out",
    fill: "fill-muted-foreground/40",
    swatch: "bg-muted-foreground/40",
  },
];

/** Every Fab pack that can be imported as one bar, a segment per phase, with a legend that opens each in the queue. */
function PackBar({
  counts,
  onPick,
}: {
  counts: Record<Shown, number>;
  onPick: (phase: Shown) => void;
}) {
  const total = SEGMENTS.reduce((n, segment) => n + counts[segment.phase], 0);
  const gap = total / 250;
  const shown = SEGMENTS.filter((s) => counts[s.phase]);
  const starts = shown.map((_, i) => shown.slice(0, i).reduce((n, s) => n + counts[s.phase], 0));
  return (
    <div className="flex flex-col gap-2">
      <svg
        viewBox={`0 0 ${Math.max(total, 1)} 1`}
        preserveAspectRatio="none"
        role="img"
        aria-label={SEGMENTS.map((s) => `${counts[s.phase]} ${s.label}`).join(", ")}
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        {shown.map((segment, i) => (
          <rect
            key={segment.phase}
            x={starts[i]}
            width={Math.max(counts[segment.phase] - gap, gap)}
            height={1}
            className={segment.fill}
          />
        ))}
      </svg>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
        {shown.map((segment) => (
          <button
            key={segment.phase}
            type="button"
            onClick={() => onPick(segment.phase)}
            className="flex items-center gap-1.5 hover:text-foreground"
          >
            <span className={`size-2 rounded-xs ${segment.swatch}`} />
            <span className="text-foreground tabular-nums">{count(counts[segment.phase])}</span>
            {segment.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Each provider's quota as Factory shows it: what is left of the 5-hour window inside the week's ring. */
export function UsageRings({ quota }: { quota: Record<string, UsageWindow[] | null> }) {
  const ring = (window: UsageWindow) => ({
    left: Math.max(0, 100 - window.used),
    resets: window.resetAt,
  });
  return Object.entries(quota).flatMap(([provider, windows]) => {
    const fiveHour = windows?.find((window) => window.name === "5-hour");
    const week = windows?.find((window) => window.name === "weekly");
    if (!fiveHour || !week) return [];
    return [
      <UsageRing
        key={provider}
        provider={provider === "claude" ? "claude" : "openai"}
        fiveHour={ring(fiveHour)}
        sevenDay={ring(week)}
      />,
    ];
  });
}

function headline(job: ImportJob | null, now: number): [string, string] {
  if (!job) return ["Not running", "Start runs every step still missing."];
  const imported = job.live ? `, ${count(job.live.imported)} packs imported` : "";
  if (job.state === "running")
    return [
      "Importing",
      `Since ${clock(job.startedAt)}, ${elapsed(now - job.startedAt)}${imported}`,
    ];
  if (job.state === "stopping") return ["Stopping", "Ending the editors' current steps"];
  const end = job.endedAt ?? job.startedAt;
  const when = `At ${clock(end)}, after ${elapsed(end - job.startedAt)}${imported}`;
  if (job.state === "done") return ["Finished", when];
  if (job.state === "stopped") return ["Stopped", when];
  return ["Failed", `${when}: ${job.error}`];
}

/** What the import does now and how far all of it has come, above the tabs. */
export function ImportStatus({
  job,
  packs,
  controls,
  onPick,
}: {
  job: ImportJob | null;
  packs?: QueuePack[];
  controls: ReactNode;
  onPick: (phase: Shown) => void;
}) {
  // The server stamps each update, once a second during a run.
  const now = job?.updatedAt ?? job?.endedAt ?? job?.startedAt ?? 0;
  const live = job?.state === "running" || job?.state === "stopping" ? job.live : undefined;
  const working = workingIds(live);
  const counts = Object.fromEntries(SEGMENTS.map((s) => [s.phase, 0])) as Record<Shown, number>;
  for (const pack of packs ?? []) {
    const phase = shownPhase(pack, working);
    if (phase in counts) counts[phase]++;
  }
  const total = SEGMENTS.reduce((n, segment) => n + counts[segment.phase], 0);
  const [title, meta] = headline(job, now);
  const dot =
    job?.state === "running"
      ? "bg-primary motion-safe:animate-pulse"
      : job?.state === "failed"
        ? "bg-destructive"
        : "bg-muted-foreground";
  const next = [
    counts.waiting &&
      `${count(counts.waiting)} waiting${live?.eta ? `, about ${elapsed(live.eta)}` : ""}`,
    counts.retry && `${counts.waiting ? "then " : ""}${count(counts.retry)} to retry`,
  ].filter(Boolean);
  const rows = [
    ...(live?.editors ?? []).map((pack) => ({ who: `Editor ${pack.editor}`, ...pack })),
    ...(live?.catalog ?? []).map((pack) => ({ who: "Catalog", ...pack })),
  ];
  const stalled = live?.lanes.filter((lane) => !/running$|^done$/.test(lane.text)) ?? [];

  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span aria-hidden className={`size-2 shrink-0 rounded-full ${dot}`} />
        <span className="font-medium">{title}</span>
        <span className="min-w-0 flex-1 text-muted-foreground tabular-nums">{meta}</span>
        {controls}
      </div>
      {job?.fab === "failed" && (
        <p className="text-destructive">
          Fab downloads stopped: every editor failed three times in a row. The other steps go on.
        </p>
      )}
      {packs && total > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline gap-2 tabular-nums">
            <span className="font-medium">
              {count(counts.imported)} of {count(total)} packs imported
            </span>
            <span className="ml-auto text-muted-foreground">
              {Math.floor((100 * counts.imported) / total)}%
            </span>
          </div>
          <PackBar counts={counts} onPick={onPick} />
          {next.length > 0 && <p className="text-muted-foreground">Next: {next.join(", ")}</p>}
        </div>
      )}
      {rows.length > 0 && (
        <ul className="flex flex-col border-t pt-2">
          {rows.map((row, i) => (
            <li key={i} className="flex h-8 items-center gap-3">
              <span className="w-16 shrink-0 text-muted-foreground">{row.who}</span>
              {row.title ? (
                <>
                  <Clipped text={row.title} className="min-w-0 flex-1" />
                  <span className="w-40 shrink-0 truncate text-muted-foreground">{row.step}</span>
                  <span className="w-28 shrink-0 truncate text-right text-muted-foreground tabular-nums">
                    {row.detail || (row.since && elapsed(now - row.since))}
                  </span>
                </>
              ) : (
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{row.step}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {live && (
        <div className="grid grid-cols-3 gap-4 border-t pt-3">
          <Figure
            label="Described"
            value={`${count(live.labeled)} this run`}
            note={`${count(live.perMinute)} a minute, ${count(live.labelsWaiting)} waiting`}
          />
          <Figure
            label="Rendered"
            value={`${count(live.rendered)} this run`}
            note={live.renderFailed ? `${count(live.renderFailed)} failed` : ""}
          />
          <Figure label="Searchable" value={`${count(live.embedded)} this run`} note="" />
          {stalled.map((lane) => (
            <p key={lane.provider} className="col-span-3 text-muted-foreground">
              {lane.provider}: {lane.text}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}

function Figure({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex flex-col tabular-nums">
      <span className="text-muted-foreground">{label}</span>
      <span>{value}</span>
      {note && <span className="text-muted-foreground">{note}</span>}
    </div>
  );
}
