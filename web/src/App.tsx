import {
  Bone,
  Check,
  Copy,
  FolderCheck,
  FolderMinus,
  FolderPlus,
  Layers,
  LayoutGrid,
  List,
  ListFilter,
  Package,
  Rotate3d,
  Star,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import showcase from "../../showcase.json";
import {
  type Asset,
  type Catalog,
  type FetchTarget,
  type PackPreference,
  type PackScope,
  packSource,
  type Projects,
  type ProjectScan,
  type TagChange,
  SHOWCASE,
  assetCopyPath,
  canAddToProject,
  assetKey,
  changeTags,
  createList,
  generatedSound,
  loadCatalog,
  loadAsset,
  loadPicks,
  loadProjects,
  lastProjectScan,
  scanProject,
  searchAssets,
  savePackPreference,
  setPick,
  undoRemoval,
} from "@/api";
import { AssetDetail } from "@/AssetDetail";
import { BrowseThumb, has3d, useBrowsePreviews } from "@/BrowsePreview";
import { useBoxSelection } from "@/box-selection";
import { initialPreviewMode } from "@/browse-preview";
import { referenceText, useAssetSelection } from "@/browse-selection";
import { KindIcon } from "@/KindIcon";
import { PackManager, packInScope, packScopeLabels } from "@/PackManager";
import { AddDialog, ProjectsDialog } from "@/Projects";
import { Facet } from "@/Facet";
import { activeFetch, FetchActivity, fetchSummary, useFetchActivity } from "@/FetchActivity";
import { FilterSelect } from "@/FilterSelect";
import { RemoveDialog } from "@/RemoveDialog";
import { GroupSelect } from "@/GroupSelect";
import { Generate, type GenerateStart } from "@/Generate";
import { activeMesh, useMeshJobs } from "@/mesh-jobs";
import { DEFAULT_IN, SearchIn } from "@/SearchIn";
import { ImportDialog } from "@/Import";
import { StepDot } from "@/Steps";
import { TagFilter, TagsDialog } from "@/Tags";
import { Clipped, IconButton, Tip } from "@/Tip";
import { ThemePicker } from "@/components/soleone/theme-picker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AnchoredDialogContent } from "@/components/variants/dialog";
import { ListScopeButton } from "@/components/variants/facet";

const NEW_LIST = "new-list";
const NO_PROJECT = "no-project";
const NO_GROUPS: ProjectScan["groups"] = [];
const MANAGE_PROJECTS = "manage-projects";
const PREVIEW_MODES = [
  { value: "thumbnails", label: "Thumbnails" },
  { value: "hover", label: "3D on hover" },
  { value: "live", label: "Live 3D" },
];
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const params = new URLSearchParams(location.search);
const lastGenerateTab = () =>
  (localStorage.getItem("generateTab") ?? "prop") as GenerateStart["tab"];
const showcaseRepo = (showcase as { repo?: string }).repo;

export function App() {
  const [catalog, setCatalog] = useState<Catalog>({ packs: [], kinds: [], lists: [], tags: [] });
  const [query, setQuery] = useState({
    q: params.get("q") ?? "",
    kind: params.get("kind") ?? "",
    pack: params.get("pack") ?? "",
    packScope: SHOWCASE ? "" : (params.get("packScope") ?? ""),
    skeleton: params.get("skeleton") ?? "",
    composites: params.get("composites") ?? "",
    in: params.get("in") ?? "",
    tag: params.get("tag") ?? "",
  });
  const [view, setView] = useState<"grid" | "list">(localStorage.view === "list" ? "list" : "grid");
  const [autoplay, setAutoplay] = useState(localStorage.autoplay !== "off");
  const [previewMode, setPreviewMode] = useState(() =>
    initialPreviewMode(localStorage.getItem("previewMode"), SHOWCASE || reducedMotion()),
  );
  const [typed, setTyped] = useState(query.q);
  const [list, setList] = useState(params.get("list") || localStorage.list || "favorites");
  const [naming, setNaming] = useState(false);
  const [showPicks, setShowPicks] = useState(!SHOWCASE && params.get("only") === "1");
  const [page, setPage] = useState<{
    results: Asset[];
    nextOffset: number | null;
    kindCounts?: Record<string, number>;
    error?: string;
  }>({ results: [], nextOffset: null });
  const selection = useAssetSelection(page.results);
  const { box, pointerHandlers } = useBoxSelection(selection.replace);
  const [picked, setPicked] = useState(new Set<string>());
  const [open, setOpen] = useState<Asset | null>(null);
  const [openedFrom, setOpenedFrom] = useState<DOMRect | null>(null);
  const { cards, layer, hover } = useBrowsePreviews(
    open ? "thumbnails" : previewMode,
    page.results,
  );
  const [projects, setProjects] = useState<Projects>({ projects: [], canApply: false });
  const [project, setProject] = useState<string>(
    params.get("project") ?? localStorage.project ?? "",
  );
  const [showProject, setShowProject] = useState(!SHOWCASE && params.has("project"));
  const [group, setGroup] = useState(params.get("group") ?? "");
  const [scan, setScan] = useState<(ProjectScan & { project: string }) | null>(null);
  const [managing, setManaging] = useState(false);
  const [managingPacks, setManagingPacks] = useState(false);
  const [adding, setAdding] = useState<{ target: FetchTarget; label: string } | null>(null);
  const [removing, setRemoving] = useState<Asset[] | null>(null);
  const [removed, setRemoved] = useState<{
    project: string;
    id: string;
    files: number;
    error?: string;
  } | null>(null);
  const [removals, setRemovals] = useState(0);
  const jobs = useFetchActivity();
  const [fetchOpen, setFetchOpen] = useState(false);
  const [dismissedFetch, setDismissedFetch] = useState<string>();
  const [importOpen, setImportOpen] = useState(false);
  const [generate, setGenerate] = useState<GenerateStart | null>(() =>
    !SHOWCASE && params.get("view") === "generate" ? { tab: lastGenerateTab() } : null,
  );
  const meshes = useMeshJobs(!SHOWCASE);
  const meshesRunning =
    meshes.state?.jobs.filter((job) => activeMesh(job) || (job.motion && !job.endedAt)).length ?? 0;
  const [tagging, setTagging] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const hoverSound = useRef<HTMLAudioElement | null>(null);
  const more = useRef<HTMLDivElement>(null);
  // The offset last asked for, so scrolling and arrow keys don't load the same page twice.
  const requested = useRef<number | null>(null);
  const pendingPage = useRef<AbortController | null>(null);

  const titles = Object.fromEntries(catalog.packs.map((p) => [p.pack, p.title]));
  const packTitle = (pack: string) => titles[pack] ?? pack;

  const activeProject = projects.projects.some((p) => p.name === project) ? project : "";
  const inProject = scan && scan.project === activeProject ? scan : null;
  // A linked group may be gone from the project since.
  const activeGroup = showProject ? inProject?.groups.find(({ id }) => id === group) : undefined;
  const groupId = activeGroup?.id ?? "";
  const projectAdds = jobs.filter(
    (job) => job.project === activeProject && job.state === "done",
  ).length;
  // The last scan shows at once. Read again when the scope is turned on and after an add or removal, since files also come and go in Unreal.
  useEffect(() => {
    if (!activeProject) return;
    let current = true;
    // Keeping the same scan when nothing changed also keeps the results and the place in them.
    const show = (found: ProjectScan) =>
      current &&
      setScan((prev) =>
        prev?.project === activeProject && prev.revision === found.revision
          ? prev
          : { project: activeProject, ...found },
      );
    const read = async () => {
      const { scan: last } = await lastProjectScan(activeProject);
      if (last) show(last);
      if (current) show(await scanProject(activeProject));
    };
    read().catch((failed: Error) => {
      if (!current) return;
      setScan(null);
      setPage({ results: [], nextOffset: null, error: failed.message });
    });
    return () => {
      current = false;
    };
  }, [activeProject, showProject, projectAdds, removals]);

  const scopedList = showPicks ? list : "";
  const refreshPicks = useCallback(
    async (signal?: AbortSignal) => {
      const { lists, results } = await loadPicks(list, signal);
      signal?.throwIfAborted();
      setCatalog((c) => ({ ...c, lists }));
      setPicked(new Set(results.map(assetKey)));
    },
    [list],
  );

  const load = useCallback(
    async (offset = 0, limit?: number) => {
      requested.current = offset;
      pendingPage.current?.abort();
      const request = new AbortController();
      pendingPage.current = request;
      try {
        const next = await searchAssets(
          {
            ...query,
            ...(scopedList && { list: scopedList }),
            ...(inProject && { project: inProject.project }),
            ...(showProject && { onlyProject: "1" }),
            ...(groupId && { group: groupId, kind: query.kind || "-texture,material" }),
            in: query.in || DEFAULT_IN,
            offset,
            ...(limit && { limit: String(limit) }),
          },
          request.signal,
        );
        if (request.signal.aborted) return;
        setPage((prev) => ({
          results: offset ? [...prev.results, ...next.results] : next.results,
          nextOffset: next.nextOffset,
          kindCounts: offset ? prev.kindCounts : next.kindCounts,
        }));
        return next;
      } catch (error) {
        if (!request.signal.aborted)
          setPage({ results: [], nextOffset: null, error: (error as Error).message });
      } finally {
        if (pendingPage.current === request) pendingPage.current = null;
      }
    },
    [query, scopedList, inProject, showProject, groupId],
  );

  const loadMore = useCallback(() => {
    if (!pendingPage.current && page.nextOffset !== null && requested.current !== page.nextOffset)
      void load(page.nextOffset);
  }, [page, load]);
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
  // Clips opened from an animation list step through that list instead of the results.
  const [clips, setClips] = useState<Asset[]>([]);
  const clipIndex = open ? clips.findIndex((a) => assetKey(a) === assetKey(open)) : -1;
  const step = (by: number) =>
    clipIndex >= 0
      ? (clips[clipIndex + by] ?? null)
      : index >= 0
        ? (page.results[index + by] ?? null)
        : null;

  const applyCatalog = useCallback((next: Catalog) => {
    setCatalog((prev) => ({ ...next, lists: prev.lists.length ? prev.lists : next.lists }));
  }, []);
  useEffect(() => {
    void loadCatalog().then(applyCatalog);
  }, [applyCatalog]);
  useEffect(() => {
    if (SHOWCASE) return;
    const request = new AbortController();
    void refreshPicks(request.signal).catch((error) => {
      if (!request.signal.aborted) throw error;
    });
    return () => request.abort();
  }, [refreshPicks]);
  useEffect(() => {
    if (SHOWCASE) return;
    void loadProjects().then((next) => {
      setProjects(next);
      // A linked project may have been removed from the list.
      if (!next.projects.some((p) => p.name === params.get("project"))) setShowProject(false);
    });
  }, []);
  useEffect(() => {
    // The whole catalog would flash by before the project has been read.
    if (showProject && !inProject) return;
    void load();
    return () => pendingPage.current?.abort();
  }, [load, showProject, inProject]);
  // The open asset is in the URL as its pack and path, so a copied URL opens it again.
  useEffect(() => {
    const folderAsset = open && typeof open.metadata.file === "string";
    const asset = open ? (folderAsset ? open.path : open.pack + open.path) : "";
    const p = new URLSearchParams(
      Object.entries({
        ...query,
        ...(!SHOWCASE && {
          list,
          only: showPicks ? "1" : "",
          project: showProject ? project : "",
          group: showProject ? group : "",
        }),
        asset,
        assetPack: folderAsset ? open.pack : "",
        view: generate ? "generate" : "",
      }).filter(([, v]) => v),
    );
    history.replaceState(null, "", p.size ? `?${p}`.replaceAll("%2F", "/") : location.pathname);
  }, [query, list, showPicks, project, showProject, group, open, generate]);
  useEffect(() => {
    const linked = params.get("asset");
    if (!linked) return;
    const split = linked.indexOf("/");
    const linkedPack = params.get("assetPack");
    // An asset since removed from the catalog opens nothing.
    loadAsset(linkedPack ?? linked.slice(0, split), linkedPack ? linked : linked.slice(split)).then(
      setOpen,
      () => {},
    );
  }, []);
  useEffect(() => {
    // A single letter can match most asset names, so give the next letter longer to arrive.
    const pause = /^[\p{L}\p{N}]$/u.test(typed.trim()) ? 500 : 200;
    const id = setTimeout(() => setQuery((q) => (q.q === typed ? q : { ...q, q: typed })), pause);
    return () => clearTimeout(id);
  }, [typed]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === "/" &&
        !document.activeElement?.closest("input, textarea, [contenteditable], [role=dialog]")
      ) {
        event.preventDefault();
        search.current?.focus();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const filter = (change: Partial<typeof query>) => setQuery((q) => ({ ...q, ...change }));
  const chooseList = (name: string) => {
    localStorage.list = name;
    setList(name);
    setNaming(false);
  };
  const makeList = async (name: string) => {
    const { lists } = await createList(name);
    setCatalog((c) => ({ ...c, lists }));
    chooseList(name);
  };
  const togglePick = async (asset: Asset) => {
    await setPick(list, asset, !picked.has(assetKey(asset)));
    await Promise.all([refreshPicks(), showPicks && load()]);
  };

  // Only the changed assets' tags and agent text change, so an open preview doesn't reload.
  const retag = async (assets: Asset[], change: TagChange) => {
    const { tags, results } = await changeTags(assets, change);
    const changed = new Map(results.map((asset) => [assetKey(asset), asset]));
    const update = (asset: Asset) => {
      const now = changed.get(assetKey(asset));
      return now ? { ...asset, userTags: now.userTags, text: now.text } : asset;
    };
    setCatalog((c) => ({ ...c, tags }));
    setPage((p) => ({ ...p, results: p.results.map(update) }));
    setOpen((o) => o && update(o));
  };
  const selectAll = async () => {
    const all = [...page.results];
    for (let offset = page.nextOffset; offset !== null;) {
      const next = await load(offset, 1000);
      if (!next) return;
      all.push(...next.results);
      offset = next.nextOffset;
    }
    selection.choose(all);
  };
  const selectedAssets = page.results.filter((asset) => selection.keys.has(assetKey(asset)));

  const chooseProject = (name: string) => {
    if (name === MANAGE_PROJECTS) return setManaging(true);
    if (name === NO_PROJECT) setShowProject(false);
    localStorage.project = name === NO_PROJECT ? "" : name;
    setProject(localStorage.project);
    setGroup("");
  };
  // Without a project yet, adding opens the list of projects to add one.
  const addToProject = (target: Omit<FetchTarget, "project">, label: string) => {
    if (!activeProject) return setManaging(true);
    setAdding({ target: { ...target, project } as FetchTarget, label });
  };

  const undo = async () => {
    if (!removed) return;
    try {
      await undoRemoval(removed.project, removed.id);
      setRemoved(null);
      setRemovals(removals + 1);
    } catch (failed) {
      setRemoved({ ...removed, error: (failed as Error).message });
    }
  };

  const chooseView = (next: "grid" | "list") => {
    localStorage.view = next;
    setView(next);
  };
  const toggleAutoplay = (on: boolean) => {
    localStorage.autoplay = on ? "on" : "off";
    setAutoplay(on);
  };
  const soundOptions =
    query.kind === "sound" || page.results.some((asset) => asset.kind === "sound");
  // Shown while sounds or animations can be listed, and while composites are hidden so they can come back.
  const compositeOption =
    soundOptions ||
    Boolean(query.composites) ||
    query.kind === "animation" ||
    page.results.some((asset) => asset.kind === "animation");

  const listNames = [...new Set([list, ...catalog.lists.map((l) => l.list)])].sort((a, b) =>
    a.localeCompare(b),
  );
  const counts = Object.fromEntries(catalog.lists.map((l) => [l.list, l.assets]));
  const { kindCounts } = page;
  const kindItems = catalog.kinds.map((k) => ({
    value: k,
    label: k,
    count: kindCounts ? (kindCounts[k] ?? 0) : undefined,
  }));
  const packItems = catalog.packs
    .filter(({ pack }) => packInScope(catalog, pack, query.packScope))
    .map((p) => ({
      value: p.pack,
      source: packSource(catalog, p.pack),
      label: p.title,
      count: p.assets,
      thumbnailsOnly: !p.withMedia,
      favorite: catalog.packPreferences?.[p.pack]?.favorite,
    }));
  const changePackPreference = async (pack: string, key: keyof PackPreference, value: boolean) => {
    const { preferences } = await savePackPreference(pack, key, value);
    setCatalog((previous) => ({
      ...previous,
      packPreferences: { ...previous.packPreferences, [pack]: preferences },
    }));
    void load();
  };
  const refreshGenerated = () => {
    void loadCatalog()
      .then(applyCatalog)
      .catch(() => {});
    void refreshPicks().catch(() => {});
    void load();
  };
  const browseGenerated = (pack: string, kind = "sound") => {
    setGenerate(null);
    setTyped("");
    setShowPicks(false);
    setShowProject(false);
    filter({ q: "", pack, kind, packScope: "", tag: "", skeleton: "" });
    void loadCatalog()
      .then(applyCatalog)
      .catch(() => {});
  };
  const browsePacks = (scope: PackScope, pack: string) => {
    filter({ packScope: scope === "all" ? "" : scope, pack });
    setManagingPacks(false);
  };
  const listItems = [
    ...listNames.map((name) => ({ value: name, label: `List: ${name} (${counts[name] ?? 0})` })),
    { value: NEW_LIST, label: "New list…" },
  ];
  const projectItems = [
    { value: NO_PROJECT, label: "No project" },
    ...projects.projects.map((p) => ({ value: p.name, label: `Project: ${p.name}` })),
    { value: MANAGE_PROJECTS, label: "Manage projects…" },
  ];
  const job = jobs.find(activeFetch) ?? jobs[0];
  const resultCount = `${page.results.length}${page.nextOffset ? "+" : ""} ${page.results.length === 1 && !page.nextOffset ? "asset" : "assets"}`;
  const status =
    page.error ??
    (showProject && !inProject
      ? `Reading ${project}…`
      : `${resultCount}${showPicks ? ` in "${list}"` : ""}${showProject ? ` in ${activeGroup?.name ?? project}` : ""}`);

  return (
    <div className="flex min-h-svh flex-col">
      {/* On phones only the header stays while the results scroll. */}
      <div className="z-20 bg-background max-sm:contents sm:sticky sm:top-0">
        <header className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b bg-background p-3">
          <button
            type="button"
            className="font-heading font-medium"
            onClick={() => {
              setOpen(null);
              setGenerate(null);
              setTyped("");
              setShowPicks(false);
              setShowProject(false);
              filter({
                q: "",
                kind: "",
                pack: "",
                packScope: "",
                skeleton: "",
                composites: "",
                in: "",
                tag: "",
              });
            }}
          >
            Asset Browser
          </button>
          {SHOWCASE && (
            <p className="text-xs text-muted-foreground max-sm:order-last max-sm:w-full">
              Read-only showcase · Original sample assets and hand-written labels
            </p>
          )}
          <ButtonGroup className={generate ? "hidden" : "w-full sm:w-88"} aria-label="Asset search">
            <Input
              ref={search}
              type="search"
              aria-label="Search assets"
              placeholder={SHOWCASE ? "Search sample assets…" : "Search assets…"}
              autoComplete="off"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
            <SearchIn value={query.in} onChange={(fields) => filter({ in: fields })} />
          </ButtonGroup>
          <div
            role="group"
            aria-label="Asset filters"
            className={`flex-wrap items-center gap-2 ${generate ? "hidden" : "flex"}`}
          >
            <Facet
              label="Packs"
              icon={Package}
              items={packItems}
              value={query.pack}
              onChange={(pack) => filter({ pack })}
              packActions={
                SHOWCASE
                  ? undefined
                  : {
                      scopeLabel:
                        !query.packScope || query.packScope === "all"
                          ? ""
                          : (packScopeLabels[query.packScope as PackScope] ?? "Including hidden"),
                      favorites: query.packScope === "favorites",
                      toggleFavorites: () =>
                        filter({
                          packScope: query.packScope === "favorites" ? "" : "favorites",
                          pack: "",
                        }),
                      clear: () => filter({ packScope: "", pack: "" }),
                      manage: () => {
                        setManagingPacks(true);
                        void loadCatalog()
                          .then(applyCatalog)
                          .catch(() => {});
                      },
                    }
              }
            />
            <Facet
              label="Kinds"
              icon={Layers}
              items={kindItems}
              countNote={kindCounts ? "Counts ignore search words and selected kinds." : undefined}
              value={query.kind}
              onChange={(kind) => filter({ kind })}
            />
            {catalog.tags.length > 0 && (
              <TagFilter
                tags={catalog.tags}
                value={query.tag}
                onChange={(tag) => filter({ tag })}
              />
            )}
          </div>
          {!SHOWCASE && (
            <>
              <ButtonGroup
                className={generate ? "hidden" : undefined}
                aria-label="Pick list controls"
              >
                <FilterSelect
                  label="Pick list"
                  items={listItems}
                  value={list}
                  onChange={(name) => (name === NEW_LIST ? setNaming(true) : chooseList(name))}
                />
                <Tip label="Only this list">
                  <ListScopeButton
                    aria-label="Only this list"
                    aria-pressed={showPicks}
                    onClick={() => setShowPicks((s) => !s)}
                  >
                    <ListFilter />
                  </ListScopeButton>
                </Tip>
              </ButtonGroup>
              <NewListDialog open={naming} onOpenChange={setNaming} onCreate={makeList} />
              <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
            </>
          )}
          <div
            className="flex flex-wrap items-center gap-2 sm:ml-auto"
            role="group"
            aria-label="Workspace"
          >
            {!SHOWCASE && (
              <>
                <ButtonGroup aria-label="Project controls">
                  <FilterSelect
                    label="Project"
                    items={projectItems}
                    value={activeProject || NO_PROJECT}
                    onChange={chooseProject}
                  />
                  {activeProject && !generate && (
                    <Tip label="Only this project">
                      <ListScopeButton
                        aria-label="Only this project"
                        aria-pressed={showProject}
                        onClick={() => setShowProject((s) => !s)}
                      >
                        <ListFilter />
                      </ListScopeButton>
                    </Tip>
                  )}
                </ButtonGroup>
                <Button
                  variant={generate ? "secondary" : "outline"}
                  aria-pressed={Boolean(generate)}
                  onClick={() => {
                    if (generate) refreshGenerated();
                    setGenerate(generate ? null : { tab: lastGenerateTab() });
                  }}
                >
                  Generate
                  {meshesRunning > 0 && (
                    <Badge variant="secondary" aria-label={`${meshesRunning} running or queued`}>
                      {meshesRunning}
                    </Badge>
                  )}
                </Button>
                <Button variant="outline" onClick={() => setImportOpen(true)}>
                  Import
                </Button>
                <Button variant="outline" onClick={() => setFetchOpen(true)}>
                  Fetch activity
                </Button>
              </>
            )}
            <ThemePicker />
          </div>
        </header>
        <div
          className={`flex-wrap items-center gap-4 px-4 pt-3 text-sm sm:border-b sm:pb-3 ${generate ? "hidden" : "flex"}`}
        >
          {showProject && inProject && inProject.groups.length > 0 && (
            <GroupSelect groups={inProject.groups} value={groupId} onChange={setGroup} />
          )}
          <p className="text-muted-foreground">{status}</p>
          {showProject && page.results.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => void selectAll()}>
              Select all
            </Button>
          )}
          {selection.count > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <span role="status">{selection.count} selected</span>
              <Button variant="outline" size="sm" onClick={() => void selection.copy()}>
                <Copy data-icon="inline-start" />
                Copy references
              </Button>
              {!SHOWCASE && (
                <>
                  <Button variant="outline" size="sm" onClick={() => setTagging(true)}>
                    Tag…
                  </Button>
                  {selectedAssets.length === selection.count &&
                    selectedAssets.every((asset) => asset.inProject) && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setRemoving(selectedAssets)}
                      >
                        <FolderMinus data-icon="inline-start" />
                        Remove from {project}…
                      </Button>
                    )}
                  <TagsDialog
                    assets={selectedAssets}
                    known={catalog.tags}
                    open={tagging}
                    onOpenChange={setTagging}
                    onChange={(change) => retag(selectedAssets, change)}
                  />
                </>
              )}
              <Button variant="ghost" size="sm" onClick={selection.clear}>
                Clear selection
              </Button>
              <span role="status" className="text-muted-foreground">
                {selection.copyStatus}
              </span>
            </div>
          ) : (
            page.results.length > 0 && (
              <p className="text-muted-foreground">
                Drag a box from empty space, or Ctrl/Cmd-click the first asset and Shift-click the
                last.
              </p>
            )
          )}
          {removed && removed.project === activeProject && (
            <p role="status" className="flex items-center gap-2">
              {removed.error ??
                `Moved ${removed.files.toLocaleString()} ${removed.files === 1 ? "file" : "files"} out of ${removed.project}`}
              <Button variant="outline" size="sm" onClick={() => void undo()}>
                Undo
              </Button>
            </p>
          )}
          {selection.syncFailed && (
            <p role="status" className="text-destructive">
              Selection not synced to CLI
            </p>
          )}
          {query.skeleton && (
            <Badge
              variant="secondary"
              render={<button type="button" onClick={() => filter({ skeleton: "" })} />}
            >
              <Bone />
              On {skeletonName(query.skeleton)}
              <X />
            </Badge>
          )}
          {activeGroup && !query.kind && (
            <p className="text-muted-foreground">Textures and materials are under Kinds</p>
          )}
          {showProject && inProject && !activeGroup && inProject.uncataloged > 0 && (
            <p className="text-muted-foreground">
              {inProject.uncataloged.toLocaleString()} other project files aren’t in the catalog
            </p>
          )}
          {showPicks && (counts[list] ?? 0) > 0 && (
            <Button variant="outline" onClick={() => addToProject({ list }, `list "${list}"`)}>
              Add list to {project || "a project"}…
            </Button>
          )}
          {soundOptions && (
            <label className="flex items-center gap-2">
              <Checkbox checked={autoplay} onCheckedChange={toggleAutoplay} />
              Auto-play sounds
            </label>
          )}
          {compositeOption && (
            <label className="flex items-center gap-2">
              <Checkbox
                checked={!query.composites}
                onCheckedChange={(on) => filter({ composites: on ? "" : "hidden" })}
              />
              Cues, blends and montages
            </label>
          )}
          <div className="ml-auto flex items-center gap-2">
            <FilterSelect
              label="3D previews"
              items={PREVIEW_MODES}
              value={previewMode}
              onChange={(value) => {
                localStorage.setItem("previewMode", value);
                setPreviewMode(initialPreviewMode(value, reducedMotion()));
              }}
            />
            <IconButton
              label="Grid"
              variant={view === "grid" ? "secondary" : "ghost"}
              onClick={() => chooseView("grid")}
            >
              <LayoutGrid />
            </IconButton>
            <IconButton
              label="List"
              variant={view === "list" ? "secondary" : "ghost"}
              onClick={() => chooseView("list")}
            >
              <List />
            </IconButton>
          </div>
        </div>
      </div>
      {!SHOWCASE && (
        <PackManager
          catalog={catalog}
          open={managingPacks}
          onOpenChange={setManagingPacks}
          onChange={changePackPreference}
          onStorageChange={() => {
            void loadCatalog()
              .then(applyCatalog)
              .catch(() => {});
            if (query.packScope === "downloaded") void load();
          }}
          onDownload={() => {
            setManagingPacks(false);
            setFetchOpen(true);
          }}
          onBrowse={browsePacks}
        />
      )}
      {!SHOWCASE && <FetchActivity jobs={jobs} open={fetchOpen} onOpenChange={setFetchOpen} />}
      {job && dismissedFetch !== job.id && (
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm">
          <p className="min-w-0 flex-1 wrap-anywhere" role="status">
            {fetchSummary(job)}
          </p>
          <Button variant="ghost" size="sm" onClick={() => setFetchOpen(true)}>
            View fetch
          </Button>
          {job.endedAt && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="Dismiss"
              onClick={() => setDismissedFetch(job.id)}
            >
              <X />
            </Button>
          )}
        </div>
      )}
      {generate && (
        <Generate
          key={generate.asset}
          start={generate}
          meshes={meshes}
          onOpen={setOpen}
          onAddToProject={addToProject}
          onBrowse={browseGenerated}
          onChange={refreshGenerated}
        />
      )}
      <main
        ref={cards}
        tabIndex={-1}
        {...pointerHandlers}
        className={`relative flex-1 p-4 outline-none ${
          generate
            ? "hidden"
            : view === "grid"
              ? "grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] content-start gap-3"
              : "flex flex-col gap-2"
        }`}
      >
        {box && (
          <svg aria-hidden="true" className="pointer-events-none absolute inset-0 z-2 size-full">
            <rect {...box.rect} className="fill-primary/10 stroke-primary" />
          </svg>
        )}
        {SHOWCASE &&
          !page.error &&
          !page.results.length &&
          (query.q || query.pack || query.kind || query.skeleton) && (
            <p className="col-span-full py-8 text-center text-sm text-muted-foreground">
              No sample assets match. Try a different search or clear a filter.
            </p>
          )}
        {page.results.map((asset) => (
          <div key={assetKey(asset)} className="group relative">
            <button
              type="button"
              aria-pressed={selection.keys.has(assetKey(asset))}
              data-box-asset={assetKey(asset)}
              data-highlighted={(box?.keys ?? selection.keys).has(assetKey(asset)) || undefined}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.clearData();
                event.dataTransfer.effectAllowed = "copy";
                event.dataTransfer.setData(
                  "text/plain",
                  selection.keys.has(assetKey(asset)) ? selection.text : referenceText([asset]),
                );
              }}
              onClick={(event) => {
                if (event.shiftKey || event.ctrlKey || event.metaKey) {
                  selection.select(asset, event.shiftKey);
                  return;
                }
                selection.setAnchor(asset);
                hover(null);
                setOpenedFrom(event.currentTarget.getBoundingClientRect());
                setClips([]);
                setOpen(asset);
              }}
              onPointerEnter={(event) => {
                if (event.pointerType !== "touch" && has3d(asset)) hover(assetKey(asset));
              }}
              onPointerLeave={() => hover(null)}
              onMouseEnter={() => {
                const audio = asset.media.find((entry) => entry.role === "audio");
                if (!audio || !autoplay) return;
                hoverSound.current = new Audio(audio.file);
                // The browser blocks sound until the page's first click; hovering then stays silent.
                hoverSound.current.play().catch(() => {});
              }}
              onMouseLeave={() => hoverSound.current?.pause()}
              className={`relative size-full overflow-hidden rounded-lg border bg-card text-left hover:border-ring data-highlighted:border-primary data-highlighted:bg-accent ${view === "list" ? `flex items-center gap-3 p-2 ${SHOWCASE ? "pr-10" : "pr-28"}` : ""}`}
            >
              <span className="absolute top-1.5 left-1.5 z-10 flex gap-1">
                <KindIcon asset={asset} className="size-5 rounded bg-background/80 p-0.5" />
                {has3d(asset) && (
                  <span className="size-5 rounded bg-background/80 p-0.5">
                    <Rotate3d aria-label="3D preview" className="size-full" />
                  </span>
                )}
                {asset.inProject && !showProject && (
                  <span className="size-5 rounded bg-background/80 p-0.5">
                    <FolderCheck aria-label={`In ${activeProject}`} className="size-full" />
                  </span>
                )}
              </span>
              <div
                className={view === "list" ? "w-16 shrink-0 overflow-hidden rounded-md" : undefined}
              >
                <BrowseThumb asset={asset} />
              </div>
              {view === "grid" ? (
                <>
                  <Clipped text={asset.name} className="block px-2 pt-1.5 text-sm" />
                  <div className="truncate px-2 pb-2 text-xs text-muted-foreground">
                    <StepDot asset={asset} className="mr-1.5" />
                    {asset.match === "related" ? "Related · " : ""}
                    {packTitle(asset.pack)}
                  </div>
                </>
              ) : (
                <>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="font-medium break-all">{asset.name}</span>
                    <span className="line-clamp-2 text-sm text-muted-foreground">
                      {asset.caption || "Not analyzed yet."}
                    </span>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    <StepDot asset={asset} className="mr-1.5" />
                    {asset.match === "related" ? "Related · " : ""}
                    {packTitle(asset.pack)}
                  </span>
                </>
              )}
            </button>
            <CardActions
              picked={picked.has(assetKey(asset))}
              list={list}
              project={project}
              path={assetCopyPath(asset)}
              className={view === "grid" ? "top-1.5 right-1.5" : "top-1/2 right-2 -translate-y-1/2"}
              onTogglePick={() => void togglePick(asset)}
              onAddToProject={
                canAddToProject(asset)
                  ? () => addToProject({ pack: asset.pack, path: asset.path }, asset.name)
                  : undefined
              }
              onRemoveFromProject={asset.inProject ? () => setRemoving([asset]) : undefined}
            />
          </div>
        ))}
      </main>
      {layer}
      <div ref={more} />
      {SHOWCASE && showcaseRepo && (
        <footer className="flex justify-end px-4 pb-4">
          <a
            className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            href={showcaseRepo}
          >
            Get the local app · Source ↗
          </a>
        </footer>
      )}
      <AssetDetail
        asset={open}
        from={openedFrom}
        packTitle={packTitle}
        list={list}
        picked={open !== null && picked.has(assetKey(open))}
        onTogglePick={togglePick}
        project={project}
        groups={inProject?.groups ?? NO_GROUPS}
        onGroup={(id) => {
          setOpen(null);
          setTyped("");
          filter({ q: "", kind: "", pack: "", packScope: "", skeleton: "", tag: "" });
          setShowPicks(false);
          setShowProject(true);
          setGroup(id);
        }}
        onAddToProject={(asset) => addToProject({ pack: asset.pack, path: asset.path }, asset.name)}
        onRemoveFromProject={(asset) => setRemoving([asset])}
        onSkeleton={(skeleton) => {
          setOpen(null);
          setTyped("");
          filter({ q: "", kind: "", pack: "", skeleton });
        }}
        tags={catalog.tags}
        onRetag={(change) => retag(open ? [open] : [], change)}
        onUserTag={(tag) => {
          setOpen(null);
          filter({ tag });
        }}
        onTag={(tag) => {
          setOpen(null);
          setTyped(tag);
          filter({ q: tag });
        }}
        onOpen={(asset, within) => {
          if (within) setClips(within);
          setOpen(asset);
        }}
        onGenerate={(asset) => {
          const meta = generatedSound(asset);
          if (!meta) return;
          setOpen(null);
          setGenerate({
            tab: "sound",
            sound: {
              pack: asset.pack,
              prompt: meta.prompt,
              duration: meta.duration,
              stereo: meta.stereo,
            },
          });
        }}
        onSteps={({ id, kind }) => {
          setOpen(null);
          setGenerate({ tab: kind, asset: id });
        }}
        onDeleteSound={() => {
          setOpen(null);
          refreshGenerated();
        }}
        prev={step(-1)}
        next={step(1)}
        onClose={() => setOpen(null)}
      />
      {!SHOWCASE && (
        <>
          <ProjectsDialog
            open={managing}
            onOpenChange={setManaging}
            projects={projects}
            onChange={(next) => {
              // A project just added becomes the one assets are added to.
              const added = next.projects.find(
                (p) => !projects.projects.some((known) => known.name === p.name),
              );
              setProjects(next);
              if (added) chooseProject(added.name);
            }}
          />
          <AddDialog
            target={adding?.target ?? null}
            label={adding?.label ?? ""}
            canApply={projects.canApply}
            onClose={() => setAdding(null)}
            onStarted={() => {
              setAdding(null);
              setFetchOpen(true);
            }}
          />
          {removing && (
            <RemoveDialog
              assets={removing}
              project={project}
              onClose={() => setRemoving(null)}
              onRemoved={(done) => {
                setRemoving(null);
                setOpen(null);
                selection.clear();
                setRemoved({ project, ...done });
                setRemovals(removals + 1);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

// A Skeleton value reads "/Script/Engine.Skeleton'/Game/Hero/Hero_Skeleton.Hero_Skeleton'".
const skeletonName = (value: string) => value.replace(/'$/, "").split(".").at(-1);

// Icon buttons that show while hovering a card, so common actions need no detour through the details.
// The star stays visible while the asset is in the active list.
function CardActions({
  picked,
  list,
  project,
  path,
  className,
  onTogglePick,
  onAddToProject,
  onRemoveFromProject,
}: {
  picked: boolean;
  list: string;
  project: string;
  path: string;
  className: string;
  onTogglePick: () => void;
  onAddToProject?: () => void;
  /** Given for what the project has, in place of adding it. */
  onRemoveFromProject?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const hover =
    "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100";
  const pickLabel = picked ? `Remove from "${list}"` : `Add to "${list}"`;
  const action = "rounded bg-background/80 p-0.5 hover:bg-background";
  return (
    <span className={`absolute z-10 flex gap-1 ${className}`}>
      <Tip label={copied ? "Copied" : "Copy path"}>
        <button
          type="button"
          aria-label="Copy path"
          className={`${action} ${hover}`}
          onClick={() => void navigator.clipboard.writeText(path).then(() => setCopied(true))}
          onMouseLeave={() => setCopied(false)}
        >
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        </button>
      </Tip>
      {!SHOWCASE && (
        <>
          {onRemoveFromProject && (
            <Tip label={`Remove from ${project}…`}>
              <button
                type="button"
                aria-label={`Remove from ${project}`}
                className={`${action} ${hover}`}
                onClick={onRemoveFromProject}
              >
                <FolderMinus className="size-4" />
              </button>
            </Tip>
          )}
          {onAddToProject && !onRemoveFromProject && (
            <Tip label={`Add to ${project || "a project"}…`}>
              <button
                type="button"
                aria-label={`Add to ${project || "a project"}`}
                className={`${action} ${hover}`}
                onClick={onAddToProject}
              >
                <FolderPlus className="size-4" />
              </button>
            </Tip>
          )}
          <Tip label={pickLabel}>
            <button
              type="button"
              aria-label={pickLabel}
              className={`${action} ${picked ? "" : hover}`}
              onClick={onTogglePick}
            >
              <Star className={`size-4 ${picked ? "fill-primary text-primary" : ""}`} />
            </button>
          </Tip>
        </>
      )}
    </span>
  );
}

function NewListDialog({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (name: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AnchoredDialogContent className="sm:max-w-sm">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            const name = (new FormData(event.currentTarget).get("name") as string).trim();
            if (name) onCreate(name);
          }}
        >
          <DialogHeader>
            <DialogTitle>New list</DialogTitle>
            <DialogDescription>
              It becomes the active list, and stars on the cards add to it. Agents read it with
              asset-browser picks.
            </DialogDescription>
          </DialogHeader>
          <Input name="name" autoFocus placeholder="List name" autoComplete="off" />
          <DialogFooter>
            <Button type="submit">Create</Button>
          </DialogFooter>
        </form>
      </AnchoredDialogContent>
    </Dialog>
  );
}
