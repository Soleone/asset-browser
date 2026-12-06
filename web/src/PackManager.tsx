import { ArrowRight, Download, Eye, EyeOff, Folder, Pin, Star } from "lucide-react";
import { useEffect, useState } from "react";
import {
  loadPackInventory,
  openPackFolder,
  planPackDownload,
  removeKeptCopy,
  startPackDownload,
  type Catalog,
  type PackInventory,
  type PackPreference,
  type PackScope,
} from "@/api";
import { Clipped } from "@/Tip";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AnchoredDialogContent } from "@/components/variants/dialog";

export const packScopeLabels: Record<PackScope, string> = {
  all: "All packs",
  favorites: "Favorites",
  downloaded: "Downloaded",
  pinned: "Pinned",
  hidden: "Hidden",
};

export function packInScope(catalog: Catalog, pack: string, scope: string) {
  const prefs = catalog.packPreferences?.[pack];
  if (scope === "hidden") return !!prefs?.hidden;
  if (scope === "including-hidden") return true;
  if (prefs?.hidden) return false;
  if (scope === "favorites") return !!prefs?.favorite;
  if (scope === "pinned") return !!prefs?.keep;
  if (scope === "downloaded") return catalog.downloadedPacks?.includes(pack) ?? false;
  return true;
}

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
function size(bytes: number) {
  if (!bytes) return "0 B";
  for (const [divisor, unit] of [
    [1e12, "TB"],
    [1e9, "GB"],
    [1e6, "MB"],
    [1e3, "KB"],
  ] as const) {
    if (bytes >= divisor) return `${number.format(bytes / divisor)} ${unit}`;
  }
  return `${number.format(bytes)} B`;
}

