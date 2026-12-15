import { expect, test } from "vite-plus/test";
import type { MeshJob } from "@/api";
import { usualTime } from "@/mesh-jobs";

const job = (minutes: number, change: Partial<MeshJob> = {}): MeshJob => ({
  id: String(minutes),
  kind: "prop",
  quality: "standard",
  prompt: "An urn",
  pack: "Props",
  state: "done",
  progress: "",
  results: [],
  startedAt: 1000,
  endedAt: 1000 + minutes * 60_000,
  ...change,
});

test("generate.time: the estimate is the middle time of finished builds of the same kind and quality", () => {
  const jobs = [
    job(9),
    job(2),
    job(3),
    job(60, { state: "failed" }),
    job(60, { kind: "character" }),
    job(60, { quality: "draft" }),
    job(60, { pack: undefined }),
  ];
  expect(usualTime(jobs, { kind: "prop", quality: "standard" })).toBe(3 * 60_000);
  expect(usualTime([], { kind: "prop", quality: "standard" })).toBeUndefined();
});
