import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  archiveStorage,
  backupStorage,
  changeModel,
  cleanStorage,
  compactStorage,
  loadStorage,
} from "@/api";
import { formatBytes } from "@/StoragePanel";

afterEach(() => vi.unstubAllGlobals());

function mockApi(reply: object) {
  const spy = vi.fn(async () => ({ ok: true, json: async () => reply }));
  vi.stubGlobal("fetch", spy);
  return spy;
}

test("storage.overview: loads the four-tier breakdown and formats sizes cleanly", async () => {
  const spy = mockApi({ totalBytes: 5_400_000_000, drives: [] });
  await loadStorage(true);
  expect(spy).toHaveBeenCalledWith("/api/storage?refresh=1", expect.any(Object));
  expect(formatBytes(450_000)).toBe("450 KB");
  expect(formatBytes(77_900_000)).toBe("77.9 MB");
  expect(formatBytes(7_800_000_000)).toBe("7.8 GB");
  expect(formatBytes(125_800_000_000)).toBe("126 GB");
});

test("storage.clean: sends target and dryRun to the clean endpoint", async () => {
  const spy = mockApi({ dryRun: false, count: 3, freedBytes: 64_000_000_000 });
  const result = await cleanStorage("scratch", false);
  expect(result.freedBytes).toBe(64_000_000_000);
  expect(spy).toHaveBeenCalledWith(
    "/api/storage/clean",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ target: "scratch", dryRun: false }),
    }),
  );
});

test("storage.compact: sends lossless optimization target to compact endpoint", async () => {
  const spy = mockApi({ dryRun: false, savedBytes: 3_500_000_000 });
  const result = await compactStorage("masters", false);
  expect(result.savedBytes).toBe(3_500_000_000);
  expect(spy).toHaveBeenCalledWith(
    "/api/storage/compact",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ target: "masters", dryRun: false }),
    }),
  );
});

test("storage.backup: invokes backup and cold archive endpoints with chosen tier and target", async () => {
  const backupSpy = mockApi({ target: "D:\\backup\\supplydrop", verified: true });
  await backupStorage("D:\\backup\\supplydrop", "with-masters");
  expect(backupSpy).toHaveBeenCalledWith(
    "/api/storage/backup",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ targetDir: "D:\\backup\\supplydrop", tier: "with-masters" }),
    }),
  );

  const archiveSpy = mockApi({ dryRun: false, count: 2, freedBytes: 500_000_000 });
  await archiveStorage("saved-drafts", "D:\\backup\\supplydrop\\archive", false);
  expect(archiveSpy).toHaveBeenCalledWith(
    "/api/storage/archive",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        target: "saved-drafts",
        archiveDir: "D:\\backup\\supplydrop\\archive",
        dryRun: false,
      }),
    }),
  );
});

test("models.uninstall: posts uninstall action for a local model", async () => {
  const spy = mockApi({ models: { image: [], mesh: [], motion: [] } });
  await changeModel("uninstall", "hidream");
  expect(spy).toHaveBeenCalledWith(
    "/api/models",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ action: "uninstall", id: "hidream" }),
    }),
  );
});
