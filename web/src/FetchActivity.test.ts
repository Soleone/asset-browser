import { expect, test } from "vite-plus/test";
import type { FetchJob } from "@/api";
import { downloadLabel, elapsed, fetchSummary, phaseLabel } from "@/FetchActivity";

test("browse.adding: phase text distinguishes downloading, copying and rescan", () => {
  expect(phaseLabel({ name: "downloading", startedAt: 0 })).toBe("Downloading with Fab");
  expect(phaseLabel({ name: "dependencies", startedAt: 0 })).toBe("Reading dependencies");
  expect(phaseLabel({ name: "exporting", startedAt: 0 })).toBe("Exporting with legacy worker");
  expect(phaseLabel({ name: "copying", startedAt: 0, files: 9 })).toBe("Copying 9 files");
  expect(phaseLabel({ name: "rescanning", startedAt: 0 })).toBe("Rescanning the project editor");
  expect(elapsed(5000, 70_500)).toBe("1m 5s");
  expect(downloadLabel({ name: "downloading", startedAt: 0 })).toBeUndefined();
  expect(
    downloadLabel({
      name: "downloading",
      startedAt: 0,
      bytes: 6e8,
      totalBytes: 4e9,
      bytesPerSecond: 5e6,
    }),
  ).toBe("600 MB added to Fab cache · 4 GB estimated download · 5 MB/s");
});

test("browse.adding: the summary keeps copy success distinct from a rescan warning", () => {
  const job: FetchJob = {
    id: "test",
    source: "cli",
    project: "TestGame",
    assets: 1,
    picked: ["SM_Candle"],
    packs: ["Medieval Dinnerware"],
    state: "done",
    phases: [],
    progress: [],
    result: {
      copied: [{ pack: "dinnerware", files: 9, kept: null }],
      warning: "Restart the editor",
    },
  };
  expect(fetchSummary(job)).toBe("Added to TestGame: 9 files copied (rescan warning)");
  expect(fetchSummary({ ...job, state: "stopped" })).toBe("Stopped adding to TestGame");
  job.result = { imported: [{ to: "/Game/Goblin", nanite: false }], warning: "Time zero pose" };
  expect(fetchSummary(job)).toBe("Added to TestGame: 1 asset imported (warning)");
});
