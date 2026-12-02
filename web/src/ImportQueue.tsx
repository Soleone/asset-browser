import {
  CircleDashedIcon,
  DownloadIcon,
  ExternalLinkIcon,
  HardDriveDownloadIcon,
  LibraryBigIcon,
  type LucideIcon,
  MinusCircleIcon,
  PackageCheckIcon,
  PackageOpenIcon,
  RotateCwIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { Reorder, useDragControls } from "motion/react";
import { type ReactNode, useState } from "react";
import { type ImportLive, type QueuePack, changePack, movePack } from "@/api";
import { ReorderHandle } from "@/ReorderHandle";
import { Clipped, IconButton } from "@/Tip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

type Act = (action: () => Promise<unknown>) => Promise<void>;
export type Shown = QueuePack["phase"] | "working";

const count = (n: number) => n.toLocaleString();

/** The ids of the packs an editor or the catalog works on now. */
export const workingIds = (live?: ImportLive) =>
  new Set(
    [...(live?.editors ?? []), ...(live?.catalog ?? [])].flatMap((pack) =>
      pack.id ? [pack.id] : [],
    ),
  );

export const shownPhase = (pack: QueuePack, working: Set<string>): Shown =>
  working.has(pack.id) ? "working" : pack.phase === "interrupted" ? "waiting" : pack.phase;

// The import's errors in a few words, so the same cause groups packs; the full text opens under the pack.
const reasons: [RegExp, string][] = [
  [/Not enough free space/, "Scratch disk was full"],
  [/did not become ready/, "Editor did not start"],
  [/operation was aborted/, "Stopped by a timeout"],
  [/MCP ports .* in use/, "No free editor port"],
  [/Fab has no such listing/, "Fab did not find it"],
  [/is not valid JSON/, "Export wrote invalid JSON"],
  [/ENOENT|EPERM/, "Scratch file went missing"],
  [/ECONNRESET/, "Editor connection dropped"],
  [/did not answer within/, "Editor stopped answering"],
  [/Unreal crashed/, "Unreal crashed on it"],
  [/AssetData|RuntimeError/, "Export script error"],
];
const reasonOf = (error: string) =>
  reasons.find(([pattern]) => pattern.test(error))?.[1] ?? error.split("\n").at(-1)!.slice(0, 80);

/**
 * Where a pack stands, from the step it is at and what it kept: a download that did not finish
 * starts over, an export goes on from the last asset it finished.
 */
function standing(pack: QueuePack, working: boolean): { icon: LucideIcon; label: string } {
  const stage = pack.stage!;
  const progress = stage.total ? ` ${count(stage.exported ?? 0)} of ${count(stage.total)}` : "";
  if (stage.step === "importing")
    return working
      ? { icon: LibraryBigIcon, label: "Adding to catalog" }
      : { icon: PackageCheckIcon, label: "Exported" };
  if (stage.step === "exporting")
    return working
      ? { icon: PackageOpenIcon, label: `Exporting${progress}` }
      : stage.exported
        ? { icon: PackageOpenIcon, label: `Exported${progress}` }
        : { icon: HardDriveDownloadIcon, label: "Downloaded" };
  if (working) return { icon: DownloadIcon, label: "Downloading" };
  return pack.kept
    ? { icon: DownloadIcon, label: "Download unfinished" }
    : { icon: CircleDashedIcon, label: "Not started" };
}

const tones = {
  working: "text-primary animate-pulse",
  failed: "text-destructive",
  other: "text-muted-foreground",
};

function Standing({ pack, tone }: { pack: QueuePack; tone: keyof typeof tones }) {
  const { icon: Icon, label } = standing(pack, tone === "working");
  return (
    <Badge variant="outline">
      <Icon className={tones[tone]} />
      {label}
    </Badge>
  );
}

const leftOutWhy = (pack: QueuePack) =>
  !pack.error
    ? "Left out by you"
    : /Fab has no such listing/.test(pack.error)
      ? "No longer on Fab"
      : reasonOf(pack.error);

type Action = { label: string; icon: LucideIcon; run: () => void };

/**
 * A pack's actions as icon buttons that show while the row is hovered or focused. Deleting a kept
 * download can't be undone, so it asks first, in place of the buttons.
 */
function RowActions({ actions, onDelete }: { actions: Action[]; onDelete?: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="flex w-24 shrink-0 justify-end gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
      {asking ? (
        <>
          <Button size="sm" variant="destructive" onClick={onDelete}>
            Delete
          </Button>
          <IconButton size="icon-sm" label="Keep it" onClick={() => setAsking(false)}>
            <XIcon />
          </IconButton>
        </>
      ) : (
        <>
          {actions.map(({ label, icon: Icon, run }) => (
            <IconButton key={label} size="icon-sm" label={label} onClick={run}>
              <Icon />
            </IconButton>
          ))}
          {onDelete && (
            <IconButton
              size="icon-sm"
              label="Delete the download it kept"
              onClick={() => setAsking(true)}
            >
              <Trash2Icon />
            </IconButton>
          )}
        </>
      )}
    </div>
  );
}

/** A pack with where it stands, a note and its actions; a failure's full text opens under it. */
function PackRow({
  pack,
  tone = "other",
  note,
  lead,
  actions,
}: {
  pack: QueuePack;
  tone?: keyof typeof tones;
  note?: ReactNode;
  lead?: ReactNode;
  actions?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="group flex flex-col py-2">
      <div className="flex items-center gap-3">
        {lead}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Clipped text={pack.title} />
          <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
            {pack.stage && <Standing pack={pack} tone={tone} />}
            {pack.error && tone === "failed" ? (
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className="truncate text-left hover:text-foreground"
              >
                {note}
              </button>
            ) : (
              <span className="truncate">{note}</span>
            )}
          </span>
        </div>
        {actions ?? <div className="w-24 shrink-0" />}
      </div>
      {open && (
        <p className="pt-1 font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground">
          {pack.error}
        </p>
      )}
    </div>
  );
}

const rowLine = "border-b last:border-b-0";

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
      className={`relative bg-popover ${rowLine}`}
    >
      {children({ onPointerDown: (event) => controls.start(event) })}
    </Reorder.Item>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="flex scroll-mt-2 flex-col gap-1">
      <h3 className="font-medium">{title}</h3>
      {children}
    </section>
  );
}

