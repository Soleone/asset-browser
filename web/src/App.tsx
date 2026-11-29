import { useCallback, useEffect, useRef, useState } from "react";
import {
  type Asset,
  type Catalog,
  assetKey,
  loadCatalog,
  loadPicks,
  searchAssets,
  setPick,
} from "@/api";
import { AssetDetail } from "@/AssetDetail";
import { Thumb } from "@/Thumb";
import { ThemePicker } from "@/components/soleone/theme-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const ALL = "all";
const NEW_LIST = "new-list";
const params = new URLSearchParams(location.search);

export function App() {
  const [catalog, setCatalog] = useState<Catalog>({ packs: [], kinds: [], lists: [] });
  const [query, setQuery] = useState({
    q: params.get("q") ?? "",
    kind: params.get("kind") ?? "",
    pack: params.get("pack") ?? "",
  });
  const [typed, setTyped] = useState(query.q);
  const [list, setList] = useState(params.get("list") || localStorage.list || "picks");
  const [naming, setNaming] = useState(false);
  const [showPicks, setShowPicks] = useState(false);
  const [page, setPage] = useState<{ results: Asset[]; nextOffset: number | null; error?: string }>(
    { results: [], nextOffset: null },
  );
  const [picked, setPicked] = useState(new Set<string>());
  const [open, setOpen] = useState<Asset | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const hoverSound = useRef<HTMLAudioElement | null>(null);
  const more = useRef<HTMLDivElement>(null);
  // The offset last asked for, so scrolling and arrow keys don't load the same page twice.
  const requested = useRef<number | null>(null);

  const titles = Object.fromEntries(catalog.packs.map((p) => [p.pack, p.title]));
  const packTitle = (pack: string) => titles[pack] ?? pack;

  const refreshPicks = useCallback(async () => {
    const { lists, results } = await loadPicks(list);
    setCatalog((c) => ({ ...c, lists }));
    setPicked(new Set(results.map(assetKey)));
    return results;
  }, [list]);

  const load = useCallback(
    async (offset = 0) => {
      requested.current = offset;
      try {
        if (showPicks) return setPage({ results: await refreshPicks(), nextOffset: null });
        const next = await searchAssets({ ...query, offset });
        setPage((prev) => ({
          results: offset ? [...prev.results, ...next.results] : next.results,
          nextOffset: next.nextOffset,
        }));
      } catch (error) {
        setPage({ results: [], nextOffset: null, error: (error as Error).message });
      }
    },
    [query, showPicks, refreshPicks],
  );

  const loadMore = useCallback(() => {
    if (page.nextOffset !== null && requested.current !== page.nextOffset)
      void load(page.nextOffset);
  }, [page.nextOffset, load]);
  useEffect(() => {
    if (!more.current) return;
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && loadMore(), {
      rootMargin: "800px",
    });
    observer.observe(more.current);
    return () => observer.disconnect();
  }, [loadMore]);
  const index = open ? page.results.findIndex((a) => assetKey(a) === assetKey(open)) : -1;
  useEffect(() => {
    if (index >= 0 && index >= page.results.length - 2) loadMore();
  }, [index, page.results.length, loadMore]);
  const step = (by: number) => {
    const next = index >= 0 ? page.results[index + by] : undefined;
    return next ? () => setOpen(next) : null;
  };

  useEffect(() => {
    void loadCatalog().then((c) =>
      setCatalog((prev) => ({ ...c, lists: prev.lists.length ? prev.lists : c.lists })),
    );
  }, []);
  useEffect(() => {
    void refreshPicks();
  }, [refreshPicks]);
  useEffect(() => {
    const p = new URLSearchParams(Object.entries({ ...query, list }).filter(([, v]) => v));
    history.replaceState(null, "", `?${p}`);
    void load();
  }, [load, query, list]);
  useEffect(() => {
    const id = setTimeout(() => setQuery((q) => (q.q === typed ? q : { ...q, q: typed })), 200);
    return () => clearTimeout(id);
  }, [typed]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "/" && document.activeElement !== search.current) {
        event.preventDefault();
        search.current?.focus();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const filter = (change: Partial<typeof query>) => {
    setShowPicks(false);
    setQuery((q) => ({ ...q, ...change }));
  };
  const chooseList = (name: string) => {
    localStorage.list = name;
    setList(name);
    setNaming(false);
  };
  const togglePick = async (asset: Asset) => {
    await setPick(list, asset, !picked.has(assetKey(asset)));
    if (showPicks) await load();
    else await refreshPicks();
  };

  const listNames = [...new Set([list, ...catalog.lists.map((l) => l.list)])].sort((a, b) =>
    a.localeCompare(b),
  );
  const counts = Object.fromEntries(catalog.lists.map((l) => [l.list, l.assets]));
  const kindItems = [
    { value: ALL, label: "All kinds" },
    ...catalog.kinds.map((k) => ({ value: k, label: k })),
  ];
  const packItems = [
    { value: ALL, label: "All packs" },
    ...catalog.packs.map((p) => ({ value: p.pack, label: `${p.title} (${p.assets})` })),
  ];
  const listItems = [
    ...listNames.map((name) => ({ value: name, label: `List: ${name} (${counts[name] ?? 0})` })),
    { value: NEW_LIST, label: "New list…" },
  ];
  const status =
    page.error ??
    (showPicks
      ? `${page.results.length} assets in "${list}"`
      : `${page.results.length}${page.nextOffset ? "+" : ""} assets`);

  return (
    <div className="flex min-h-svh flex-col">
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b bg-background p-3">
        <span className="font-heading font-medium">Asset Browser</span>
        <Input
          ref={search}
          type="search"
          className="min-w-56 flex-1"
          placeholder="Search props, e.g. crate, torch, pot   ( / )"
          autoComplete="off"
          value={typed}
          onChange={(event) => {
            setShowPicks(false);
            setTyped(event.target.value);
          }}
        />
        <FilterSelect
          items={kindItems}
          value={query.kind || ALL}
          onChange={(kind) => filter({ kind: kind === ALL ? "" : kind })}
        />
        <FilterSelect
          items={packItems}
          value={query.pack || ALL}
          onChange={(pack) => filter({ pack: pack === ALL ? "" : pack })}
        />
        {naming ? (
          <Input
            autoFocus
            className="w-40"
            placeholder="New list name"
            onBlur={() => setNaming(false)}
            onKeyDown={(event) => {
              const name = event.currentTarget.value.trim();
              if (event.key === "Enter" && name) chooseList(name);
              if (event.key === "Escape") setNaming(false);
            }}
          />
        ) : (
          <FilterSelect
            items={listItems}
            value={list}
            onChange={(name) => (name === NEW_LIST ? setNaming(true) : chooseList(name))}
          />
        )}
        <Button
          variant={showPicks ? "secondary" : "outline"}
          onClick={() => setShowPicks((s) => !s)}
        >
          Show list
        </Button>
        <ThemePicker />
      </header>
      <p className="px-4 pt-3 text-sm text-muted-foreground">{status}</p>
      <main className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3 p-4">
        {page.results.map((asset) => (
          <button
            key={assetKey(asset)}
            type="button"
            onClick={() => setOpen(asset)}
            onMouseEnter={() => {
              const audio = asset.media.find((entry) => entry.role === "audio");
              if (!audio) return;
              hoverSound.current = new Audio(audio.file);
              // The browser blocks sound until the page's first click; hovering then stays silent.
              hoverSound.current.play().catch(() => {});
            }}
            onMouseLeave={() => hoverSound.current?.pause()}
            className={`relative overflow-hidden rounded-lg border bg-card text-left hover:border-ring ${picked.has(assetKey(asset)) ? "border-primary" : ""}`}
          >
            <Thumb asset={asset} />
            <div className="truncate px-2 pt-1.5 text-sm" title={asset.name}>
              {asset.name}
            </div>
            <div className="truncate px-2 pb-2 text-xs text-muted-foreground">
              {asset.match === "related" ? "Related · " : ""}
              {packTitle(asset.pack)}
            </div>
          </button>
        ))}
      </main>
      <div ref={more} />
      <AssetDetail
        asset={open}
        packTitle={packTitle}
        list={list}
        picked={open !== null && picked.has(assetKey(open))}
        onTogglePick={togglePick}
        onTag={(tag) => {
          setOpen(null);
          setTyped(tag);
          filter({ q: tag });
        }}
        onOpen={setOpen}
        onPrev={step(-1)}
        onNext={step(1)}
        onClose={() => setOpen(null)}
      />
    </div>
  );
}

type Item = { value: string; label: string };

function FilterSelect({
  items,
  value,
  onChange,
}: {
  items: Item[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select items={items} value={value} onValueChange={(next) => next !== null && onChange(next)}>
      <SelectTrigger>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
