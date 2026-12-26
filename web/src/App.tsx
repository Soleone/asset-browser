import {
  Bone,
  Bot,
  Copy,
  FolderMinus,
  Import,
  Layers,
  NotebookPen,
  Package,
  PanelLeft,
  Settings as SettingsIcon,
  Star,
  Tag,
  X,
} from "lucide-react";
import {
  type ComponentProps,
  type RefObject,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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
  assetKey,
  changeTags,
  createList,
  generatedMesh,
  generatedSound,
  lastMesh,
  loadCatalog,
  loadAsset,
  loadPicks,
  changeProjects,
  loadProjects,
  loadScene,
  lastProjectScan,
  scanProject,
  searchAssets,
  selectAnimationMesh,
  savePackPreference,
  setLabels,
  setPick,
  undoRemoval,
  savePersonas,
} from "@/api";
import { AgentDock, type AgentEvent } from "@/agent/AgentDock";
import { AssetCard, useCardHandlers } from "@/AssetCard";
import type { AssetHandlers } from "@/AssetAbout";
import { BrowsePreviewLayer } from "@/BrowsePreview";
import { useCardSize } from "@/CardSize";
import { CharacterBar, type Side } from "@/CharacterBar";
import { useBoxSelection } from "@/box-selection";
import { initialPreviewMode } from "@/browse-preview";
import { referenceText, useAssetSelection } from "@/browse-selection";
import { packInScope, packScopeLabels } from "@/pack-scope";
import {
  type Brief,
  type Layer,
  type Library,
  type Personas,
  openPersonas,
  projectBriefs,
  saveBrief,
} from "@/direction";
import { Facet } from "@/Facet";
import { FetchActivity, useFetchActivity } from "@/FetchActivity";
import { FloatingBar } from "@/FloatingBar";
import { GroupParts } from "@/GroupParts";
import { LabelsDialog, type NewLabel } from "@/Labels";
import { ListControl, ListMenu } from "@/ListControl";
import { partsOf } from "@/project-nav";
import type { GeneratePlace } from "@/Generate";
import { ActivityPanel } from "@/ActivityPanel";
import { useMeshJobs } from "@/mesh-jobs";
import { useSoundJobs } from "@/sound-jobs";
import { DEFAULT_IN, SEARCH_ALL, SearchIn } from "@/SearchIn";
import { Sidebar } from "@/Sidebar";
import type { SettingsTab } from "@/Settings";
import { useImportFeed, useImportSummary } from "@/import-job";
import { ViewMenu } from "@/ViewMenu";
import { TagFilter, TagsDialog } from "@/Tags";
import { IconButton, Tip } from "@/Tip";
import { ThemePicker } from "@/components/soleone/theme-picker";

const AssetDetail = lazy(() => import("@/AssetDetail").then((m) => ({ default: m.AssetDetail })));
const CharacterPage = lazy(() =>
  import("@/CharacterPage").then((m) => ({ default: m.CharacterPage })),
);
const PackManager = lazy(() => import("@/PackManager").then((m) => ({ default: m.PackManager })));
const ProjectsDialog = lazy(() =>
  import("@/Projects").then((m) => ({ default: m.ProjectsDialog })),
);
const AddDialog = lazy(() => import("@/Projects").then((m) => ({ default: m.AddDialog })));
const RemoveDialog = lazy(() =>
  import("@/RemoveDialog").then((m) => ({ default: m.RemoveDialog })),
);
const Generate = lazy(() => import("@/Generate").then((m) => ({ default: m.Generate })));
const ImportDialog = lazy(() => import("@/Import").then((m) => ({ default: m.ImportDialog })));
const Settings = lazy(() => import("@/Settings").then((m) => ({ default: m.Settings })));
const Welcome = lazy(() => import("@/Welcome").then((m) => ({ default: m.Welcome })));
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

type Page = {
  results: Asset[];
  nextOffset: number | null;
  kindCounts?: Record<string, number>;
  error?: string;
};
type AssetRef = { pack: string; path: string };
/** The character shown in place of the results. */
type Shown = { asset: Asset; clip: AssetRef | null; side: Side };
const hasMedia = (asset: Asset, role: Asset["media"][number]["role"]) =>
  asset.media.some((entry) => entry.role === role);
/** What opens as a character's page. A creature with animations in its own file has a popup, as does the rest. */
const hasPage = (asset: Asset) =>
  asset.kind === "skeletal-mesh"
    ? hasMedia(asset, "model") && !Object.keys(generatedMesh(asset)?.clips ?? {}).length
    : asset.kind === "animation" && hasMedia(asset, "animation");

