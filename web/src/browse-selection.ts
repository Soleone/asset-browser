import { useEffect, useRef, useState } from "react";
import { SHOWCASE, assetKey, publishSelection } from "@/api";

type Reference = { pack: string; path: string };

export function selectRange(results: Reference[], anchor: string | null, asset: Reference) {
  const from = results.findIndex((result) => assetKey(result) === anchor);
  const to = results.findIndex((result) => assetKey(result) === assetKey(asset));
  return from < 0 || to < 0 ? [asset] : results.slice(Math.min(from, to), Math.max(from, to) + 1);
}

export function toggleReference(selected: Reference[], asset: Reference) {
  const key = assetKey(asset);
  return selected.some((entry) => assetKey(entry) === key)
    ? selected.filter((entry) => assetKey(entry) !== key)
    : [...selected, asset];
}

export const referenceText = (assets: Reference[]) =>
  assets.map(({ pack, path }) => `${path} (pack: ${pack})`).join("\n");

export function useAssetSelection(results: Reference[]) {
  const [selected, setSelected] = useState<Reference[]>([]);
  const [copyStatus, setCopyStatus] = useState("");
  const [syncFailed, setSyncFailed] = useState(false);
  const anchor = useRef<string | null>(null);
  const sync = useRef(Promise.resolve());
  const text = referenceText(selected);

  useEffect(() => {
    if (SHOWCASE) return;
    let current = true;
    // Serialize updates so a slow request cannot overwrite a later selection from this tab.
    sync.current = sync.current.then(async () => {
      if (!current) return;
      try {
        await publishSelection(selected);
        if (current) setSyncFailed(false);
      } catch {
        if (current) setSyncFailed(true);
      }
    });
    return () => {
      current = false;
    };
  }, [selected]);

  useEffect(() => {
    if (!text) return;
    const onCopy = (event: ClipboardEvent) => {
      if (
        event.defaultPrevented ||
        !event.clipboardData ||
        window.getSelection()?.isCollapsed === false ||
        document.activeElement?.closest('input, textarea, [contenteditable], [role="dialog"]')
      )
        return;
      event.preventDefault();
      event.clipboardData.setData("text/plain", text);
      setCopyStatus("References copied");
    };
    document.addEventListener("copy", onCopy);
    return () => document.removeEventListener("copy", onCopy);
  }, [text]);

  return {
    count: selected.length,
    keys: new Set(selected.map(assetKey)),
    text,
    copyStatus,
    syncFailed,
    setAnchor: (asset: Reference) => {
      anchor.current = assetKey(asset);
    },
    select: (asset: Reference, range: boolean) => {
      if (range) {
        const entries = selectRange(results, anchor.current, asset);
        if (entries.length === 1) anchor.current = assetKey(asset);
        setSelected(entries);
      } else {
        anchor.current = assetKey(asset);
        setSelected((previous) => toggleReference(previous, asset));
      }
      setCopyStatus("");
    },
    replace: (keys: ReadonlySet<string>) => {
      const entries = results.filter((asset) => keys.has(assetKey(asset)));
      anchor.current = entries.length ? assetKey(entries[0]) : null;
      setSelected(entries);
      setCopyStatus("");
    },
    clear: () => {
      setSelected([]);
      anchor.current = null;
      setCopyStatus("");
    },
    copy: async () => {
      try {
        await navigator.clipboard.writeText(text);
        setCopyStatus("References copied");
      } catch {
        setCopyStatus("Could not copy references");
      }
    },
  };
}
