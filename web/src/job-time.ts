import type { JobStep } from "@/api";
import { elapsed } from "@/FetchActivity";

export const duration = (seconds: number) => elapsed(0, seconds * 1000);

/** An estimate isn't exact to the second, so it moves in tens until the last minute. */
export const roughly = (seconds: number) =>
  duration(seconds > 60 ? Math.ceil(seconds / 10) * 10 : Math.max(1, Math.ceil(seconds)));

/** How long steps usually take together, or nothing when one of them never ran before. */
export const usualTotal = (steps: JobStep[] = []) =>
  steps.length && steps.every(({ usual }) => usual !== undefined)
    ? steps.reduce((sum, { usual }) => sum + usual!, 0)
    : undefined;

/** Where a running job stands, in seconds. left is unknown when a step still ahead never ran before. */
export function jobTime(steps: JobStep[] = [], now: number) {
  const last = steps.findLastIndex(({ startedAt }) => startedAt);
  const at = steps[last]?.endedAt ? last + 1 : last;
  const { startedAt = now, usual } = steps[at] ?? {};
  const spent = Math.max(0, (now - startedAt) / 1000);
  const total = usualTotal(steps.slice(Math.max(at, 0)));
  return {
    /** Nothing runs right now, so nothing counts down. */
    idle: !steps[at]?.startedAt,
    left: total === undefined ? undefined : total - Math.min(spent, usual ?? 0),
    over: usual === undefined ? 0 : Math.max(0, Math.floor(spent - usual)),
    /** What the current step usually takes, once it took twice as long. */
    farOver: usual !== undefined && spent > usual * 2 ? usual : undefined,
  };
}

export function timeLeft({ idle, left, over }: ReturnType<typeof jobTime>) {
  if (over) return `${duration(over)} over`;
  return left ? `${roughly(left)} ${idle ? "to go" : "left"}` : undefined;
}

/** What a job does before others can go between. */
export function thisTurn(steps: JobStep[] = []) {
  const at = steps.findLastIndex(({ startedAt }) => startedAt);
  const end = steps.findIndex(({ turn }, i) => i > at && turn !== steps[at]?.turn);
  return end < 0 ? steps : steps.slice(0, end);
}

/** How long a finished job took without waiting for others, and what is usual when that was well off. */
export function timeTaken(steps: JobStep[]) {
  const done = steps.filter(({ endedAt }) => endedAt);
  const took = done.reduce(
    (sum, { startedAt, endedAt }) => sum + (endedAt! - startedAt!) / 1000,
    0,
  );
  const usual = usualTotal(done);
  const off = usual !== undefined && Math.abs(took - usual) > usual / 4;
  return `took ${duration(took)}${off ? `, usually ${duration(usual)}` : ""}`;
}

/** When a waiting job starts or goes on and how long it takes, as far as that is known. */
export function waitText(
  running: ReturnType<typeof jobTime> | undefined,
  { ahead, takes, startedAt }: { ahead?: number; takes?: number; startedAt?: number },
) {
  const left = running ? running.left : 0;
  const starts = left === undefined || ahead === undefined ? undefined : roughly(left + ahead);
  const time = takes === undefined ? undefined : roughly(takes);
  if (!starts) return time && `Takes about ${time}`;
  return `${startedAt ? "Goes on" : "Starts"} in ${running?.over ? `${starts} or more` : `about ${starts}`}${time ? `, takes ${time}` : ""}`;
}
