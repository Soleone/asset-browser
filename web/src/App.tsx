import {
  Bone,
  Bot,
  Check,
  Copy,
  FolderCheck,
  FolderMinus,
  FolderPlus,
  Import,
  Layers,
  NotebookPen,
  Package,
  PanelLeft,
  Star,
  Tag,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  addPicks,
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
  setLabels,
  setPick,
  undoRemoval,
} from "@/api";
import { AgentDock, type AgentEvent } from "@/agent/AgentDock";
import { AssetDetail } from "@/AssetDetail";
import { BrowseThumb, has3d, useBrowsePreviews } from "@/BrowsePreview";
import { useBoxSelection } from "@/box-selection";
import { initialPreviewMode } from "@/browse-preview";
import { referenceText, useAssetSelection } from "@/browse-selection";
import { KindIcon } from "@/KindIcon";
import { PackManager, packInScope, packScopeLabels } from "@/PackManager";
import { AddDialog, ProjectsDialog } from "@/Projects";
import { Facet } from "@/Facet";
import { FetchActivity, useFetchActivity } from "@/FetchActivity";
import { FloatingBar } from "@/FloatingBar";
import { GroupParts } from "@/GroupParts";
import { LabelsDialog, type NewLabel, shownLabel } from "@/Labels";
import { ListControl, ListMenu } from "@/ListControl";
import { partsOf } from "@/project-nav";
import { RemoveDialog } from "@/RemoveDialog";
import { Generate, type GeneratePlace } from "@/Generate";
import { activity } from "@/activity";
import { ActivityPanel } from "@/ActivityPanel";
import { useMeshJobs } from "@/mesh-jobs";
import { useSoundJobs } from "@/sound-jobs";
import { DEFAULT_IN, SEARCH_ALL, SearchIn } from "@/SearchIn";
import { Sidebar } from "@/Sidebar";
import { ImportDialog } from "@/Import";
import { ViewMenu } from "@/ViewMenu";
import { StepDot } from "@/Steps";
import { TagFilter, TagsDialog } from "@/Tags";
import { Clipped, IconButton, Tip } from "@/Tip";
import { ThemePicker } from "@/components/soleone/theme-picker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AnchoredDialogContent } from "@/components/variants/dialog";

const NO_PROJECT = "no-project";
const NO_GROUPS: ProjectScan["groups"] = [];
const MANAGE_PROJECTS = "manage-projects";
const NO_FILTERS = {
  q: "",
  kind: "",
  pack: "",
  packScope: "",
  skeleton: "",
  composites: "",
  in: "",
  tag: "",
  ids: "",
  labeled: "",
};
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
// Below this width the sidebar opens over the results. Matches the lg breakpoint.
const wide = matchMedia("(min-width: 64rem)");
const sidebarAtStart = () => wide.matches && localStorage.sidebar !== "closed";
const params = new URLSearchParams(location.search);
const lastGenerateTab = () =>
  (localStorage.getItem("generateTab") ?? "prop") as GeneratePlace["tab"];
const showcaseRepo = (showcase as { repo?: string }).repo;

