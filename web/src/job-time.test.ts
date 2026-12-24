import { expect, test } from "vite-plus/test";
import type { JobStep } from "@/api";
import { jobTime, roughly, thisTurn, timeLeft, timeTaken, waitText } from "@/job-time";

const load = { id: "load flux3", loads: "flux3", usual: 125 };
const first = { id: "image 1", usual: 45 };
const second = { id: "image 2", usual: 45 };
const at = (seconds: number, steps: JobStep[]) => jobTime(steps, 1000 + seconds * 1000);
const loading = [{ ...load, startedAt: 1000 }, first, second];

test("generate.countdown: what is left counts down in tens, then in seconds with two digits", () => {
  expect(timeLeft(at(0, loading))).toBe("3m 40s left");
  expect(timeLeft(at(60, loading))).toBe("2m 40s left");
  expect(roughly(121)).toBe("2m 10s");
  expect(roughly(61)).toBe("1m 10s");
  expect(roughly(59.2)).toBe("1m 00s");
  expect(roughly(8.2)).toBe("9s");
  expect(roughly(0)).toBe("1s");
});

test("generate.countdown: a late step counts up until the next one begins", () => {
  expect(timeLeft(at(180, loading))).toBe("55s over");
  expect(at(180, loading).farOver).toBeUndefined();
  expect(at(275, loading).farOver).toBe(125);
  const drawing = [
    { ...load, startedAt: 1000, endedAt: 231_000 },
    { ...first, startedAt: 231_000 },
    second,
  ];
  expect(timeLeft(at(230, drawing))).toBe("1m 30s left");
});

test("generate.countdown: a step that never ran before makes no estimate", () => {
  expect(timeLeft(at(10, [{ ...load, startedAt: 1000 }, { id: "image 1" }]))).toBeUndefined();
  expect(timeLeft(at(10, []))).toBeUndefined();
});

test("generate.countdown: waiting jobs say when they start, finished ones what they took", () => {
  expect(waitText(at(60, loading), { ahead: 0, takes: 68 })).toBe(
    "Starts in about 2m 40s, takes 1m 10s",
  );
  expect(waitText(at(180, loading), { ahead: 10, takes: 68 })).toBe(
    "Starts in 1m 40s or more, takes 1m 10s",
  );
  expect(waitText(at(0, []), { ahead: 0, takes: 68 })).toBe("Takes about 1m 10s");
  expect(waitText(at(0, []), { ahead: 0 })).toBeUndefined();
  // Waiting for other jobs between two steps doesn't count.
  const done = (seconds: number) => [
    { ...first, startedAt: 1000, endedAt: 46_000 },
    { ...second, startedAt: 200_000, endedAt: 200_000 + seconds * 1000 },
    { id: "save" },
  ];
  expect(timeTaken(done(45))).toBe("took 1m 30s");
  expect(timeTaken(done(95))).toBe("took 2m 20s, usually 1m 30s");
});

test("generate.countdown: a job that waits between its steps stands still, and others can go before its next one", () => {
  const steps = [
    { ...first, turn: "image", startedAt: 1000, endedAt: 46_000 },
    { id: "cutout", turn: "cutout", usual: 10 },
    { id: "mesh", turn: "mesh", usual: 80 },
  ];
  expect(timeLeft(at(60, steps))).toBe("1m 30s to go");
  expect(timeLeft(at(300, steps))).toBe("1m 30s to go");
  expect(waitText(undefined, { ahead: 30, takes: 90, startedAt: 1000 })).toBe(
    "Goes on in about 30s, takes 1m 30s",
  );
  const drawing = [{ ...steps[0]!, endedAt: undefined }, ...steps.slice(1)];
  expect(thisTurn(drawing).map(({ id }) => id)).toEqual(["image 1"]);
});