/** The Fab packs not yet imported, in the order import takes them, each with the actions that apply. */
export function ImportQueue({
  packs,
  live,
  now,
  act,
  onChanged,
}: {
  packs: QueuePack[];
  live?: ImportLive;
  now: number;
  act: Act;
  onChanged: () => Promise<unknown>;
}) {
  const [showUnsupported, setShowUnsupported] = useState(false);
  // The order while a pack is dragged, held until the move is saved so the list doesn't jump back.
  const [order, setOrder] = useState<string[]>();
  const working = workingIds(live);
  const change = (action: "first" | "skip" | "discard", pack: QueuePack) => () =>
    void act(async () => {
      await changePack(action, pack.id);
      await onChanged();
    });
  const move = async (pack: QueuePack, index: number) => {
    await act(async () => {
      await movePack(pack.id, index);
      await onChanged();
    });
    setOrder(undefined);
  };
  const of = (phase: Shown) => packs.filter((pack) => shownPhase(pack, working) === phase);
  const next = of("waiting");
  const shownNext = order ? order.flatMap((id) => next.filter((pack) => pack.id === id)) : next;
  const retry = of("retry");
  const leftOut = of("left-out");
  const unsupported = of("unsupported");
  const byReason = [
    ...retry.reduce((groups, pack) => {
      const reason = reasonOf(pack.error ?? "");
      return groups.set(reason, (groups.get(reason) ?? 0) + 1);
    }, new Map<string, number>()),
  ].sort(([, a], [, b]) => b - a);
  const byId = new Map(packs.map((pack) => [pack.id, pack]));
  const busy = [...(live?.editors ?? []), ...(live?.catalog ?? [])].filter((pack) => pack.id);
  const deleter = (pack: QueuePack) => (pack.kept ? change("discard", pack) : undefined);
  const leave: (pack: QueuePack) => Action = (pack) => ({
    label: "Leave out",
    icon: MinusCircleIcon,
    run: change("skip", pack),
  });

  return (
    <div className="flex flex-col gap-6 pb-1">
      {busy.length > 0 && (
        <Section id="queue-working" title={`Working (${busy.length})`}>
          <ul className="flex flex-col">
            {busy.map((live) => (
              <li key={live.id} className={rowLine}>
                <PackRow
                  pack={
                    byId.get(live.id!) ?? {
                      id: live.id!,
                      title: live.title ?? "",
                      fabUrl: "",
                      phase: "waiting",
                      error: null,
                      kept: false,
                    }
                  }
                  tone="working"
                  note={[live.detail, live.since && elapsed(now - live.since)]
                    .filter(Boolean)
                    .join(", ")}
                />
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section id="queue-waiting" title={`Up next (${next.length})`}>
        {next.length ? (
          <Reorder.Group
            as="ol"
            axis="y"
            values={shownNext.map((pack) => pack.id)}
            onReorder={setOrder}
            className="flex flex-col"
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
                  <PackRow
                    pack={pack}
                    note={pack.phase === "interrupted" && "Interrupted"}
                    lead={
                      <ReorderHandle
                        label={pack.title}
                        index={index}
                        count={shownNext.length}
                        onMove={(target) => void move(pack, target)}
                        grip={grip}
                      />
                    }
                    actions={<RowActions actions={[leave(pack)]} onDelete={deleter(pack)} />}
                  />
                )}
              </Pick>
            ))}
          </Reorder.Group>
        ) : (
          <p className="text-muted-foreground">No packs waiting.</p>
        )}
      </Section>
      {retry.length > 0 && (
        <Section id="queue-retry" title={`To retry (${retry.length})`}>
          <p className="text-muted-foreground">
            They failed in a run and go after the waiting packs, from what they kept.
          </p>
          <ul className="grid grid-cols-1 gap-x-8 py-2 sm:grid-cols-2">
            {byReason.map(([reason, n]) => (
              <li key={reason} className="flex justify-between gap-3">
                <span className="text-muted-foreground">{reason}</span>
                <span className="tabular-nums">{n}</span>
              </li>
            ))}
          </ul>
          <ul className="flex flex-col">
            {retry.map((pack) => (
              <li key={pack.id} className={rowLine}>
                <PackRow
                  pack={pack}
                  tone="failed"
                  note={reasonOf(pack.error ?? "")}
                  actions={
                    <RowActions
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
        </Section>
      )}
      {leftOut.length > 0 && (
        <Section id="queue-left-out" title={`Left out (${leftOut.length})`}>
          <ul className="flex flex-col">
            {leftOut.map((pack) => (
              <li key={pack.id} className={rowLine}>
                <PackRow
                  pack={pack}
                  note={leftOutWhy(pack)}
                  actions={
                    <RowActions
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
      {unsupported.length > 0 && (
        <Section id="queue-unsupported" title={`Not importable (${unsupported.length})`}>
          <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
            Complete projects, code plugins and listings with no Unreal asset pack.
            <Button size="sm" variant="ghost" onClick={() => setShowUnsupported(!showUnsupported)}>
              {showUnsupported ? "Hide" : "Show"}
            </Button>
          </p>
          {showUnsupported && (
            <ul className="flex flex-col">
              {unsupported.map((pack) => (
                <li key={pack.id} className={rowLine}>
                  <PackRow
                    pack={pack}
                    note={pack.error}
                    actions={
                      <RowActions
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

/** How long something has run, to the second under a minute and to the minute after. */
export function elapsed(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return `${Math.max(0, Math.round(ms / 1000))} s`;
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
