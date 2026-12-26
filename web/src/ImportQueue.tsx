import { ExternalLinkIcon, MinusCircleIcon, RotateCwIcon, Undo2Icon } from "lucide-react";
import { Reorder, useDragControls } from "motion/react";
import { type ReactNode, useState } from "react";
import { type ImportLive, type QueuePack, changePack, movePack } from "@/api";
import {
  type Action,
  ErrorText,
  PackActions,
  PackCard,
  StagePill,
  failure,
  reasonOf,
} from "@/PackCard";
import { ReorderHandle } from "@/ReorderHandle";
import { roughly } from "@/job-time";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

type Act = (action: () => Promise<unknown>) => Promise<void>;
export type Shown = QueuePack["phase"] | "working";

/** The ids of the packs an editor or the catalog works on now. */
export const workingIds = (live?: ImportLive) =>
  new Set(
    [...(live?.editors ?? []), ...(live?.catalog ?? [])].flatMap((pack) =>
      pack.id ? [pack.id] : [],
    ),
  );

export const shownPhase = (pack: QueuePack, working: Set<string>): Shown =>
  working.has(pack.id) ? "working" : pack.phase === "interrupted" ? "waiting" : pack.phase;

const leftOutWhy = (pack: QueuePack) =>
  !pack.error
    ? "Left out by you"
    : /Fab has no such listing/.test(pack.error)
      ? "No longer on Fab"
      : failure(pack.error);

/** What the queue and retry tabs both do to a pack. */
function packActions(act: Act, onChanged: () => Promise<unknown>) {
  const change = (action: "first" | "skip" | "discard", pack: QueuePack) => () =>
    void act(async () => {
      await changePack(action, pack.id);
      await onChanged();
    });
  return {
    change,
    deleter: (pack: QueuePack) => (pack.kept ? change("discard", pack) : undefined),
    leave: (pack: QueuePack): Action => ({
      label: "Leave out",
      icon: MinusCircleIcon,
      run: change("skip", pack),
    }),
  };
}

/** A waiting pack that drags from its handle only, so touching the rest of it scrolls the list. */
function Pick({
  pack,
  onDragEnd,
  children,
}: {
  pack: QueuePack;
  onDragEnd: () => void;
  children: (grip: { onPointerDown: (event: React.PointerEvent) => void }) => ReactNode;
}) {
  const controls = useDragControls();
  return (
    <Reorder.Item
      as="li"
      value={pack.id}
      dragListener={false}
      dragControls={controls}
      onDragEnd={onDragEnd}
      transition={{ duration: 0.15, ease: "easeOut" }}
      whileDrag={{ scale: 1.01, boxShadow: "0 10px 28px rgb(0 0 0 / 0.18)" }}
      className="relative rounded-lg bg-popover"
    >
      {children({ onPointerDown: (event) => controls.start(event) })}
    </Reorder.Item>
  );
}

function Section({ id, title, children }: { id?: string; title: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="flex scroll-mt-2 flex-col gap-2">
      <h3 className="font-medium">{title}</h3>
      {children}
    </section>
  );
}

const cards = "flex flex-col gap-1.5";

