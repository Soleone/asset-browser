import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { type ReplayRun, createReplay } from "./replay";

const run = (id: string, made = false): ReplayRun => ({
  id,
  kind: "prop",
  prompt: `a ${id}`,
  style: "Weathered",
  made,
  saved: { pack: "generated/Kit", path: `${id}.glb` },
  takes: {
    image: [{ id: "one" }, { id: "two" }],
    cutout: [{ id: "cut", from: "two" }],
    mesh: [{ id: "raw", from: "cut" }],
    finish: [{ id, from: "raw", triangles: 10_000 }],
  },
});

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("showcase.replay: a run plays back a step at a time and ends in its pack", () => {
  const { snapshot, act } = createReplay([run("chest"), run("well", true)]);
  expect(snapshot().drafts.map(({ id, saved }) => [id, saved.length])).toEqual([["well", 1]]);

  act({ action: "new", id: "chest" });
  const chest = () => snapshot().drafts.find(({ id }) => id === "chest")!;
  for (const step of ["image", "cutout", "mesh", "finish"] as const) {
    expect(snapshot().jobs.map((job) => job.step)).toEqual([step]);
    expect([chest().takes[step], chest().saved]).toEqual([[], []]);
    vi.advanceTimersByTime(5000);
    expect(snapshot().jobs).toEqual([]);
    expect(chest().takes[step].length).toBeGreaterThan(0);
    if (step !== "finish") act({ action: "run", id: "chest" });
  }
  expect(chest().saved).toEqual([{ pack: "generated/Kit", path: "chest.glb", take: "chest" }]);
});

test("showcase.replay: any picture can be picked, and nothing else changes a run", () => {
  const { snapshot, act } = createReplay([run("chest")]);
  act({ action: "new", id: "chest" });
  vi.advanceTimersByTime(5000);
  expect(snapshot().drafts[0].pick.image).toBe("two");
  act({ action: "pick", id: "chest", take: "one" });
  expect(snapshot().drafts[0].pick.image).toBe("one");
  expect(() => act({ action: "delete", id: "chest" })).toThrow("Unavailable in the demo");
});