export function App() {
  const [catalog, setCatalog] = useState<Catalog>({
    packs: [],
    kinds: [],
    lists: [],
    tags: [],
    labels: [],
  });
  const [query, setQuery] = useState({
    q: params.get("q") ?? "",
    kind: params.get("kind") ?? "",
    pack: params.get("pack") ?? "",
    packScope: SHOWCASE ? "" : (params.get("packScope") ?? ""),
    skeleton: params.get("skeleton") ?? "",
    composites: params.get("composites") ?? "",
    in: params.get("in") ?? "",
    tag: params.get("tag") ?? "",
    ids: params.get("ids") ?? "",
    labeled: SHOWCASE ? "" : (params.get("labeled") ?? ""),
  });
  const [view, setView] = useState<"grid" | "list">(localStorage.view === "list" ? "list" : "grid");
  const [autoplay, setAutoplay] = useState(localStorage.autoplay !== "off");
  const [previewMode, setPreviewMode] = useState(() =>
    initialPreviewMode(localStorage.getItem("previewMode"), SHOWCASE || reducedMotion()),
  );
  const [typed, setTyped] = useState(query.q);
  const [list, setList] = useState(params.get("list") || localStorage.list || "favorites");
  const [sidebar, setSidebar] = useState(sidebarAtStart);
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
  const [listed, setListed] = useState("");
  const dragged = useRef<{ pack: string; path: string }[]>([]);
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
  const [importOpen, setImportOpen] = useState(false);
  const [generate, setGenerate] = useState(!SHOWCASE && params.get("view") === "generate");
  // Generate stays mounted from its first visit on, so its forms and unpicked sounds survive browsing.
  const [generatePlace, setGeneratePlace] = useState<GeneratePlace | null>(() =>
    generate ? { tab: lastGenerateTab() } : null,
  );
  const goInGenerate = (change: Partial<GeneratePlace>) => {
    if (change.tab) localStorage.setItem("generateTab", change.tab);
    setGeneratePlace((place) => ({ tab: lastGenerateTab(), ...place, ...change }));
  };
  const openGenerate = (change: Partial<GeneratePlace> = {}) => {
    goInGenerate(change);
    setGenerate(true);
  };
  const [soundOpened, setSoundOpened] = useState(false);
  if (generatePlace?.tab === "sound" && !soundOpened) setSoundOpened(true);
  const sounds = useSoundJobs(soundOpened);
  const meshes = useMeshJobs(!SHOWCASE);
  const [tagging, setTagging] = useState(false);
  const [labeling, setLabeling] = useState(false);
  // The filters wrap onto a second line when they get long, and what sticks below them moves along.
  const header = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() =>
      document.documentElement.style.setProperty(
        "--header-height",
        `${header.current!.offsetHeight}px`,
      ),
    );
    observer.observe(header.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const onWidth = () => setSidebar(sidebarAtStart());
    wide.addEventListener("change", onWidth);
    return () => wide.removeEventListener("change", onWidth);
  }, []);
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

  const addToList = async (name: string, assets: { pack: string; path: string }[]) => {
    const added = (await addPicks(name, assets)).reduce((sum, pack) => sum + pack.added, 0);
    setListed(added ? `Added ${added.toLocaleString()} to "${name}"` : `Already in "${name}"`);
    await Promise.all([refreshPicks(), showPicks && load()]);
  };

  // Only the changed assets' tags, labels and agent text change, so an open preview doesn't reload.
  const retag = async (assets: Asset[], change: TagChange) => {
    applyTags(await changeTags(assets, change));
  };
  const applyTags = ({ tags, results }: Omit<Extract<AgentEvent, { type: "tags" }>, "type">) => {
    setCatalog((c) => ({ ...c, tags }));
    showChanged(results);
  };
  const relabel = async (changes: NewLabel[]) => {
    const { labels, results } = await setLabels(activeProject, changes);
    setCatalog((c) => ({ ...c, labels }));
    showChanged(results);
  };
  const showChanged = (
    results: Pick<Asset, "pack" | "path" | "userTags" | "labels" | "text">[],
  ) => {
    const changed = new Map(results.map((asset) => [assetKey(asset), asset]));
    const update = (asset: Asset) => {
      const now = changed.get(assetKey(asset));
      return now ? { ...asset, userTags: now.userTags, labels: now.labels, text: now.text } : asset;
    };
    setPage((p) => ({ ...p, results: p.results.map(update) }));
    setClips((c) => c.map(update));
    setOpen((o) => o && update(o));
  };
  const followAgent = (event: AgentEvent) => {
    if (event.type === "tags") return applyTags(event);
    if (event.type === "list") {
      void refreshPicks();
      if (showPicks && event.list === list) void load();
      return;
    }
    setOpen(null);
    setGenerate(false);
    setShowProject(false);
    setTyped(event.query.q);
    // The agent's search also looks for similar meaning, which the search field leaves out by default.
    setQuery({ ...NO_FILTERS, ...event.query, in: event.query.q && SEARCH_ALL });
    if (event.list) chooseList(event.list);
    setShowPicks(Boolean(event.list));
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

  const toggleSidebar = () => {
    if (wide.matches) localStorage.sidebar = sidebar ? "closed" : "open";
    setSidebar(!sidebar);
  };
  // An empty id is the whole project.
  const browseProject = (inThis: boolean, id = "") => {
    // Assets of the place just left could otherwise be selected under the new one's name while it loads.
    if (inThis !== showProject || id !== groupId) setPage({ results: [], nextOffset: null });
    setShowProject(inThis);
    setGroup(id);
    selection.clear();
    setListed("");
    scrollTo(0, 0);
    if (!wide.matches) setSidebar(false);
  };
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
  const listNames = [...new Set([list, ...catalog.lists.map((l) => l.list)])].sort((a, b) =>
    a.localeCompare(b),
  );
  const counts = Object.fromEntries(catalog.lists.map((l) => [l.list, l.assets]));
  const lists = listNames.map((name) => ({ list: name, assets: counts[name] ?? 0 }));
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
    setGenerate(false);
    setTyped("");
    setShowPicks(false);
    setShowProject(false);
    filter({ q: "", pack, kind, packScope: "", tag: "", skeleton: "", ids: "", labeled: "" });
    void loadCatalog()
      .then(applyCatalog)
      .catch(() => {});
  };
  const browsePacks = (scope: PackScope, pack: string) => {
    filter({ packScope: scope === "all" ? "" : scope, pack });
    setManagingPacks(false);
  };
  const projectItems = [
    { value: NO_PROJECT, label: "No project" },
    ...projects.projects.map((p) => ({ value: p.name, label: p.name })),
    { value: MANAGE_PROJECTS, label: "Manage projects…" },
  ];
  const resultCount = `${page.results.length}${page.nextOffset ? "+" : ""} ${page.results.length === 1 && !page.nextOffset ? "asset" : "assets"}`;
  const reading = showProject && !inProject && !page.error;
  const place = activeGroup?.name ?? (showProject ? project : "");
  const parted =
    Boolean(groupId) && partsOf(inProject?.groups ?? NO_GROUPS, groupId.split("/")[0]).length > 0;
  const uncataloged = showProject && !activeGroup ? (inProject?.uncataloged ?? 0) : 0;
  const undoable = removed && removed.project === activeProject ? removed : null;

  const app = (
    <div className="flex min-h-svh flex-col">
      <header
        ref={header}
        className="sticky top-0 z-30 flex min-h-12 flex-wrap items-center gap-2 border-b bg-background px-2 py-1.5"
      >
        {!SHOWCASE && !generate && (
          <IconButton
            label={sidebar ? "Hide the sidebar" : "Show the sidebar"}
            aria-pressed={sidebar}
            onClick={toggleSidebar}
          >
            <PanelLeft />
          </IconButton>
        )}
        <button
          type="button"
          className={`px-1 font-heading font-medium ${SHOWCASE ? "" : "max-2xl:hidden"}`}
          onClick={() => {
            setOpen(null);
            setGenerate(false);
            setTyped("");
            setShowPicks(false);
            setShowProject(false);
            setQuery(NO_FILTERS);
          }}
        >
          Asset Browser
        </button>
        {SHOWCASE && (
          <p className="text-xs text-muted-foreground max-sm:order-last max-sm:w-full">
            Read-only showcase · Original sample assets and hand-written labels
          </p>
        )}
        {!SHOWCASE && (
          <Tabs
            value={generate ? "generate" : "browse"}
            onValueChange={(next) => {
              if (next === "generate") return openGenerate();
              refreshGenerated();
              setGenerate(false);
            }}
          >
            <TabsList aria-label="Workspace">
              <TabsTrigger value="browse">Browse</TabsTrigger>
              <TabsTrigger value="generate">Generate</TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        <div
          role="group"
          aria-label="Asset filters"
          className={`min-w-0 flex-1 flex-wrap items-center gap-2 max-md:order-last max-md:w-full max-md:flex-none ${generate ? "hidden" : "flex"}`}
        >
          <ButtonGroup className="min-w-40 flex-1 sm:max-w-96" aria-label="Asset search">
            <Input
              ref={search}
              type="search"
              aria-label="Search assets"
              placeholder={
                SHOWCASE
                  ? "Search sample assets…"
                  : `Search in ${showPicks ? list : place || "everything"}…`
              }
              autoComplete="off"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
            <SearchIn value={query.in} onChange={(fields) => filter({ in: fields })} />
          </ButtonGroup>
          <Facet
            label="Kinds"
            icon={Layers}
            items={kindItems}
            countNote={
              [
                kindCounts && "Counts ignore search words and selected kinds.",
                activeGroup && !query.kind && "Textures and materials show here only when chosen.",
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
            value={query.kind}
            onChange={(kind) => filter({ kind })}
          />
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
          {catalog.tags.length > 0 && (
            <TagFilter tags={catalog.tags} value={query.tag} onChange={(tag) => filter({ tag })} />
          )}
          {(catalog.labels.length > 0 || query.labeled) && (
            <Tip label="Only labeled">
              <Button
                variant={query.labeled ? "secondary" : "outline"}
                size="icon"
                aria-label="Only labeled"
                aria-pressed={Boolean(query.labeled)}
                onClick={() => filter({ labeled: query.labeled ? "" : "1" })}
              >
                <NotebookPen />
              </Button>
            </Tip>
          )}
          {!SHOWCASE && (
            <ListControl
              lists={lists}
              list={list}
              only={showPicks}
              project={activeProject}
              onOnly={() => setShowPicks(!showPicks)}
              onChoose={chooseList}
              onNew={() => setNaming(true)}
              onAddToProject={() => addToProject({ list }, `list "${list}"`)}
              onDropAssets={() => dragged.current.length && void addToList(list, dragged.current)}
            />
          )}
        </div>
        <div className="ml-auto flex items-center gap-1" role="group" aria-label="Workspace tools">
          {!generate && (
            <>
              <p
                role="status"
                className="px-1 text-sm whitespace-nowrap text-muted-foreground tabular-nums max-lg:hidden"
              >
                {reading
                  ? `Reading ${project}…`
                  : page.kindCounts || page.error
                    ? resultCount
                    : "Loading…"}
              </p>
              <ViewMenu
                layout={view}
                previews={previewMode}
                composites={!query.composites}
                autoplay={autoplay}
                onLayout={chooseView}
                onPreviews={(value) => {
                  localStorage.setItem("previewMode", value);
                  setPreviewMode(initialPreviewMode(value, reducedMotion()));
                }}
                onComposites={(on) => filter({ composites: on ? "" : "hidden" })}
                onAutoplay={toggleAutoplay}
              />
            </>
          )}
          {!SHOWCASE && (
            <>
              <Button variant="ghost" aria-label="Import" onClick={() => setImportOpen(true)}>
                <Import data-icon="inline-start" />
                <span className="max-2xl:hidden">Import</span>
              </Button>
              <ActivityPanel
                jobs={activity(meshes.state, sounds.state?.jobs ?? [], jobs)}
                onOpen={async (target) => {
                  if (target === "fetches") return setFetchOpen(true);
                  if ("pack" in target) return setOpen(await loadAsset(target.pack, target.path));
                  openGenerate({ asset: undefined, ...target });
                }}
                refresh={meshes.refresh}
              />
            </>
          )}
          <ThemePicker />
        </div>
      </header>
      {!SHOWCASE && (
        <>
          <NewListDialog open={naming} onOpenChange={setNaming} onCreate={makeList} />
          <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
          <TagsDialog
            assets={selectedAssets}
            known={catalog.tags}
            open={tagging}
            onOpenChange={setTagging}
            onChange={(change) => retag(selectedAssets, change)}
          />
          <LabelsDialog
            assets={selectedAssets}
            project={activeProject}
            known={catalog.labels}
            open={labeling}
            onOpenChange={setLabeling}
            onChange={relabel}
          />
        </>
      )}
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
      <div className="flex flex-1">
        {!SHOWCASE && !generate && sidebar && (
          <>
            <div
              aria-hidden="true"
              className="fixed inset-0 z-20 bg-background/60 lg:hidden"
              onClick={() => setSidebar(false)}
            />
            <aside className="sticky top-(--header-height) z-20 h-[calc(100svh-var(--header-height))] w-60 shrink-0 border-r bg-background max-lg:fixed max-lg:bottom-0 max-lg:left-0 max-lg:shadow-lg">
              <Sidebar
                projects={projectItems}
                project={activeProject || NO_PROJECT}
                assets={inProject?.assets}
                groups={inProject?.groups ?? NO_GROUPS}
                showProject={showProject}
                group={groupId}
                onEverything={() => browseProject(false)}
                onProject={chooseProject}
                onGroup={(id) => browseProject(true, id)}
              />
            </aside>
          </>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {parted && !generate && (
            <div className="z-10 border-b bg-background px-4 py-2 sm:sticky sm:top-(--header-height)">
              <GroupParts
                groups={inProject?.groups ?? NO_GROUPS}
                value={groupId}
                onChange={(id) => browseProject(true, id)}
              />
            </div>
          )}
          {!generate && (page.error || query.skeleton || query.ids || uncataloged > 0) && (
            <div className="flex flex-wrap items-center gap-3 px-4 pt-3 text-sm text-muted-foreground">
              {page.error && <p role="alert">{page.error}</p>}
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
              {query.ids && (
                <Badge
                  variant="secondary"
                  render={<button type="button" onClick={() => filter({ ids: "" })} />}
                >
                  <Bot />
                  Chosen by the agent
                  <X />
                </Badge>
              )}
              {uncataloged > 0 && (
                <p>{uncataloged.toLocaleString()} other project files aren’t in the catalog</p>
              )}
            </div>
          )}
          {generatePlace && (
            <Generate
              visible={generate}
              place={generatePlace}
              onPlace={goInGenerate}
              meshes={meshes}
              sounds={soundOpened ? sounds : undefined}
              onOpen={setOpen}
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
              <svg
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-2 size-full"
              >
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
            {!SHOWCASE && page.kindCounts && !page.results.length && (
              <div className="col-span-full flex flex-col items-center gap-3 py-12 text-sm text-muted-foreground">
                {showPicks ? `Nothing from "${list}" matches here.` : "Nothing here matches."}
                {showPicks && showProject && (
                  <Button variant="outline" onClick={() => browseProject(false)}>
                    Show "{list}" in everything
                  </Button>
                )}
              </div>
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
                    dragged.current = selection.keys.has(assetKey(asset))
                      ? selection.assets
                      : [asset];
                    event.dataTransfer.clearData();
                    event.dataTransfer.effectAllowed = "copy";
                    event.dataTransfer.setData(
                      "text/plain",
                      selection.keys.has(assetKey(asset)) ? selection.text : referenceText([asset]),
                    );
                  }}
                  onDragEnd={() => {
                    dragged.current = [];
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
                    {asset.inProject && !showProject && (
                      <span className="size-5 rounded bg-background/80 p-0.5">
                        <FolderCheck aria-label={`In ${activeProject}`} className="size-full" />
                      </span>
                    )}
                  </span>
                  <div
                    className={
                      view === "list" ? "w-16 shrink-0 overflow-hidden rounded-md" : undefined
                    }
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
                      <CardLabel asset={asset} project={activeProject} className="px-2 pb-2" />
                    </>
                  ) : (
                    <>
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="font-medium break-all">{asset.name}</span>
                        <CardLabel asset={asset} project={activeProject} />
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
                <SelectBox
                  name={asset.name}
                  selected={selection.keys.has(assetKey(asset))}
                  onSelect={(range) => selection.select(asset, range)}
                />
                <CardActions
                  picked={picked.has(assetKey(asset))}
                  list={list}
                  project={project}
                  path={assetCopyPath(asset)}
                  className={
                    view === "grid" ? "top-1.5 right-1.5" : "top-1/2 right-2 -translate-y-1/2"
                  }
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
          <div ref={more} />
          {!generate && (selection.count > 0 || undoable || listed) && (
            <FloatingBar>
              {undoable && (
                <>
                  <span role="status">
                    {undoable.error ??
                      `Moved ${undoable.files.toLocaleString()} ${undoable.files === 1 ? "file" : "files"} out of ${undoable.project}`}
                  </span>
                  <Button variant="outline" size="sm" onClick={() => void undo()}>
                    Undo
                  </Button>
                  <IconButton label="Dismiss" size="icon-sm" onClick={() => setRemoved(null)}>
                    <X />
                  </IconButton>
                </>
              )}
              {undoable && selection.count > 0 && <Separator orientation="vertical" />}
              {selection.count > 0 && (
                <>
                  <span role="status" className="pr-1 tabular-nums">
                    {selection.count.toLocaleString()} selected
                  </span>
                  {(showProject || query.labeled) &&
                    (selection.count < page.results.length || page.nextOffset !== null) && (
                      <Button variant="ghost" size="sm" onClick={() => void selectAll()}>
                        Select all
                      </Button>
                    )}
                  <Button variant="ghost" size="sm" onClick={() => void selection.copy()}>
                    <Copy data-icon="inline-start" />
                    Copy references
                  </Button>
                  {!SHOWCASE && (
                    <>
                      <ButtonGroup aria-label="Add to a list">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void addToList(list, selection.assets)}
                        >
                          <Star data-icon="inline-start" />
                          Add to {list}
                        </Button>
                        <ListMenu
                          title="Add to"
                          lists={lists}
                          trigger={
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label="Add to another list"
                            />
                          }
                          onChoose={(name) => void addToList(name, selection.assets)}
                        />
                      </ButtonGroup>
                      <Button variant="ghost" size="sm" onClick={() => setTagging(true)}>
                        <Tag data-icon="inline-start" />
                        Tag…
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => (activeProject ? setLabeling(true) : setManaging(true))}
                      >
                        <NotebookPen data-icon="inline-start" />
                        Label…
                      </Button>
                      {selectedAssets.length === selection.count &&
                        selectedAssets.every((asset) => asset.inProject) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setRemoving(selectedAssets)}
                          >
                            <FolderMinus data-icon="inline-start" />
                            Remove from {project}…
                          </Button>
                        )}
                    </>
                  )}
                </>
              )}
              {(listed || selection.copyStatus) && (
                <span role="status" className="px-1 text-muted-foreground">
                  {listed || selection.copyStatus}
                </span>
              )}
              {selection.syncFailed && (
                <span role="status" className="text-destructive">
                  Selection not synced to CLI
                </span>
              )}
              {(selection.count > 0 || listed) && (
                <IconButton
                  label={selection.count > 0 ? "Clear selection" : "Dismiss"}
                  size="icon-sm"
                  onClick={() => {
                    selection.clear();
                    setListed("");
                  }}
                >
                  <X />
                </IconButton>
              )}
            </FloatingBar>
          )}
        </div>
      </div>
      {layer}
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
        project={activeProject}
        projectItems={projectItems}
        onProject={chooseProject}
        labels={catalog.labels}
        onLabel={relabel}
        groups={inProject?.groups ?? NO_GROUPS}
        onGroup={(id) => {
          setOpen(null);
          setTyped("");
          filter({
            q: "",
            kind: "",
            pack: "",
            packScope: "",
            skeleton: "",
            tag: "",
            ids: "",
            labeled: "",
          });
          setShowPicks(false);
          setShowProject(true);
          setGroup(id);
        }}
        onAddToProject={(asset) => addToProject({ pack: asset.pack, path: asset.path }, asset.name)}
        onRemoveFromProject={(asset) => setRemoving([asset])}
        onSkeleton={(skeleton) => {
          setOpen(null);
          setTyped("");
          filter({ q: "", kind: "", pack: "", ids: "", skeleton });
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
          openGenerate({
            tab: "sound",
            asset: undefined,
            sound: {
              askedAt: Date.now(),
              pack: asset.pack,
              prompt: meta.prompt,
              duration: meta.duration,
            },
          });
        }}
        onSteps={({ id, kind }) => {
          setOpen(null);
          openGenerate({ tab: kind, asset: id });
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
  if (SHOWCASE) return app;
  return (
    <AgentDock
      onOpenAsset={(pack, path) => void loadAsset(pack, path).then(setOpen)}
      onEvent={followAgent}
      meshes={meshes.state}
      onGenerating={({ type }) => {
        // Activity only follows sounds once there are any.
        if (type === "sound") setSoundOpened(true);
        else void meshes.refresh();
      }}
      onShowGenerated={({ type, pack }) => {
        setOpen(null);
        if (type === "sound") browseGenerated(pack!);
        else openGenerate({ tab: type, asset: undefined });
      }}
    >
      {app}
    </AgentDock>
  );
}

// A Skeleton value reads "/Script/Engine.Skeleton'/Game/Hero/Hero_Skeleton.Hero_Skeleton'".
const skeletonName = (value: string) => value.replace(/'$/, "").split(".").at(-1);

// Covers the kind icon while hovering a card and while the asset is selected.
function SelectBox({
  name,
  selected,
  onSelect,
}: {
  name: string;
  selected: boolean;
  onSelect: (range: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      aria-label={`Select ${name}`}
      onClick={(event) => onSelect(event.shiftKey)}
      className={`absolute top-1.5 left-1.5 z-10 size-5 rounded border p-0.5 ${
        selected
          ? "border-primary bg-primary text-primary-foreground"
          : "border-muted-foreground bg-background text-transparent opacity-0 group-hover:opacity-100 hover:text-muted-foreground focus-visible:opacity-100"
      }`}
    >
      <Check className="size-full" />
    </button>
  );
}

// What an asset is for in the chosen project. A label from another project is muted and names it.
function CardLabel({
  asset,
  project,
  className = "",
}: {
  asset: Asset;
  project: string;
  className?: string;
}) {
  const shown = shownLabel(asset, project);
  if (!shown) return null;
  const own = shown.project === project;
  return (
    <span
      className={`flex min-w-0 items-center gap-1 text-xs ${own ? "" : "text-muted-foreground"} ${className}`}
    >
      <NotebookPen aria-label="Label" className="size-3 shrink-0" />
      <Clipped text={own ? shown.label : `${shown.project}: ${shown.label}`} />
    </span>
  );
}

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
