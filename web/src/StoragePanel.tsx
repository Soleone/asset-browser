import { useCallback, useEffect, useState } from "react";
import {
  type BackupTier,
  type StorageCleanTarget,
  type StorageCompactTarget,
  type StorageSummary,
  archiveStorage,
  backupStorage,
  cleanStorage,
  compactStorage,
  loadStorage,
} from "@/api";
import { Button } from "@/components/ui/button";
import { FolderButton, Looking, SettingList, SettingRow, SetupProblem } from "@/SettingRows";

export function formatBytes(bytes: number): string {
  if (bytes < 1e6) return `${Math.round(bytes / 1e3)} KB`;
  if (bytes < 1e9) return `${(bytes / 1e6).toFixed(bytes < 1e8 ? 1 : 0)} MB`;
  return `${(bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0)} GB`;
}

const backupTierLabels: { id: BackupTier; label: string; note: string }[] = [
  { id: "with-masters", label: "Library + masters", note: "Catalog, generated packs and masters" },
  { id: "essential", label: "Essential only", note: "Catalog and saved generated packs" },
  { id: "full-generated", label: "Everything generated", note: "Also includes draft history" },
];

export function StoragePanel() {
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [backupTier, setBackupTier] = useState<BackupTier>("with-masters");

  const refresh = useCallback(async (force = false) => {
    setLoading(true);
    setError("");
    try {
      setSummary(await loadStorage(force));
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadStorage(false).then(
      (data) => {
        if (!cancelled) {
          setSummary(data);
          setLoading(false);
        }
      },
      (problem: Error) => {
        if (!cancelled) {
          setError(problem.message);
          setLoading(false);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  async function runAction(label: string, action: () => Promise<string>) {
    setBusy(label);
    setError("");
    setNotice("");
    try {
      setNotice(await action());
      setSummary(await loadStorage(true));
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const runClean = (target: StorageCleanTarget, label: string) =>
    void runAction(label, async () => {
      const res = await cleanStorage(target, false);
      return `Freed ${formatBytes(res.freedBytes)} from ${label}.`;
    });

  const runCompact = (target: StorageCompactTarget, label: string) =>
    void runAction(label, async () => {
      const res = await compactStorage(target, false);
      const saved = res.savedBytes ?? res.freedBytes ?? 0;
      return `Saved ${formatBytes(saved)} from ${label}.`;
    });

  const runBackup = (targetDir: string) =>
    void runAction("backup", async () => {
      const res = await backupStorage(targetDir, backupTier);
      return `Backed up to ${res.target} (${res.copiedFiles} copied, ${res.skippedFiles} unchanged, verified).`;
    });

  const runArchive = (target: "saved-drafts" | "old-masters", archiveDir: string) =>
    void runAction(target, async () => {
      const res = await archiveStorage(target, archiveDir, false);
      return `Archived ${res.count} items to ${res.archiveDir} and freed ${formatBytes(res.freedBytes ?? 0)}.`;
    });

  if (loading && !summary) return <Looking>Scanning Supplydrop storage…</Looking>;

  if (!summary) {
    return (
      <div className="flex flex-col gap-3">
        <SetupProblem>{error}</SetupProblem>
        <div>
          <Button variant="outline" size="sm" onClick={() => void refresh(true)}>
            Try again
          </Button>
        </div>
      </div>
    );
  }

  const { library, caches, models, temp } = summary.tiers;
  const disabled = Boolean(busy) || loading;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/50 px-4 py-3 text-sm">
        <div className="flex flex-col gap-1">
          <p className="font-medium tabular-nums">
            {formatBytes(summary.totalBytes)} used across Supplydrop
          </p>
          <p className="text-muted-foreground tabular-nums">
            {summary.drives
              .map((drive) => `${drive.path} ${formatBytes(drive.freeBytes)} free`)
              .join(" · ")}
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => void refresh(true)}>
          {loading ? "Scanning…" : "Refresh"}
        </Button>
      </div>

      <SetupProblem>{error}</SetupProblem>
      {busy && <Looking>Working on {busy}…</Looking>}
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}

      {summary.safeReclaimableBytes > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm">
          <div className="flex flex-col gap-0.5">
            <p className="font-medium tabular-nums">
              {formatBytes(summary.safeReclaimableBytes)} can be cleared safely
            </p>
            <p className="text-muted-foreground">
              Leaked temp folders, orphaned previews, shader cache, wheel cache and unused model
              duplicates. Generated assets are never touched.
            </p>
          </div>
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => runClean("all", "reclaimable caches and temp data")}
          >
            Clean safe items
          </Button>
        </div>
      )}

      <section className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="font-semibold">Your library</h2>
          <span className="text-sm text-muted-foreground tabular-nums">
            {formatBytes(library.bytes)}
          </span>
        </div>
        <p className="text-sm text-muted-foreground">
          Irreplaceable data. Automatic cleanups never delete anything here.
        </p>
        <SettingList>
          <SettingRow
            title="Backup library"
            action={
              <FolderButton
                label="Back up to…"
                name="Backup folder"
                disabled={disabled}
                onPick={runBackup}
              />
            }
          >
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {backupTierLabels.map((option) => (
                <Button
                  key={option.id}
                  type="button"
                  size="sm"
                  variant={backupTier === option.id ? "default" : "outline"}
                  disabled={disabled}
                  onClick={() => setBackupTier(option.id)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
            <p className="pt-1">
              {backupTierLabels.find((option) => option.id === backupTier)?.note}. Uses an online
              SQLite snapshot and skips unchanged files.
            </p>
          </SettingRow>
          <SettingRow
            title={`Catalog database · ${formatBytes(library.catalog.bytes)}`}
            action={
              library.catalog.freelistBytes > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => runCompact("db", "catalog database")}
                >
                  Compact ({formatBytes(library.catalog.freelistBytes)})
                </Button>
              )
            }
          >
            {library.catalog.path}
          </SettingRow>
          <SettingRow title={`Saved generated packs · ${formatBytes(library.generated.bytes)}`}>
            {library.generated.files} files in {library.generated.path}
          </SettingRow>
          <SettingRow
            title={`Mesh masters · ${formatBytes(library.masters.bytes)}`}
            action={
              <div className="flex flex-wrap gap-2">
                {library.masters.uncompressedCount > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() => runCompact("masters", "mesh masters")}
                  >
                    Compress ({library.masters.uncompressedCount}, ~
                    {formatBytes(library.masters.estimatedSavingsBytes)})
                  </Button>
                )}
                {library.masters.count > 0 && (
                  <FolderButton
                    label="Archive to…"
                    name="Archive masters folder"
                    disabled={disabled}
                    onPick={(folder) => runArchive("old-masters", folder)}
                  />
                )}
              </div>
            }
          >
            {library.masters.count} retained re-export sources. Compression is lossless; archiving
            copies and verifies before freeing live space.
          </SettingRow>
          <SettingRow
            title={`Draft history · ${formatBytes(library.drafts.bytes)}`}
            action={
              library.drafts.savedCount > 0 && (
                <FolderButton
                  label="Archive saved…"
                  name="Archive saved drafts folder"
                  disabled={disabled}
                  onPick={(folder) => runArchive("saved-drafts", folder)}
                />
              )
            }
          >
            {library.drafts.savedCount} already saved ({formatBytes(library.drafts.savedBytes)}),{" "}
            {library.drafts.inProgressCount} in progress. Only saved drafts are archived.
          </SettingRow>
        </SettingList>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="font-semibold">Caches and previews</h2>
          <span className="text-sm text-muted-foreground tabular-nums">
            {formatBytes(caches.bytes)}
          </span>
        </div>
        <SettingList>
          <SettingRow
            title={`Previews and thumbnails · ${formatBytes(caches.previews.bytes)}`}
            action={
              <div className="flex flex-wrap gap-2">
                {caches.previews.pngCount > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() => runCompact("previews", "PNG thumbnails")}
                  >
                    Convert {caches.previews.pngCount} PNGs (~
                    {formatBytes(caches.previews.estimatedPngSavingsBytes)})
                  </Button>
                )}
                {caches.previews.orphanCount > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() => runClean("orphans", "orphaned previews")}
                  >
                    Clean {caches.previews.orphanCount} orphans (
                    {formatBytes(caches.previews.orphanBytes)})
                  </Button>
                )}
              </div>
            }
          >
            {caches.previews.files} files. Converting PNG thumbnails to WebP keeps existing vision
            labels intact.
          </SettingRow>
          {caches.fabPacks.path && (
            <SettingRow title={`Fab packs cache · ${formatBytes(caches.fabPacks.bytes)}`}>
              {caches.fabPacks.path}. Manage kept copies in Pack Manager.
            </SettingRow>
          )}
        </SettingList>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="font-semibold">AI models</h2>
          <span className="text-sm text-muted-foreground tabular-nums">
            {formatBytes(models.bytes)}
          </span>
        </div>
        <SettingList>
          {models.meshModels.path && (
            <SettingRow
              title={`Generation models · ${formatBytes(models.meshModels.bytes)}`}
              action={
                models.meshModels.uvCacheBytes > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() => runClean("uv-cache", "Python wheel cache")}
                  >
                    Clear uv cache ({formatBytes(models.meshModels.uvCacheBytes)})
                  </Button>
                )
              }
            >
              {models.meshModels.path}. Install, move or uninstall individual models in Generation.
            </SettingRow>
          )}
          {models.audioModels.path && (
            <SettingRow
              title={`Audio models · ${formatBytes(models.audioModels.bytes)}`}
              action={
                models.audioModels.unusedHfCount > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() => runClean("unused-hf", "unused Hugging Face caches")}
                  >
                    Remove {models.audioModels.unusedHfCount} unused (
                    {formatBytes(models.audioModels.unusedHfBytes)})
                  </Button>
                )
              }
            >
              {models.audioModels.path}
            </SettingRow>
          )}
        </SettingList>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="font-semibold">Temp and undo</h2>
          <span className="text-sm text-muted-foreground tabular-nums">
            {formatBytes(temp.bytes)}
          </span>
        </div>
        <SettingList>
          {temp.scratch.path && (
            <SettingRow
              title={`Unreal work · ${formatBytes(temp.scratch.bytes)}`}
              action={
                temp.scratch.leakCount > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() => runClean("scratch", "leaked scratch workspaces")}
                  >
                    Clean {temp.scratch.leakCount} stale ({formatBytes(temp.scratch.leakBytes)})
                  </Button>
                )
              }
            >
              Active work ({formatBytes(temp.scratch.activeBytes)}) and fetch-cache stay untouched.
            </SettingRow>
          )}
          {temp.metahumanDdc.bytes > 0 && (
            <SettingRow
              title={`MetaHuman shader cache · ${formatBytes(temp.metahumanDdc.bytes)}`}
              action={
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => runClean("ddc", "MetaHuman shader cache")}
                >
                  Clear cache
                </Button>
              }
            >
              Unreal rebuilds shaders on the next MetaHuman preview.
            </SettingRow>
          )}
          {temp.projectUndo.bytes > 0 && (
            <SettingRow
              title={`Project undo backups · ${formatBytes(temp.projectUndo.bytes)}`}
              action={
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => runClean("project-undo", "project undo backups")}
                >
                  Clear undo backups
                </Button>
              }
            >
              {temp.projectUndo.projects
                .map((item) => `${item.project} (${formatBytes(item.bytes)})`)
                .join(", ")}
            </SettingRow>
          )}
        </SettingList>
      </section>
    </div>
  );
}