/** The counts cover every result, so they also tell of one added or gone further down. */
const startsWith = (page: Page, first: Omit<Page, "error">) =>
  JSON.stringify([page.results.slice(0, first.results.length), page.kindCounts]) ===
  JSON.stringify([first.results, first.kindCounts]);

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
    labeled: params.get("labeled") ?? "",
  });
  const [view, setView] = useState<"grid" | "list">(localStorage.view === "list" ? "list" : "grid");
  const [autoplay, setAutoplay] = useState(localStorage.autoplay !== "off");
  const [previewMode, setPreviewMode] = useState(() =>
    initialPreviewMode(localStorage.getItem("previewMode"), reducedMotion()),
  );
  const [list, setList] = useState(params.get("list") || localStorage.list || "favorites");
  const [sidebar, setSidebar] = useState(sidebarAtStart);
  const [naming, setNaming] = useState(false);
  const [showPicks, setShowPicks] = useState(params.get("only") === "1");
  const [page, setPage] = useState<Page>({ results: [], nextOffset: null });
  const selection = useAssetSelection(page.results);
  const { box, pointerHandlers } = useBoxSelection(selection.replace);
  const [listed, setListed] = useState("");
  const dragged = useRef<{ pack: string; path: string }[]>([]);
  const [picked, setPicked] = useState(new Set<string>());
  const [open, setOpen] = useState<Asset | null>(null);
  const [openedFrom, setOpenedFrom] = useState<DOMRect | null>(null);
  const [character, setCharacter] = useState<Shown | null>(null);
  const [cardsElement, cards] = useState<HTMLElement | null>(null);
  const cardSize = useCardSize("cardSize", cardsElement);
  const hoverRef = useRef<(key: string | null) => void>(() => {});
  const [projects, setProjects] = useState<Projects>({ projects: [], canApply: false });
  const [project, setProject] = useState<string>(
    params.get("project") ?? localStorage.project ?? "",
  );
  const [personas, setPersonas] = useState<Personas>({ revision: 0, active: "", records: [] });
  const [showProject, setShowProject] = useState(params.has("project"));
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
  const [generate, setGenerate] = useState(params.get("view") === "generate");
  const [settings, setSettings] = useState(!SHOWCASE && params.get("view") === "settings");
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("agent");
  // Generate stays mounted from its first visit on, so its forms and unpicked sounds survive browsing.
  const [generatePlace, setGeneratePlace] = useState<GeneratePlace | null>(() =>
    generate ? { tab: lastGenerateTab() } : null,
  );
  const goInGenerate = (change: Partial<GeneratePlace>) => {
    if (change.tab) localStorage.setItem("generateTab", change.tab);
    setGeneratePlace((place) => ({ tab: lastGenerateTab(), ...place, ...change }));
  };
  // Both views scroll the page, so each switch puts Browse back where it was left.
  // Deferring past commit avoids forcing synchronous scroll/layout while WebView2 toggles hidden views.
  const browsedTo = useRef(0);
  const onPage = character !== null;
  useEffect(() => {
    const top = generate || settings || onPage ? 0 : browsedTo.current;
    const frame = requestAnimationFrame(() => scrollTo(0, top));
    return () => cancelAnimationFrame(frame);
  }, [generate, settings, onPage]);
  const keepPlace = () => {
    if (!generate && !settings && !character) browsedTo.current = scrollY;
  };
  const browseAnew = () => {
    browsedTo.current = 0;
    setCharacter(null);
    setGenerate(false);
    setSettings(false);
  };
  const openGenerate = (change: Partial<GeneratePlace> = {}) => {
    keepPlace();
    goInGenerate(change);
    setGenerate(true);
    setSettings(false);
  };
  const toggleSettings = () => {
    keepPlace();
    setSettingsTab("agent");
    setSettings(!settings);
  };
  const openSettings = (tab: SettingsTab) => {
    keepPlace();
    setSettingsTab(tab);
    setSettings(true);
  };
  // Before the catalog has anything, Browse says how to get something into it.
  const [empty, setEmpty] = useState(false);
  const welcome = empty && !SHOWCASE;
  const browsing = !generate && !settings;
  const listing = browsing && !character;
  const [soundOpened, setSoundOpened] = useState(false);
  if (generatePlace?.tab === "sound" && !soundOpened) setSoundOpened(true);
  const sounds = useSoundJobs(soundOpened);
  const meshes = useMeshJobs(sounds.state?.jobs.some(({ endedAt }) => !endedAt) ?? false);
  const refreshMeshes = meshes.refresh;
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
    async (offset = 0, { limit, keepSame }: { limit?: number; keepSame?: boolean } = {}) => {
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
        setPage((prev) =>
          // A new page object, so the end is watched again if this aborted loading more.
          keepSame && startsWith(prev, next)
            ? { ...prev }
            : {
                results: offset ? [...prev.results, ...next.results] : next.results,
                nextOffset: next.nextOffset,
                kindCounts: offset ? prev.kindCounts : next.kindCounts,
              },
        );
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
    // Hidden results leave the end in view, which would load the whole catalog behind Generate.
    if (!listing || !more.current) return;
    // A busy page can report leaving and coming back at once; only the last says where the end is now.
    const observer = new IntersectionObserver(
      (entries) => entries.at(-1)!.isIntersecting && loadMore(),
      { rootMargin: "800px" },
    );
    observer.observe(more.current);
    return () => observer.disconnect();
  }, [loadMore, listing]);
  const index =
    open && !character ? page.results.findIndex((a) => assetKey(a) === assetKey(open)) : -1;
  useEffect(() => {
    if (index >= 0 && index >= page.results.length - 2) loadMore();
  }, [index, page.results.length, loadMore]);
  // Assets opened from a list in the popup step through that list instead of the results.
  const [within, setWithin] = useState<Asset[]>([]);
  /** The next asset that opens in the popup too. */
  const step = (by: 1 | -1) => {
    if (!open) return null;
    const inList = within.findIndex((a) => assetKey(a) === assetKey(open));
    const [among, at] = inList >= 0 ? [within, inList] : [page.results, index];
    if (at < 0) return null;
    const rest = by > 0 ? among.slice(at + 1) : among.slice(0, at).reverse();
    return rest.find((asset) => !hasPage(asset)) ?? null;
  };
  const showCharacter = (next: Shown) => {
    keepPlace();
    // Cards and stepping play on it from here on.
    selectAnimationMesh(assetKey(next.asset));
    setOpen(null);
    setGenerate(false);
    setSettings(false);
    setCharacter(next);
  };
  const openAsset = async (asset: Asset, from: DOMRect | null = null) => {
    if (hasPage(asset)) {
      if (asset.kind === "skeletal-mesh")
        return showCharacter({
          asset,
          clip: character?.clip ?? null,
          side: character?.side ?? "model",
        });
      const { mesh } = await loadScene(asset, character ? assetKey(character.asset) : lastMesh());
      const { pack, path } = asset;
      if (mesh)
        return showCharacter({
          asset: await loadAsset(mesh.pack, mesh.path),
          clip: { pack, path },
          side: "animations",
        });
    }
    setOpenedFrom(from);
    setOpen(asset);
  };

  const applyCatalog = useCallback((next: Catalog) => {
    setEmpty(!next.packs.some(({ assets }) => assets));
    setCatalog((prev) => ({ ...next, lists: prev.lists.length ? prev.lists : next.lists }));
  }, []);
  useEffect(() => {
    void loadCatalog().then(applyCatalog);
  }, [applyCatalog]);
  useEffect(() => {
    const request = new AbortController();
    void refreshPicks(request.signal).catch((error) => {
      if (!request.signal.aborted) throw error;
    });
    return () => request.abort();
  }, [refreshPicks]);
  useEffect(() => {
    void loadProjects().then((next) => {
      setProjects(next);
      if (SHOWCASE) setProject((chosen) => chosen || next.projects[0].name);
      // A linked project may have been removed from the list.
      if (!next.projects.some((p) => p.name === params.get("project"))) setShowProject(false);
    });
    if (!SHOWCASE) void openPersonas().then(setPersonas);
  }, []);
  useEffect(() => {
    // The whole catalog would flash by before the project has been read.
    if (showProject && !inProject) return;
    void load();
    return () => pendingPage.current?.abort();
  }, [load, showProject, inProject]);
  const importSummary = useImportSummary(!SHOWCASE);
  // While there is nothing to browse, the first files ready open the library. After that a pack or the end of a run adds to it.
  const brought = empty ? importSummary.folderFiles : importSummary.imported;
  const importEnded = importSummary.endedAt;
  const importSeenWhenOpened = useRef<{ brought: number; endedAt: number | undefined } | null>(
    null,
  );
  const showBrought = useEffectEvent(() => {
    void loadCatalog().then(applyCatalog, () => {});
    // Results someone is looking at stay as they are.
    if (!page.results.length) void load();
  });
  useEffect(() => {
    if (brought || importEnded) showBrought();
  }, [brought, importSummary.imported, importEnded]);
  const [undescribed, setUndescribed] = useState(localStorage.agentHint !== "dismissed");
  const refreshSettings = useCallback(() => {
    void loadProjects().then(setProjects, () => {});
    void loadCatalog().then(applyCatalog, () => {});
    void refreshMeshes();
  }, [applyCatalog, refreshMeshes]);
  // The open asset is in the URL as its pack and path, so a copied URL opens it again.
  useEffect(() => {
    const folderAsset = open && typeof open.metadata.file === "string";
    const asset = open ? (folderAsset ? open.path : open.pack + open.path) : "";
    const p = new URLSearchParams(
      Object.entries({
        ...query,
        list,
        only: showPicks ? "1" : "",
        project: showProject ? project : "",
        group: showProject ? group : "",
        asset,
        assetPack: folderAsset ? open.pack : "",
        character: character?.asset.path ?? "",
        characterPack: character?.asset.pack ?? "",
        clip: character?.clip?.path ?? "",
        clipPack: character?.clip?.pack ?? "",
        side: character?.side ?? "",
        view: settings ? "settings" : generate ? "generate" : "",
      }).filter(([, v]) => v),
    );
    const url = p.size ? `?${p}`.replaceAll("%2F", "/") : location.pathname;
    // A character is a place of its own, so the browser's Back leads to the results again.
    if (character && !new URLSearchParams(location.search).has("character"))
      history.pushState({ character: true }, "", url);
    else history.replaceState(character ? history.state : null, "", url);
  }, [query, list, showPicks, project, showProject, group, open, generate, settings, character]);
  const showLinked = useEffectEvent(async (linked: URLSearchParams) => {
    const path = linked.get("character");
    if (!path) return setCharacter(null);
    const clipPath = linked.get("clip");
    // A character since removed from the catalog opens nothing.
    const asset = await loadAsset(linked.get("characterPack") ?? "", path).catch(() => null);
    if (!asset) return;
    keepPlace();
    selectAnimationMesh(assetKey(asset));
    setCharacter({
      asset,
      clip: clipPath ? { pack: linked.get("clipPack") ?? "", path: clipPath } : null,
      side: linked.get("side") === "animations" ? "animations" : "model",
    });
  });
  useEffect(() => {
    if (params.has("character")) void showLinked(params);
    const onBack = () => void showLinked(new URLSearchParams(location.search));
    addEventListener("popstate", onBack);
    return () => removeEventListener("popstate", onBack);
  }, []);
  // With a character's page in the link too, it was the popup over it.
  const showLinkedAsset = useEffectEvent((asset: Asset) =>
    params.has("character") ? setOpen(asset) : void openAsset(asset),
  );
  useEffect(() => {
    const linked = params.get("asset");
    if (!linked) return;
    const split = linked.indexOf("/");
    const linkedPack = params.get("assetPack");
    // An asset since removed from the catalog opens nothing.
    loadAsset(linkedPack ?? linked.slice(0, split), linkedPack ? linked : linked.slice(split)).then(
      showLinkedAsset,
      () => {},
    );
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === "/" &&
        !onPage &&
        !document.activeElement?.closest("input, textarea, [contenteditable], [role=dialog]")
      ) {
        event.preventDefault();
        search.current?.focus();
      }
      // Enter alone is a new line in a text box, so this presses the button of its form.
      if (
        event.key === "Enter" &&
        (event.ctrlKey || event.metaKey) &&
        !event.repeat &&
        !event.defaultPrevented &&
        event.target instanceof HTMLTextAreaElement
      )
        event.target.form?.querySelector<HTMLButtonElement>("button[type=submit]")?.click();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onPage]);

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
    const key = assetKey(asset);
    const add = !picked.has(key);
    // The star changes at once; the list as saved follows, also when saving failed.
    setPicked((now) => new Set(add ? [...now, key] : [...now].filter((other) => other !== key)));
    try {
      await setPick(list, asset, add);
    } finally {
      await Promise.all([refreshPicks(), showPicks && load()]);
    }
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
    setWithin((c) => c.map(update));
    setOpen((o) => o && update(o));
    setCharacter((c) => c && { ...c, asset: update(c.asset) });
  };
  const followAgent = (event: AgentEvent) => {
    if (event.type === "tags") return applyTags(event);
    if (event.type === "list") {
      void refreshPicks();
      if (showPicks && event.list === list) void load();
      return;
    }
    setOpen(null);
    browseAnew();
    setShowProject(false);
    // The agent's search also looks for similar meaning, which the search field leaves out by default.
    setQuery({ ...NO_FILTERS, ...event.query, in: event.query.q && SEARCH_ALL });
    if (event.list) chooseList(event.list);
    setShowPicks(Boolean(event.list));
  };
  const selectAll = async () => {
    const all = [...page.results];
    for (let offset = page.nextOffset; offset !== null;) {
      const next = await load(offset, { limit: 1000 });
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
    setCharacter(null);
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
  const library = { Project: projectBriefs(projects.projects, activeProject), Persona: personas };
  const changePersonas = async (next: Library["Persona"]) =>
    setPersonas(await savePersonas({ ...next, revision: personas.revision }));
  // A project's notes are kept in the catalog, so they are the same in every browser. Its record's id is its name.
  const saveProjectOrPersona = async (layer: Layer, draft: Brief) => {
    const { id, general, cues, style, pictures } = draft;
    if (layer === "Project")
      setProjects(await changeProjects({ brief: { project: id, general, cues, style, pictures } }));
    else await changePersonas(saveBrief(personas, draft));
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
  const rigged =
    !SHOWCASE && query.kind !== "" && /^(animation|skeletal-mesh|,)+$/.test(query.kind);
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
    void load(0, { keepSame: true });
  };
  const browseGenerated = (pack: string, kind = "sound") => {
    browseAnew();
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
    ...(SHOWCASE ? [] : [{ value: MANAGE_PROJECTS, label: "Manage projects…" }]),
  ];
  const highlighted = box?.keys ?? selection.keys;
  const cardHandlers = useCardHandlers({
    open: (asset, from) => {
      selection.setAnchor(asset);
      hoverRef.current(null);
      setWithin([]);
      void openAsset(asset, from);
    },
    select: selection.select,
    startDrag: (asset) => {
      const inSelection = selection.keys.has(assetKey(asset));
      dragged.current = inSelection ? selection.assets : [asset];
      return inSelection ? selection.text : referenceText([asset]);
    },
    endDrag: () => {
      dragged.current = [];
    },
    hover: (key) => hoverRef.current(key),
    playSound: (asset) => {
      const audio = asset.media.find((entry) => entry.role === "audio");
      if (!audio || !autoplay) return;
      hoverSound.current = new Audio(audio.file);
      // The browser blocks sound until the page's first click; hovering then stays silent.
      hoverSound.current.play().catch(() => {});
    },
    stopSound: () => hoverSound.current?.pause(),
    togglePick: (asset) => void togglePick(asset),
    addToProject: (asset) => addToProject({ pack: asset.pack, path: asset.path }, asset.name),
    removeFromProject: (asset) => setRemoving([asset]),
  });
  /** For a filter chosen on an asset's details: the results come back with it. */
  const browseWith = (change: Partial<typeof query>) => {
    setOpen(null);
    browseAnew();
    filter(change);
  };
  // The way in is a step in the browser's history, unless a link led here.
  const leaveCharacter = () => {
    if (history.state?.character) history.back();
    else setCharacter(null);
  };
  const assetHandlers: AssetHandlers = {
    list,
    isPicked: (asset) => picked.has(assetKey(asset)),
    onTogglePick: togglePick,
    project: activeProject,
    projectItems,
    onProject: chooseProject,
    groups: inProject?.groups ?? NO_GROUPS,
    onGroup: (id) => {
      browseWith({ ...NO_FILTERS, in: query.in, composites: query.composites });
      setShowPicks(false);
      setShowProject(true);
      setGroup(id);
    },
    onAddToProject: (asset) => addToProject({ pack: asset.pack, path: asset.path }, asset.name),
    onRemoveFromProject: (asset) => setRemoving([asset]),
    labels: catalog.labels,
    onLabel: relabel,
    tags: catalog.tags,
    onRetag: (asset, change) => retag([asset], change),
    onUserTag: (tag) => browseWith({ tag }),
    onTag: (tag) => browseWith({ q: tag }),
    onSkeleton: (skeleton) => browseWith({ q: "", kind: "", pack: "", ids: "", skeleton }),
    onOpen: (asset, among = []) => {
      setWithin(among);
      void openAsset(asset);
    },
    onGenerate: (asset) => {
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
          stereo: meta.stereo,
        },
      });
    },
    onSteps: ({ id, kind }) => {
      setOpen(null);
      openGenerate({ tab: kind, asset: id });
    },
    onDeleteSound: () => {
      setOpen(null);
      refreshGenerated();
    },
  };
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
        className="sticky top-0 z-30 flex flex-wrap items-start gap-2 border-b bg-background p-2"
      >
        <button
          type="button"
          className={`h-8 px-1 font-heading font-medium ${SHOWCASE ? "" : "max-2xl:hidden"}`}
          onClick={() => {
            setOpen(null);
            browseAnew();
            setShowPicks(false);
            setShowProject(false);
            setQuery(NO_FILTERS);
          }}
        >
          Supplydrop
        </button>
        {SHOWCASE && (
          <p className="self-center text-xs text-muted-foreground max-sm:order-last max-sm:w-full">
            Demo · Everything here was made with Supplydrop
          </p>
        )}
        <Tabs
          value={settings ? "settings" : generate ? "generate" : "browse"}
          onValueChange={(next) => {
            if (next === "generate") return openGenerate();
            refreshGenerated();
            setGenerate(false);
            setSettings(false);
          }}
        >
          <TabsList aria-label="Workspace">
            <TabsTrigger value="browse">Browse</TabsTrigger>
            <TabsTrigger value="generate">Generate</TabsTrigger>
          </TabsList>
        </Tabs>
        {character && browsing && (
          <CharacterBar
            character={character.asset}
            side={character.side}
            packTitle={packTitle}
            isGenerated={(pack) => packSource(catalog, pack) === "Generated"}
            onBack={leaveCharacter}
            onCharacter={({ pack, path }) =>
              void loadAsset(pack, path).then((asset) => showCharacter({ ...character, asset }))
            }
            onSide={(side) => setCharacter({ ...character, side })}
          />
        )}
        <div
          role="group"
          aria-label="Asset filters"
          className={`min-w-0 flex-1 flex-wrap items-center gap-2 max-md:order-last max-md:w-full max-md:flex-none ${listing ? "flex" : "hidden"}`}
        >
          <div className="sm:hidden">
            <IconButton label="Show the sidebar" aria-expanded={sidebar} onClick={toggleSidebar}>
              <PanelLeft />
            </IconButton>
          </div>
          <ButtonGroup className="min-w-40 flex-1 sm:max-w-96" aria-label="Asset search">
            <SearchBox
              inputRef={search}
              value={query.q}
              placeholder={`Search in ${showPicks ? list : place || "everything"}…`}
              onChange={(next) => setQuery((q) => (q.q === next ? q : { ...q, q: next }))}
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
          <ListControl
            lists={lists}
            list={list}
            only={showPicks}
            project={activeProject}
            onOnly={() => setShowPicks(!showPicks)}
            onChoose={chooseList}
            onNew={() => setNaming(true)}
            onAddToProject={SHOWCASE ? undefined : () => addToProject({ list }, `list "${list}"`)}
            onDropAssets={() => dragged.current.length && void addToList(list, dragged.current)}
          />
        </div>
        <div className="ml-auto flex items-center gap-1" role="group" aria-label="Workspace tools">
          {listing && (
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
                cardSize={cardSize.size}
                onCardSize={cardSize.change}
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
              <Tip label="Import">
                <Button
                  variant="ghost"
                  aria-label="Import"
                  onClick={() => {
                    importSeenWhenOpened.current = { brought, endedAt: importEnded };
                    setImportOpen(true);
                  }}
                >
                  <Import data-icon="inline-start" />
                  <span className="max-2xl:hidden">Import</span>
                </Button>
              </Tip>
              <ActivityPanel
                state={meshes.state}
                sounds={sounds.state?.jobs ?? []}
                fetches={jobs}
                onOpen={async (target) => {
                  if (target === "fetches") return setFetchOpen(true);
                  if (target === "import") {
                    importSeenWhenOpened.current = { brought, endedAt: importEnded };
                    return setImportOpen(true);
                  }
                  if (target === "models") return openSettings("generation");
                  if ("pack" in target) return openAsset(await loadAsset(target.pack, target.path));
                  openGenerate({ asset: undefined, ...target });
                }}
                refresh={meshes.refresh}
              />
            </>
          )}
          <ThemePicker />
          {!SHOWCASE && (
            <Tip label="Settings">
              <Button
                variant={settings ? "secondary" : "ghost"}
                size="icon"
                aria-label="Settings"
                aria-pressed={settings}
                onClick={toggleSettings}
              >
                <SettingsIcon />
              </Button>
            </Tip>
          )}
        </div>
      </header>
      {naming && <NewListDialog open={naming} onOpenChange={setNaming} onCreate={makeList} />}
      {!SHOWCASE && (
        <>
          {importOpen && (
            <Suspense fallback={null}>
              <LiveImportDialog
                onConnect={() => {
                  setImportOpen(false);
                  openSettings("unreal");
                }}
                open={importOpen}
                onOpenChange={(next) => {
                  setImportOpen(next);
                  const before = importSeenWhenOpened.current;
                  if (
                    !next &&
                    (!before || before.brought !== brought || before.endedAt !== importEnded)
                  ) {
                    refreshGenerated();
                  }
                }}
              />
            </Suspense>
          )}
          {tagging && (
            <TagsDialog
              assets={selectedAssets}
              known={catalog.tags}
              open={tagging}
              onOpenChange={setTagging}
              onChange={(change) => retag(selectedAssets, change)}
            />
          )}
          {labeling && (
            <LabelsDialog
              assets={selectedAssets}
              project={activeProject}
              known={catalog.labels}
              open={labeling}
              onOpenChange={setLabeling}
              onChange={relabel}
            />
          )}
        </>
      )}
      {!SHOWCASE && managingPacks && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}
      {!SHOWCASE && fetchOpen && (
        <FetchActivity jobs={jobs} open={fetchOpen} onOpenChange={setFetchOpen} />
      )}
      <div className="flex flex-1">
        {browsing && (
          // In a narrow window the results keep the room of the closed sidebar, and on phones all of it.
          <div className={`w-12 shrink-0 max-sm:w-0 ${sidebar ? "lg:w-60" : ""}`}>
            {sidebar && (
              <div
                aria-hidden="true"
                className="fixed inset-0 z-20 bg-background/60 lg:hidden"
                onClick={() => setSidebar(false)}
              />
            )}
            <aside
              className={`sticky top-(--header-height) z-20 h-[calc(100svh-var(--header-height))] border-r bg-background ${sidebar ? "w-60 max-lg:shadow-lg" : "w-12 max-sm:hidden"}`}
            >
              <Sidebar
                open={sidebar}
                onToggle={toggleSidebar}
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
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {parted && listing && (
            <div className="z-10 border-b bg-background px-4 py-2 sm:sticky sm:top-(--header-height)">
              <GroupParts
                groups={inProject?.groups ?? NO_GROUPS}
                value={groupId}
                onChange={(id) => browseProject(true, id)}
              />
            </div>
          )}
          {listing && (page.error || query.skeleton || rigged || query.ids || uncataloged > 0) && (
            <div className="flex flex-wrap items-center gap-3 px-4 pt-3 text-sm text-muted-foreground">
              {page.error && <p role="alert">{page.error}</p>}
              {!query.skeleton && rigged && (
                <div role="group" aria-label="Skeleton" className="flex items-center gap-1">
                  <Bone className="size-4" />
                  {Object.entries(RIGS).map(([skeleton, name]) => (
                    <Button
                      key={skeleton}
                      size="xs"
                      variant="ghost"
                      onClick={() => filter({ skeleton })}
                    >
                      {name}
                    </Button>
                  ))}
                </div>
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
          {listing &&
            !welcome &&
            importSummary.connected &&
            !importSummary.describes &&
            undescribed && (
              <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm text-muted-foreground">
                <p>
                  Search knows only names so far. An agent can describe what is on the pictures, on
                  your own plan.
                </p>
                <Button variant="outline" size="sm" onClick={() => openSettings("agent")}>
                  Choose an agent
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    localStorage.agentHint = "dismissed";
                    setUndescribed(false);
                  }}
                >
                  Not now
                </Button>
              </div>
            )}
          {settings && (
            <Suspense fallback={null}>
              <Settings
                tab={settingsTab}
                onTab={setSettingsTab}
                meshes={meshes}
                onChange={refreshSettings}
              />
            </Suspense>
          )}
          {welcome && browsing && (
            <main className="flex-1 p-4">
              <Suspense fallback={null}>
                <LiveWelcome
                  meshes={meshes.state}
                  onGenerate={() => openGenerate({ tab: "prop" })}
                  onImport={() => {
                    importSeenWhenOpened.current = { brought, endedAt: importEnded };
                    setImportOpen(true);
                  }}
                  onUnreal={() => openSettings("unreal")}
                />
              </Suspense>
            </main>
          )}
          {generatePlace && (
            <Suspense fallback={null}>
              <Generate
                visible={generate && !settings}
                place={generatePlace}
                onPlace={goInGenerate}
                library={library}
                projectItems={projectItems}
                onProject={chooseProject}
                onPersonas={changePersonas}
                onSaveBrief={saveProjectOrPersona}
                meshes={meshes}
                sounds={soundOpened ? sounds : undefined}
                onOpen={(asset) => void openAsset(asset)}
                onAddToProject={addToProject}
                onBrowse={browseGenerated}
                onChange={refreshGenerated}
              />
            </Suspense>
          )}
          {character && browsing && (
            <Suspense fallback={null}>
              <CharacterPage
                asset={character.asset}
                clip={character.clip}
                side={character.side}
                packTitle={packTitle}
                covered={
                  open !== null || managing || adding !== null || removing !== null || fetchOpen
                }
                onClip={(clip) => setCharacter((now) => now && { ...now, clip })}
                onSide={(side) => setCharacter((now) => now && { ...now, side })}
                onBack={leaveCharacter}
                onDetails={({ pack, path }) =>
                  void loadAsset(pack, path).then((clip) => {
                    setOpenedFrom(null);
                    setOpen(clip);
                  })
                }
                onAddSetToProject={(set) => addToProject({ set }, `set "${set}"`)}
                {...assetHandlers}
              />
            </Suspense>
          )}
          <main
            ref={cards}
            tabIndex={-1}
            {...pointerHandlers}
            className={`relative flex-1 p-4 outline-none ${
              !listing || welcome
                ? "hidden"
                : view === "grid"
                  ? `grid ${cardSize.columns} content-start gap-3`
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
            {page.kindCounts && !page.results.length && (
              <div className="col-span-full flex flex-col items-center gap-3 py-12 text-sm text-muted-foreground">
                {showPicks ? `Nothing from "${list}" matches here.` : "Nothing here matches."}
                {showPicks && showProject && (
                  <Button variant="outline" onClick={() => browseProject(false)}>
                    Show "{list}" in everything
                  </Button>
                )}
              </div>
            )}
            {page.results.map((asset) => {
              const key = assetKey(asset);
              return (
                <AssetCard
                  key={key}
                  asset={asset}
                  view={view}
                  packTitle={packTitle(asset.pack)}
                  selected={selection.keys.has(key)}
                  highlighted={highlighted.has(key)}
                  picked={picked.has(key)}
                  list={list}
                  project={activeProject}
                  markInProject={!showProject}
                  handlers={cardHandlers}
                />
              );
            })}
          </main>
          <div ref={more} />
          {listing && (selection.count > 0 || undoable || listed) && (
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
                      tip="Add to another list"
                      lists={lists}
                      trigger={
                        <Button variant="ghost" size="icon-sm" aria-label="Add to another list" />
                      }
                      onChoose={(name) => void addToList(name, selection.assets)}
                    />
                  </ButtonGroup>
                  {!SHOWCASE && (
                    <>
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
      <BrowsePreviewLayer
        mode={open || !listing ? "thumbnails" : previewMode}
        results={page.results}
        main={cardsElement}
        hoverRef={hoverRef}
      />
      {SHOWCASE && showcaseRepo && (
        <footer className="flex justify-end px-4 pb-4">
          <a
            className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            href={showcaseRepo}
          >
            Get the app ↗
          </a>
        </footer>
      )}
      {open && (
        <Suspense fallback={null}>
          <AssetDetail
            asset={open}
            from={openedFrom}
            packTitle={packTitle}
            prev={step(-1)}
            next={step(1)}
            onStep={setOpen}
            {...assetHandlers}
            onClose={() => setOpen(null)}
          />
        </Suspense>
      )}
      {!SHOWCASE && (
        <>
          {managing && (
            <Suspense fallback={null}>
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
            </Suspense>
          )}
          {adding && (
            <Suspense fallback={null}>
              <AddDialog
                target={adding.target}
                label={adding.label}
                canApply={projects.canApply}
                onClose={() => setAdding(null)}
                onStarted={() => {
                  setAdding(null);
                  setFetchOpen(true);
                }}
              />
            </Suspense>
          )}
          {removing && (
            <Suspense fallback={null}>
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
            </Suspense>
          )}
        </>
      )}
    </div>
  );
  if (SHOWCASE) return app;
  return (
    <AgentDock
      onOpenAsset={(pack, path) => void loadAsset(pack, path).then((asset) => openAsset(asset))}
      onEvent={followAgent}
      library={library}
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
const RIGS = { "ue5-mannequin": "UE5 mannequin", "ue4-mannequin": "UE4 mannequin" };
const skeletonName = (value: string) =>
  RIGS[value as keyof typeof RIGS] ?? value.replace(/'$/, "").split(".").at(-1);

/** Owns the debounced search text locally so typing never re-renders the entire App and asset grid. */
function SearchBox({
  inputRef,
  value,
  placeholder,
  onChange,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  placeholder: string;
  onChange: (next: string) => void;
}) {
  const [typed, setTyped] = useState(value);
  const [synced, setSynced] = useState(value);
  if (value !== synced) {
    setSynced(value);
    setTyped(value);
  }
  const commit = useEffectEvent(onChange);
  useEffect(() => {
    if (typed === value) return;
    // A single letter can match most asset names, so give the next letter longer to arrive.
    const pause = /^[\p{L}\p{N}]$/u.test(typed.trim()) ? 500 : 200;
    const id = setTimeout(() => commit(typed), pause);
    return () => clearTimeout(id);
  }, [typed, value]);
  return (
    <Input
      ref={inputRef}
      type="search"
      aria-label="Search assets"
      placeholder={placeholder}
      autoComplete="off"
      value={typed}
      onChange={(event) => setTyped(event.target.value)}
    />
  );
}

function LiveImportDialog(props: Omit<ComponentProps<typeof ImportDialog>, "feed">) {
  const feed = useImportFeed(!SHOWCASE);
  return <ImportDialog {...props} feed={feed} />;
}

function LiveWelcome(props: Omit<ComponentProps<typeof Welcome>, "feed">) {
  const feed = useImportFeed(!SHOWCASE);
  return <Welcome {...props} feed={feed} />;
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
              supplydrop picks.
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
