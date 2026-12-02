import { type ReactNode, useState } from "react";
import { type ImportLive, type QueuePack, type StageProgress, changePack } from "@/api";
import { Clipped } from "@/Tip";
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

/** What a pack's next try starts from. */
function resumes(pack: QueuePack) {
  if (!pack.kept) return "starts over";
  const stage: StageProgress | undefined = pack.stage;
  if (stage?.step === "importing") return "export kept";
  if (stage?.step === "exporting")
    return stage.total
      ? `download kept, ${count(stage.exported ?? 0)} of ${count(stage.total)} exported`
      : "download kept";
  return "download not finished";
}

const leftOutWhy = (pack: QueuePack) =>
  !pack.error
    ? "Left out by you"
    : /Fab has no such listing/.test(pack.error)
      ? "No longer on Fab"
      : reasonOf(pack.error);

/** A pack with its note and the actions that apply to it; the full error opens under it. */
function PackRow({
  pack,
  note,
  failed = false,
  children,
}: {
  pack: QueuePack;
  note: ReactNode;
  failed?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className="flex flex-col border-b py-2 last:border-b-0">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <Clipped text={pack.title} />
          {pack.error && failed ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="self-start text-left text-muted-foreground hover:text-foreground"
            >
              {note}
            </button>
          ) : (
            <span className="text-muted-foreground">{note}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">{children}</div>
      </div>
      {open && (
        <p className="pt-1 font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground">
          {pack.error}
        </p>
      )}
    </li>
  );
}

/** Deleting a kept download can't be undone, so it asks first, in place of its button. */
function DeleteDownload({ onDelete }: { onDelete: () => Promise<unknown> }) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>
        Delete download
      </Button>
    );
  return (
    <>
      <Button size="sm" variant="destructive" onClick={() => void onDelete()}>
        Delete
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </>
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
  const working = workingIds(live);
  const change = (action: "first" | "skip" | "discard", pack: QueuePack) => () =>
    act(async () => {
      await changePack(action, pack.id);
      await onChanged();
    });
  const of = (phase: Shown) => packs.filter((pack) => shownPhase(pack, working) === phase);
  const next = of("waiting");
  const retry = of("retry");
  const leftOut = of("left-out");
  const unsupported = of("unsupported");
  const byReason = [
    ...retry.reduce((groups, pack) => {
      const reason = reasonOf(pack.error ?? "");
      return groups.set(reason, (groups.get(reason) ?? 0) + 1);
    }, new Map<string, number>()),
  ].sort(([, a], [, b]) => b - a);
  const busy = [...(live?.editors ?? []), ...(live?.catalog ?? [])].filter((pack) => pack.id);

  return (
    <div className="flex flex-col gap-6 pb-1">
      {busy.length > 0 && (
        <Section id="queue-working" title={`Working (${busy.length})`}>
          <ul className="flex flex-col">
            {busy.map((pack) => (
              <li key={pack.id} className="flex items-center gap-3 border-b py-2 last:border-b-0">
                <Clipped text={pack.title ?? ""} className="min-w-0 flex-1" />
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {[pack.step, pack.detail, pack.since && elapsed(now - pack.since)]
                    .filter(Boolean)
                    .join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section id="queue-waiting" title={`Up next (${next.length})`}>
        {next.length ? (
          <ol className="flex flex-col">
            {next.map((pack, i) => (
              <PackRow
                key={pack.id}
                pack={pack}
                note={pack.phase === "interrupted" ? `Interrupted, ${resumes(pack)}` : "Waiting"}
              >
                {i > 0 && (
                  <Button size="sm" variant="ghost" onClick={() => void change("first", pack)()}>
                    Do next
                  </Button>
                )}
                {pack.kept && <DeleteDownload onDelete={change("discard", pack)} />}
                <Button size="sm" variant="ghost" onClick={() => void change("skip", pack)()}>
                  Leave out
                </Button>
              </PackRow>
            ))}
          </ol>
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
              <PackRow
                key={pack.id}
                pack={pack}
                failed
                note={`${reasonOf(pack.error ?? "")}, ${resumes(pack)}`}
              >
                <Button size="sm" variant="ghost" onClick={() => void change("first", pack)()}>
                  Retry now
                </Button>
                {pack.kept && <DeleteDownload onDelete={change("discard", pack)} />}
                <Button size="sm" variant="ghost" onClick={() => void change("skip", pack)()}>
                  Leave out
                </Button>
              </PackRow>
            ))}
          </ul>
        </Section>
      )}
      {leftOut.length > 0 && (
        <Section id="queue-left-out" title={`Left out (${leftOut.length})`}>
          <ul className="flex flex-col">
            {leftOut.map((pack) => (
              <PackRow key={pack.id} pack={pack} note={leftOutWhy(pack)}>
                <Button size="sm" variant="ghost" onClick={() => void change("first", pack)()}>
                  Try again
                </Button>
                {pack.kept && <DeleteDownload onDelete={change("discard", pack)} />}
              </PackRow>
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
                <PackRow key={pack.id} pack={pack} note={pack.error ?? ""}>
                  <Button
                    size="sm"
                    variant="ghost"
                    render={<a href={pack.fabUrl} target="_blank" rel="noreferrer" />}
                    nativeButton={false}
                  >
                    Open on Fab
                  </Button>
                </PackRow>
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