/** The line of Fab packs: what works now, what comes next in the order import takes it, and what it can't import. */
export function ImportQueue({
  packs,
  live,
  now,
  chosen,
  onChoose,
  act,
  onChanged,
}: {
  packs: QueuePack[];
  live?: ImportLive;
  now: number;
  /** The waiting packs ticked to import. Without onChoose there is nothing to tick. */
  chosen: ReadonlySet<string>;
  onChoose?: (ids: ReadonlySet<string>) => void;
  act: Act;
  onChanged: () => Promise<unknown>;
}) {
  const [showUnsupported, setShowUnsupported] = useState(false);
  const [filter, setFilter] = useState("");
  // The order while a pack is dragged, held until the move is saved so the list doesn't jump back.
  const [order, setOrder] = useState<string[]>();
  const working = workingIds(live);
  const { deleter, leave } = packActions(act, onChanged);
  const move = async (pack: QueuePack, index: number) => {
    await act(async () => {
      await movePack(pack.id, index);
      await onChanged();
    });
    setOrder(undefined);
  };
  const next = packs.filter((pack) => shownPhase(pack, working) === "waiting");
  const wanted = filter.trim().toLowerCase();
  const matching = next.filter((pack) => pack.title.toLowerCase().includes(wanted));
  const shownNext = order ? order.flatMap((id) => next.filter((pack) => pack.id === id)) : matching;
  const allChosen = matching.length > 0 && matching.every(({ id }) => chosen.has(id));
  const choose = (ids: string[], on: boolean) => {
    const changed = new Set(chosen);
    for (const id of ids) {
      if (on) changed.add(id);
      else changed.delete(id);
    }
    onChoose?.(changed);
  };
  const unsupported = packs.filter((pack) => pack.phase === "unsupported");
  const byId = new Map(packs.map((pack) => [pack.id, pack]));
  const busy = [
    ...(live?.editors ?? []).map((pack) => ({ who: `Editor ${pack.editor}`, ...pack })),
    ...(live?.catalog ?? []).map((pack) => ({ who: "Catalog", ...pack })),
  ].filter((pack) => pack.id);

  return (
    <div className="flex flex-col gap-6 pb-1">
      {busy.length > 0 && (
        <Section id="queue-working" title={`Working (${busy.length})`}>
          <ul className={cards}>
            {busy.map((live) => (
              <li key={live.id}>
                <PackCard
                  title={live.title ?? ""}
                  bytes={byId.get(live.id!)?.bytes}
                  pill={
                    <StagePill
                      // The queue reads a pack's step from its files; the catalog having it says more.
                      pack={{
                        ...byId.get(live.id!),
                        phase: "waiting",
                        ...(live.who === "Catalog" && { stage: { step: "importing" } }),
                      }}
                      working
                    />
                  }
                  note={[
                    live.who,
                    live.step,
                    live.detail || (live.since && elapsed(now - live.since)),
                    live.left && `about ${roughly(live.left / 1000)} left`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                />
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section id="queue-waiting" title={`Up next (${next.length})`}>
        {onChoose && next.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 px-3">
            <label className="flex items-center gap-2">
              <Checkbox
                checked={allChosen}
                onCheckedChange={(on) =>
                  choose(
                    matching.map(({ id }) => id),
                    on,
                  )
                }
              />
              All
            </label>
            <Input
              className="flex-1"
              aria-label="Find a pack"
              placeholder="Find a pack"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </div>
        )}
        {shownNext.length ? (
          <Reorder.Group
            as="ol"
            axis="y"
            values={shownNext.map((pack) => pack.id)}
            onReorder={setOrder}
            className={cards}
          >
            {shownNext.map((pack, index) => (
              <Pick
                key={pack.id}
                pack={pack}
                onDragEnd={() => {
                  const to = order?.indexOf(pack.id) ?? -1;
                  if (to >= 0 && to !== next.indexOf(pack)) void move(pack, to);
                  else setOrder(undefined);
                }}
              >
                {(grip) => (
                  <PackCard
                    title={pack.title}
                    bytes={pack.bytes}
                    pill={<StagePill pack={pack} />}
                    note={
                      pack.phase === "interrupted"
                        ? "Interrupted"
                        : pack.usual &&
                          `about ${roughly(pack.usual)}${pack.bytes ? "" : " on average"}`
                    }
                    lead={
                      <>
                        {/* A place among only the packs found says nothing about the whole line. */}
                        {!wanted && (
                          <ReorderHandle
                            label={pack.title}
                            index={index}
                            count={shownNext.length}
                            onMove={(target) => void move(pack, target)}
                            grip={grip}
                          />
                        )}
                        {onChoose && (
                          <Checkbox
                            aria-label={`Import ${pack.title}`}
                            checked={chosen.has(pack.id)}
                            onCheckedChange={(on) => choose([pack.id], on)}
                          />
                        )}
                      </>
                    }
                    actions={<PackActions actions={[leave(pack)]} onDelete={deleter(pack)} />}
                  />
                )}
              </Pick>
            ))}
          </Reorder.Group>
        ) : (
          <p className="text-muted-foreground">
            {next.length ? "No pack has that name." : "No packs waiting."}
          </p>
        )}
      </Section>
      {unsupported.length > 0 && (
        <Section
          id="queue-unsupported"
          title={
            <span className="flex items-center justify-between gap-2">
              Not importable ({unsupported.length})
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setShowUnsupported(!showUnsupported)}
              >
                {showUnsupported ? "Hide" : "Show"}
              </Button>
            </span>
          }
        >
          <p className="text-muted-foreground">
            Complete projects, code plugins and listings with no Unreal asset pack or model files.
          </p>
          {showUnsupported && (
            <ul className={cards}>
              {unsupported.map((pack) => (
                <li key={pack.id}>
                  <PackCard
                    title={pack.title}
                    bytes={pack.bytes}
                    pill={<StagePill pack={pack} />}
                    note={pack.error}
                    actions={
                      <PackActions
                        actions={[
                          {
                            label: "Open on Fab",
                            icon: ExternalLinkIcon,
                            run: () => window.open(pack.fabUrl, "_blank", "noreferrer"),
                          },
                        ]}
                      />
                    }
                  />
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
    </div>
  );
}

/** The Fab packs a run failed on or that were left out, with why, and the way back into line. */
export function ImportRetry({
  packs,
  act,
  onChanged,
}: {
  packs: QueuePack[];
  act: Act;
  onChanged: () => Promise<unknown>;
}) {
  const { change, deleter, leave } = packActions(act, onChanged);
  const retry = packs.filter((pack) => pack.phase === "retry");
  const leftOut = packs.filter((pack) => pack.phase === "left-out");
  const byReason = [
    ...retry.reduce((groups, pack) => {
      const reason = reasonOf(pack.error ?? "");
      return groups.set(reason, (groups.get(reason) ?? 0) + 1);
    }, new Map<string, number>()),
  ].sort(([, a], [, b]) => b - a);
  const details = (pack: QueuePack) => pack.error && <ErrorText error={pack.error} />;

  return (
    <div className="flex flex-col gap-6 pb-1">
      <Section id="queue-retry" title={`To retry (${retry.length})`}>
        {retry.length ? (
          <>
            <p className="text-muted-foreground">
              They go after the waiting packs, each from what it kept.
            </p>
            <ul className="grid grid-cols-1 gap-x-8 gap-y-0.5 py-1 sm:grid-cols-2">
              {byReason.map(([reason, n]) => (
                <li key={reason} className="flex gap-2">
                  <span className="w-6 shrink-0 text-right font-medium tabular-nums">{n}</span>
                  <span className="text-muted-foreground">{reason}</span>
                </li>
              ))}
            </ul>
            <ul className={cards}>
              {retry.map((pack) => (
                <li key={pack.id}>
                  <PackCard
                    title={pack.title}
                    bytes={pack.bytes}
                    pill={<StagePill pack={pack} />}
                    note={failure(pack.error ?? "")}
                    details={details(pack)}
                    actions={
                      <PackActions
                        actions={[
                          { label: "Retry now", icon: RotateCwIcon, run: change("first", pack) },
                          leave(pack),
                        ]}
                        onDelete={deleter(pack)}
                      />
                    }
                  />
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-muted-foreground">Nothing failed.</p>
        )}
      </Section>
      {leftOut.length > 0 && (
        <Section id="queue-left-out" title={`Left out (${leftOut.length})`}>
          <ul className={cards}>
            {leftOut.map((pack) => (
              <li key={pack.id}>
                <PackCard
                  title={pack.title}
                  bytes={pack.bytes}
                  pill={<StagePill pack={pack} />}
                  note={leftOutWhy(pack)}
                  details={details(pack)}
                  actions={
                    <PackActions
                      actions={[
                        { label: "Put back in line", icon: Undo2Icon, run: change("first", pack) },
                      ]}
                      onDelete={deleter(pack)}
                    />
                  }
                />
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

/** How long something has run, to the second under a minute and to the minute after. */
export function elapsed(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return `${Math.max(0, Math.round(ms / 1000))} s`;
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