function StorageTotals({ totals }: Pick<PackInventory, "totals">) {
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
      {[
        ["Original downloads", totals.downloadBytes, totals.downloadMeasured],
        ["Kept for fetch", totals.retainedBytes, totals.retainedMeasured],
        ["Asset Browser data", totals.extractedBytes, totals.extractedMeasured],
      ].map(([label, bytes, measured]) => (
        <div key={label} className="flex items-baseline gap-2">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium tabular-nums">
            {measured || bytes ? size(Number(bytes)) : "Not measured"}
            {measured !== totals.packs && (
              <span className="ml-1 font-normal text-muted-foreground">
                ({measured}/{totals.packs} complete)
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function PackManager({
  catalog,
  open,
  onOpenChange,
  onChange,
  onStorageChange,
  onDownload,
  onBrowse,
}: {
  catalog: Catalog;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (id: string, key: keyof PackPreference, value: boolean) => Promise<void>;
  onStorageChange: () => void;
  onDownload: () => void;
  onBrowse: (scope: PackScope, pack: string) => void;
}) {
  const [view, setView] = useState<PackScope>("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState<string>();
  const [download, setDownload] = useState<Awaited<ReturnType<typeof planPackDownload>>>();
  const [keep, setKeep] = useState(true);
  const [storageRevision, setStorageRevision] = useState(0);
  const [inspection, setInspection] = useState<{
    key: string;
    data?: PackInventory;
    error?: string;
  }>();
  const term = query.trim();
  const scopeKey = JSON.stringify([view, term, catalog.packPreferences, storageRevision]);
  const inventory = inspection?.key === scopeKey ? inspection.data : undefined;
  const error = inspection?.key === scopeKey ? inspection.error : undefined;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void loadPackInventory(view, term, controller.signal).then(
        (data) => {
          if (!controller.signal.aborted) setInspection({ key: scopeKey, data });
        },
        (failure: unknown) => {
          if (!controller.signal.aborted)
            setInspection({ key: scopeKey, error: (failure as Error).message });
        },
      );
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, view, term, scopeKey]);

  const visible =
    inventory?.packs ??
    catalog.packs.filter(
      ({ pack, title }) =>
        packInScope(catalog, pack, view) && title.toLowerCase().includes(term.toLowerCase()),
    );
  const active = visible.find(({ pack }) => pack === selected) ?? visible[0];
  const state = active && catalog.packPreferences?.[active.pack];
  const disk = active && inventory?.packs.find(({ pack }) => pack === active.pack);
  const change = async (key: keyof PackPreference, value: boolean) => {
    if (!active) return;
    setPending(true);
    setNotice("");
    try {
      await onChange(active.pack, key, value);
      if (key === "hidden")
        setNotice(
          value ? "Pack hidden from search. You can undo this in Hidden." : "Pack unhidden.",
        );
    } catch (failure) {
      setNotice((failure as Error).message);
    } finally {
      setPending(false);
    }
  };
  const remove = async (pack: string) => {
    setPending(true);
    setNotice("");
    try {
      const { freedBytes, pinned } = await removeKeptCopy(pack);
      setConfirmRemoval(undefined);
      setStorageRevision((revision) => revision + 1);
      onStorageChange();
      setNotice(
        `Kept copy removed (${size(freedBytes)}).${pinned ? " Still pinned; it will be kept again after the next fetch." : ""}`,
      );
    } catch (failure) {
      setNotice((failure as Error).message);
    } finally {
      setPending(false);
    }
  };
  const prepareDownload = async (pack: string) => {
    setPending(true);
    setNotice("");
    try {
      setDownload(await planPackDownload(pack));
      setKeep(true);
    } catch (failure) {
      setNotice((failure as Error).message);
    } finally {
      setPending(false);
    }
  };
  const queueDownload = async (pack: string) => {
    setPending(true);
    setNotice("");
    try {
      await startPackDownload(pack, keep);
      setDownload(undefined);
      setInspection(undefined);
      onDownload();
    } catch (failure) {
      setNotice((failure as Error).message);
    } finally {
      setPending(false);
    }
  };
  const reveal = async (kind: "download" | "retained" | "extracted", path: string) => {
    if (!active) return;
    try {
      if (inventory?.canOpenFolders) await openPackFolder(active.pack, kind);
      else {
        await navigator.clipboard.writeText(path);
        setNotice("Folder path copied.");
      }
    } catch (failure) {
      setNotice((failure as Error).message);
    }
  };
  const folderAction = inventory?.canOpenFolders ? "Open folder" : "Copy folder path";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setInspection(undefined);
          setConfirmRemoval(undefined);
          setDownload(undefined);
          setNotice("");
        }
        onOpenChange(next);
      }}
    >
      <AnchoredDialogContent className="sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>Manage packs</DialogTitle>
          <DialogDescription>
            Downloaded includes files in the Fab cache or kept for fetch. A pin keeps staged files
            past the 24-hour idle limit.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Pack views">
          {(Object.keys(packScopeLabels) as PackScope[]).map((scope) => (
            <Button
              key={scope}
              size="sm"
              variant={view === scope ? "secondary" : "ghost"}
              aria-pressed={view === scope}
              onClick={() => {
                setView(scope);
                setConfirmRemoval(undefined);
                setNotice("");
              }}
            >
              {packScopeLabels[scope]}
            </Button>
          ))}
        </div>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div className="min-w-0 space-y-2 lg:col-span-3">
            <Input
              type="search"
              aria-label="Find a pack"
              placeholder="Find a pack…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setConfirmRemoval(undefined);
              }}
            />
            <section
              aria-label="Storage totals for this list"
              className="space-y-2 rounded-lg border px-3 py-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-medium">
                  List totals · {number.format(visible.length)}{" "}
                  {visible.length === 1 ? "pack" : "packs"}
                </h3>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!visible.length}
                  onClick={() =>
                    onBrowse(view, term ? visible.map(({ pack }) => pack).join(",") : "")
                  }
                >
                  Search these packs <ArrowRight data-icon="inline-end" />
                </Button>
              </div>
              {inventory && visible.length > 0 ? (
                <StorageTotals totals={inventory.totals} />
              ) : (
                <p className="text-xs text-muted-foreground">
                  {error ?? (inventory ? "Nothing to total." : "Measuring storage…")}
                </p>
              )}
            </section>
            <ul
              aria-label="Catalog packs"
              className="max-h-44 space-y-1 overflow-y-auto overscroll-contain sm:max-h-80"
            >
              {visible.map(({ pack, title, assets }) => {
                const prefs = catalog.packPreferences?.[pack];
                return (
                  <li key={pack}>
                    <Button
                      variant={active?.pack === pack ? "secondary" : "ghost"}
                      className="h-9 w-full justify-start text-left"
                      title={title}
                      aria-current={active?.pack === pack ? "true" : undefined}
                      onClick={() => {
                        setSelected(pack);
                        setConfirmRemoval(undefined);
                        setNotice("");
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                      <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
                        {number.format(assets)} <span className="sr-only">assets</span>
                      </span>
                      {prefs?.favorite && <Star aria-hidden="true" />}
                      {prefs?.keep && <Pin aria-hidden="true" />}
                      {catalog.downloadedPacks?.includes(pack) && <Download aria-hidden="true" />}
                    </Button>
                  </li>
                );
              })}
            </ul>
            {!visible.length && (view !== "downloaded" || inventory || error) && (
              <p className="py-3 text-sm text-muted-foreground">No packs match this view.</p>
            )}
          </div>
          {active && (
            <section
              aria-label="Pack details"
              className="min-w-0 space-y-4 border-t pt-4 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-4 lg:col-span-2"
            >
              <div className="space-y-1">
                <h3 className="font-medium wrap-anywhere">{active.title}</h3>
                <p className="text-sm text-muted-foreground">
                  {number.format(active.assets)} catalog assets
                </p>
              </div>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Pack preferences">
                <Button
                  size="sm"
                  variant={state?.favorite ? "default" : "outline"}
                  aria-pressed={!!state?.favorite}
                  disabled={pending}
                  onClick={() => void change("favorite", !state?.favorite)}
                >
                  <Star data-icon="inline-start" /> Favorite
                </Button>
                <Button
                  size="sm"
                  variant={state?.keep ? "default" : "outline"}
                  aria-pressed={!!state?.keep}
                  disabled={pending}
                  onClick={() => void change("keep", !state?.keep)}
                >
                  <Pin data-icon="inline-start" /> Keep downloaded
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => void change("hidden", !state?.hidden)}
                >
                  {state?.hidden ? (
                    <Eye data-icon="inline-start" />
                  ) : (
                    <EyeOff data-icon="inline-start" />
                  )}
                  {state?.hidden ? "Unhide" : "Hide pack"}
                </Button>
              </div>
              <div className="space-y-2">
                <h4 className="text-sm font-medium">On disk</h4>
                {disk ? (
                  <dl className="divide-y text-sm">
                    <div className="space-y-2 py-2">
                      <div className="flex items-baseline justify-between gap-2">
                        <dt>Original download</dt>
                        <dd className="text-right text-muted-foreground">
                          {disk.download.status === "cached"
                            ? disk.download.bytes === null
                              ? "Cached · size unknown"
                              : size(disk.download.bytes)
                            : disk.download.status === "not-in-cache"
                              ? "Not in checked cache"
                              : "Unknown"}
                        </dd>
                      </div>
                      {disk.download.path && (
                        <div className="flex items-center gap-2">
                          <Clipped
                            text={disk.download.path}
                            className="min-w-0 flex-1 font-mono text-xs text-muted-foreground"
                          />
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => void reveal("download", disk.download.path!)}
                          >
                            <Folder data-icon="inline-start" />
                            {folderAction}
                          </Button>
                        </div>
                      )}
                    </div>
                    <div className="space-y-2 py-2">
                      <div className="flex items-baseline justify-between gap-2">
                        <dt>Kept for fetch</dt>
                        <dd className="text-right text-muted-foreground">
                          {disk.retained.bytes === null
                            ? "Unknown"
                            : disk.retained.path
                              ? `Ready to fetch · ${size(disk.retained.bytes)}`
                              : "Not kept"}
                        </dd>
                      </div>
                      {disk.retained.path && (
                        <div className="flex items-center gap-2">
                          <Clipped
                            text={disk.retained.path}
                            className="min-w-0 flex-1 font-mono text-xs text-muted-foreground"
                          />
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => void reveal("retained", disk.retained.path!)}
                          >
                            <Folder data-icon="inline-start" />
                            {folderAction}
                          </Button>
                        </div>
                      )}
                      {disk.retained.path &&
                        (confirmRemoval === active.pack ? (
                          <div className="space-y-2">
                            <p className="text-xs text-muted-foreground">
                              {disk.retained.bytes === null
                                ? "The size is unknown."
                                : `Frees about ${size(disk.retained.bytes)}.`}{" "}
                              Your catalog, projects, Fab cache and Launcher Vault stay unchanged.
                              {state?.keep && " This pack stays pinned."}
                            </p>
                            <div className="flex flex-wrap gap-2">
                              <Button
                                size="xs"
                                variant="destructive"
                                disabled={pending}
                                onClick={() => void remove(active.pack)}
                              >
                                Confirm removal
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={pending}
                                onClick={() => setConfirmRemoval(undefined)}
                              >
                                Cancel
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={pending}
                            onClick={() => setConfirmRemoval(active.pack)}
                          >
                            Remove kept copy
                          </Button>
                        ))}
                      {!disk.retained.path &&
                        disk.canDownload &&
                        (download?.pack === active.pack ? (
                          <div className="space-y-2">
                            <p className="text-xs text-muted-foreground">
                              {download.downloadBytes === null
                                ? "Download size unknown"
                                : `Estimated download: ${size(download.downloadBytes)}`}
                              {` · ${size(download.freeBytes)} free on destination drive`}
                            </p>
                            <p className="font-mono text-xs wrap-anywhere text-muted-foreground">
                              {download.destination}
                            </p>
                            <label className="flex items-center gap-2 text-xs">
                              <Checkbox
                                checked={keep}
                                onCheckedChange={setKeep}
                                disabled={pending}
                              />
                              Keep past the 24-hour idle limit
                            </label>
                            <div className="flex flex-wrap gap-2">
                              <Button
                                size="xs"
                                disabled={pending}
                                onClick={() => void queueDownload(active.pack)}
                              >
                                {keep ? "Download and keep" : "Download"}
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={pending}
                                onClick={() => setDownload(undefined)}
                              >
                                Cancel
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={pending}
                            onClick={() => void prepareDownload(active.pack)}
                          >
                            <Download data-icon="inline-start" /> Download for later
                          </Button>
                        ))}
                    </div>
                    <div className="space-y-2 py-2">
                      <div className="flex items-baseline justify-between gap-2">
                        <dt>Asset Browser data</dt>
                        <dd className="text-right text-muted-foreground">
                          {size(disk.extracted.bytes)}
                          {disk.extracted.missingFiles
                            ? ` · ${disk.extracted.missingFiles} unavailable`
                            : ""}
                        </dd>
                      </div>
                      <div className="flex items-center gap-2">
                        <Clipped
                          text={disk.extracted.path}
                          className="min-w-0 flex-1 font-mono text-xs text-muted-foreground"
                        />
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => void reveal("extracted", disk.extracted.path)}
                        >
                          <Folder data-icon="inline-start" />
                          {folderAction}
                        </Button>
                      </div>
                    </div>
                  </dl>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {error ? "Storage unavailable." : "Measuring storage…"}
                  </p>
                )}
              </div>
              <Button size="sm" variant="outline" onClick={() => onBrowse(view, active.pack)}>
                Browse this pack <ArrowRight data-icon="inline-end" />
              </Button>
            </section>
          )}
        </div>
        {notice && (
          <p role="status" className="text-sm text-muted-foreground">
            {notice}
          </p>
        )}
      </AnchoredDialogContent>
    </Dialog>
  );
}
