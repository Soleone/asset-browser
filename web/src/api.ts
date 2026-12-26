export const SHOWCASE = import.meta.env.MODE === "showcase";

export type Asset = {
  pack: string;
  path: string;
  name: string;
  kind: string;
  caption: string | null;
  /** The labeler's tags, replaced whenever the asset is labeled again. */
  aiTags: string[];
  /** Tags set by hand; labeling never changes them. */
  userTags: string[];
  /** What the asset is for, one label per project, the newest first. */
  labels: AssetLabel[];
  analyzer: string | null;
  match?: "direct" | "related";
  /** Whether the project searched with has it. */
  inProject?: boolean;
  metadata: Record<string, unknown>;
  previews: string[];
  /** render and poses are drawn by the render command: a picture, and an animation's sheet of poses. */
  media: {
    role: "model" | "animation" | "texture" | "audio" | "render" | "poses";
    file: string;
    bytes: number;
  }[];
  /** Everything known about the asset as label and value, and as the text agents read in CLI search results. */
  facts: [string, string][];
  text: string;
  /** How far each import step got; error is set when it ran and failed. */
  steps: Record<string, { state: StepState; error: string | null }>;
};

export type AssetLabel = { project: string; label: string; labeledAt: string };

/** none: the step doesn't apply to the asset; stale: it ran on an older input or version, so it runs again. */
export type StepState = "none" | "missing" | "stale" | "failed" | "done";

type MeshRef = { pack: string; path: string; name: string };

/** For each material slot name: its baked material ("material", a glTF), or else texture URLs by map ("baseColor", "normal", "orm"). */
export type Scene = {
  model: string | null;
  animation: string | null;
  /** For an animation in the model's own file: its name there. */
  clip?: string;
  /** For an animation: the skeletal mesh it plays on. */
  mesh: MeshRef | null;
  materials: Record<string, Record<string, string>>;
};

export type Catalog = {
  /** withMedia counts assets with more than a thumbnail: a 3D model, full texture or sound. */
  packs: { pack: string; title: string; assets: number; withMedia: number }[];
  kinds: string[];
  lists: PickList[];
  /** Tags set by hand, most used first. */
  tags: TagCount[];
  /** Labels used in any project, the last used first. */
  labels: string[];
  packPreferences?: Record<string, PackPreference>;
  downloadedPacks?: string[];
  folderRoots?: string[];
  generatedRoot?: string;
};

export function packSource(catalog: Pick<Catalog, "generatedRoot" | "folderRoots">, pack: string) {
  const under = (root: string) => pack === root || pack.startsWith(`${root}/`);
  if (catalog.generatedRoot && under(catalog.generatedRoot)) return "Generated";
  return catalog.folderRoots?.some(under) ? "Folders" : "Fab";
}

export type PackPreference = { favorite: boolean; hidden: boolean; keep: boolean };
export type PackScope = "all" | "favorites" | "downloaded" | "pinned" | "hidden";
export type PackInventory = {
  packs: (Catalog["packs"][number] & {
    download: {
      status: "cached" | "not-in-cache" | "unknown";
      path: string | null;
      bytes: number | null;
    };
    retained: { path: string | null; bytes: number | null };
    canDownload: boolean;
    extracted: { path: string; bytes: number; missingFiles: number };
  })[];
  canOpenFolders: boolean;
  totals: {
    packs: number;
    downloadBytes: number;
    downloadMeasured: number;
    retainedBytes: number;
    retainedMeasured: number;
    extractedBytes: number;
    extractedMeasured: number;
  };
};

export type TagCount = { tag: string; assets: number };

/** A linked package that is not a catalog asset (a skeleton, a material function) has no kind. */
export type Linked = Asset | { path: string; name: string; kind?: undefined };

export type PickList = { list: string; assets: number };

export const assetKey = (asset: { pack: string; path: string }) => `${asset.pack}\n${asset.path}`;

export const assetCopyPath = ({ path, metadata }: Pick<Asset, "path" | "metadata">) =>
  typeof metadata.file === "string" && metadata.file ? metadata.file : path;

async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  if (import.meta.env.MODE === "showcase") {
    const { showcaseRequest } = await import("./showcase/catalog");
    signal?.throwIfAborted();
    return (await showcaseRequest(path, body)) as T;
  }
  const res = await fetch(
    path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        }
      : { signal },
  );
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json;
}

import type { ApprovedDirection, Brief, Layer, Personas, Snapshot } from "@/direction";

export const loadPersonas = () => api<Personas>("/api/personas");
export const savePersonas = (personas: Personas) => api<Personas>("/api/personas", personas);
export const addExample = (imageData: string) =>
  api<{ id: string }>("/api/briefs/pictures", { imageData });
export const exampleUrl = (id: string) => `/api/briefs/pictures/${id}`;
export type DirectionSuggestion = { effective: string; use: Layer[] } | { hold: string };
export const suggestDirection = (input: {
  agent: "pi" | "claude";
  snapshot: Snapshot;
  confirmedPrompt: string;
}) => api<DirectionSuggestion>("/api/direction/suggest", input);

export type GeneratedSound = { prompt: string; duration: number; seed: number; stereo?: boolean };
export type GenerationInput = {
  pack: string;
  prompt: string;
  duration: number;
  takes: number;
  seed?: number;
  stereo?: boolean;
  direction?: ApprovedDirection;
};
export type CustomPack = { pack: string; title: string; sounds: number };
export type GenerationTake = {
  id?: string;
  path?: string;
  preview: string;
  seed: number;
  /** How well it fits the description; only compares takes of one job. */
  match?: number;
};
/** One thing a job does, timed on this machine. */
export type JobStep = {
  id: string;
  /** Missing when it only loads a model. */
  name?: string;
  loads?: string;
  /** Steps with the same one run without letting other jobs go between. */
  turn?: string;
  /** In seconds. Unknown before the first time. */
  usual?: number;
  startedAt?: number;
  endedAt?: number;
};
export type GenerationJob = GenerationInput & {
  id: string;
  state: "queued" | "running" | "stopping" | "stopped" | "done" | "failed";
  progress: string;
  queuedAt: number;
  startedAt?: number;
  results: GenerationTake[];
  error?: string;
  endedAt?: number;
  /** What it does, in order. */
  steps?: JobStep[];
};
export type GenerationSnapshot = {
  jobs: GenerationJob[];
  setup: string | null;
};
export const loadCustomPacks = (signal?: AbortSignal) =>
  api<{ packs: CustomPack[] }>("/api/custom-packs", undefined, signal);
export const createCustomPack = (name: string) =>
  api<{ pack: CustomPack }>("/api/custom-packs", { name });
export const startGeneration = (input: GenerationInput, replace?: string) =>
  api<{ job: GenerationJob }>("/api/generate", { ...input, draft: true, replace });
/** Every take goes to the pack, where startGeneration's wait to be picked. */
export const startSavedGeneration = (input: GenerationInput) =>
  api<{ job: GenerationJob }>("/api/generate", input);
export const pickGenerationTake = (id: string, take: string) =>
  api<{ take: GenerationTake }>("/api/generate/pick", { id, take });
export const discardGeneration = (id: string) =>
  fetch("/api/generate/discard", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
    keepalive: true,
  });
export const stopGeneration = (id: string) => api<{ stopping: true }>("/api/generate/stop", { id });
export type MeshKind = "prop" | "character" | "creature";
export type MeshQuality = "draft" | "standard";
export type HumanAssembly = "freeform" | "metahuman-garment";
/** The one model in memory, and the jobs that wait for theirs. */
export type LoadedState = {
  model?: { id: string; state: "loading" | "ready" | "unloading"; unloadsAt?: number };
  /** A job is running. */
  working: boolean;
  /** The one that has the GPU. */
  running?: string;
  /** How long a model stays after the last job. Null is until it is unloaded by hand. */
  keepMinutes: number | null;
  /** Jobs that need the same model run together. */
  grouped: boolean;
  /** Waiting jobs in the order they run, with the model each needs and whether it has to load for it. steps is what it
   * does in this turn, later what comes after. */
  order: { id: string; model?: string; loads: boolean; steps: JobStep[]; later: JobStep[] }[];
  /** How long each model usually takes to load. */
  loadSeconds: Record<string, number>;
  /** How much loading grouping saves the waiting jobs. */
  savesSeconds: number;
  /** Sound generation is set up. */
  sound: boolean;
};
/** In gigabytes. model is what the loaded one holds, unknown while it works. */
export type VideoMemory = { used: number; total: number; model?: number };
export type LoadedChange =
  | { load: string }
  | { unload: true }
  | { keepMinutes: number | null }
  | { grouped: boolean };
export const changeLoaded = (change: LoadedChange) =>
  api<LoadedState>("/api/models/loaded", change);
export const loadVideoMemory = () =>
  api<{ memory?: VideoMemory }>("/api/models/loaded").then(({ memory }) => memory);
export type MeshJob = Omit<GenerationJob, "results" | keyof GenerationInput> & {
  /** "draft", "motion", or what is done to a master. */
  action: string;
  /** How many takes of a motion it makes. */
  takes?: number;
  kind: MeshKind;
  prompt: string;
  pack?: string;
  triangles?: number;
  draft?: string;
  motion?: string;
  step?: DraftStep | "save";
  startedAt?: number;
  /** The mesh it saved. */
  results: { pack: string; path: string; kind: string; warnings?: string[] }[];
};
/** Parts in these colors give off light. Without colors, the brightest parts do. */
export type Glow = { strength: number; colors?: string[] };
export const draftSteps = ["image", "cutout", "mesh", "finish"] as const;
export type DraftStep = (typeof draftSteps)[number];
export type MetahumanPreviewView =
  | "full_front"
  | "full_34"
  | "head_front"
  | "head_34"
  | "motion_0"
  | "motion_1"
  | "motion_2"
  | "motion_3";
export type MetahumanPreview = {
  preset: string;
  hair?: string | null;
  hairColor?: string | null;
  motion?: boolean;
  seconds?: number;
  updatedAt: number;
  views: Partial<Record<MetahumanPreviewView, string>>;
};
export type MetahumanOptions = {
  presets: string[];
  hairs: { id: string; label: string }[];
  hairColors: string[];
  hasMotionClip?: boolean;
};
export type DraftTake = {
  id: string;
  /** The take of the step before that this one was made from. */
  from?: string;
  model?: string;
  quality?: MeshQuality;
  triangles?: number;
  size?: number;
  /** Width, depth and height. */
  sizeCm?: number[];
  glow?: Required<Glow> | null;
  underside?: string;
  pivot?: Pivot;
  /** It has the colors of its picture instead of the mesh model's. */
  match?: boolean;
  assembly?: HumanAssembly;
  /** The animal a creature is built like. */
  build?: string;
  /** How many heads it has, when more than one. */
  heads?: number;
  /** Which of the heads built from a close-up it has, from 0. None when the seam would show. */
  head?: number;
  /** How many heads were built for it. */
  headChoices?: number;
  /** The mesh whose body it has, when its head was swapped. */
  headOf?: string;
  /** The animations in its file. */
  clips?: string[];
  /** Latest Unreal 5.9 MetaHuman preview rendered for an MH Garment take. */
  metahuman?: MetahumanPreview;
  /** The main colors of a game mesh, most common first. */
  palette?: string[];
  seconds?: number;
  seed?: number;
  /** What a picture was drawn from, when its asset's description was put in other words. */
  prompt?: string;
  /** What was changed about the picture it was drawn over, oldest first. */
  changes?: string[];
  /** What was done to marked spots of the mesh, oldest first. */
  touched?: TouchMode[];
  /** What a check said about it. colors says what is off about them, if anything. */
  review?: {
    ok: boolean;
    reason: string;
    colors?: string;
    /** Said by the user, not by a check. */ fix?: boolean;
  };
  picture?: string;
  /** The cutout of the back, when it was drawn too. */
  back?: string;
  scene?: string;
  warnings?: string[];
};
export type Pivot = "stands" | "hangs" | "wall" | "door" | "lid";
type DraftSettings = {
  imageModel: string;
  takes: number;
  meshModel: string;
  quality: MeshQuality;
  triangles: number;
  glow?: Glow | null;
  /** What a prop looks like from below, to paint it; without it, it keeps the mesh model's guess. */
  underside?: string;
  /** How a game places a prop, which decides where its origin is. */
  pivot?: Pivot;
  /** Correct its colors toward the picture. */
  match?: boolean;
  /** Draw the back of the picture too, for the mesh model. */
  back?: boolean;
  /** Have a vision model look at the pictures and the game mesh. */
  check?: boolean;
  /** How a character's head, hands and body are assembled. */
  assembly?: HumanAssembly;
  /** The animal a creature is built like, for its legs, tail and teeth. */
  build?: string;
  /** How many heads a creature gets, copied from the one in its picture. */
  heads?: number;
};
/** An asset on its way to a pack, with every take of every step. */
/** The mesh a skin was made for. Its master holds all looks of a mesh together. */
type SkinOf = { master: string; name: string; prompt: string; pack: string };
export type Draft = {
  id: string;
  kind: MeshKind;
  /** Set on a skin. Its prompt is only the look then. */
  skinOf?: SkinOf;
  prompt: string;
  direction?: ApprovedDirection;
  style: string;
  /** Meters of a prop's or creature's longest side or a character's height, null until it is estimated. */
  size?: number | null;
  createdAt: number;
  /** Drawn while looking at a picture the user gave. */
  reference?: true;
  settings: DraftSettings;
  takes: Record<DraftStep, DraftTake[]>;
  pick: Record<DraftStep, string | null>;
  saved: { pack: string; path: string; take: string }[];
  error?: { step: DraftStep | "save"; message: string };
};
export type GenerationModel = {
  id: string;
  label: string;
  note: string;
  takes?: number;
  most?: number;
  /** A mesh model that can be shown the back too. */
  back?: boolean;
  /** A mesh model with a fast mode of less detail, for Draft. */
  rough?: boolean;
  /** Offered in the choices. Only an installed one can be. */
  on: boolean;
  installed: boolean;
  /** Size on disk of one the app can install itself. */
  gigabytes?: number;
  license?: string;
  url?: string;
  /** The Hugging Face page where a license has to be accepted before it downloads. */
  gated?: string;
  /** Name of the gated dependency when the license is for a different repo than the model itself. */
  gatedName?: string;
  /** What an installation in progress is doing, and why the last one failed. */
  progress?: string;
  error?: string;
};
/** Where downloads are kept; its sizes are by model, and elsewhere marks one that is still in another folder. */
export type ModelFiles = {
  folder: string;
  free: number;
  models: Record<string, { bytes: number; elsewhere: boolean }>;
};
export const loadModelFiles = () => api<ModelFiles>("/api/models");
/** "move" takes a folder, and cancel also ends a "move". */
export type ModelAction = "on" | "off" | "install" | "uninstall" | "cancel" | "move";
export const changeModel = (action: ModelAction, id: string) =>
  api<Pick<MeshSnapshot, "models">>("/api/models", { action, id });
type DraftChanges = Partial<DraftSettings> & Partial<Pick<Draft, "prompt" | "style" | "size">>;
type NewDraft = DraftChanges & {
  kind: MeshKind;
  /** A PNG to use as the picture. */
  imageData?: string;
  /** A PNG to look at while drawing the picture. */
  referenceData?: string;
  auto?: boolean;
  direction?: ApprovedDirection;
  /** The project whose style and example pictures it is drawn with. */
  project?: string;
  /** Where one made without stopping is saved. */
  pack?: string;
};
export type PlannedAsset = {
  prompt: string;
  size: number;
  glows?: boolean;
  pivot?: Pivot;
  underside?: string;
  build?: string;
  heads?: number;
};
/** The designs of a set, by a language model. Without a count, one for each thing the brief lists. */
export const planSet = (input: {
  kind: MeshKind;
  brief: string;
  count?: number;
  project?: string;
}) => api<{ style?: string; assets: PlannedAsset[] }>("/api/plans", input);
const draftAction = (body: Record<string, unknown>) => api<{ draft: Draft }>("/api/drafts", body);
export const createDraft = (input: NewDraft) => draftAction({ action: "new", ...input });
export const createSkin = ({ pack, path }: Asset, look: string) =>
  draftAction({ action: "new", skinOf: { pack, path }, prompt: look });
export const changeDraft = (id: string, changes: DraftChanges) =>
  draftAction({ action: "set", id, ...changes });
/** Runs a step again, or the next open one, up to the next stop, or without stopping. */
export const runDraft = (id: string, step?: DraftStep, auto?: boolean) =>
  draftAction({ action: "run", id, step, auto });
/** Goes on where it failed, or builds a rejected mesh again. */
export const retryDraft = (id: string) => draftAction({ action: "retry", id });
export const pickTake = (id: string, step: DraftStep, take: string) =>
  draftAction({ action: "pick", id, step, take });
/** Draws the picked picture again with one thing changed, as another take, and with auto builds it too. */
export const changePicture = (id: string, change: string, auto?: boolean) =>
  draftAction({ action: "change", id, change, auto });
/** Builds another mesh from the same picture, that is checked for what was wrong. */
export const fixMesh = (id: string, change: string) => draftAction({ action: "fix", id, change });
/** A ball over the picked mesh, in the coordinates of its file: x, y, z and radius. */
export type Mark = [x: number, y: number, z: number, radius: number];
export type TouchMode = "remove" | "smooth";
/** Removes or smooths marked spots of the picked mesh, as another take. */
export const touchMesh = (id: string, mode: TouchMode, marks: Mark[]) =>
  draftAction({ action: "touch", id, mode, marks });
/** Draws one part of the picked picture as an asset of its own, that fits the others. */
export const createPart = (partOf: string, prompt: string) =>
  draftAction({ action: "new", partOf, prompt });
export const giveCutout = (id: string, imageData: string) =>
  draftAction({ action: "cutout", id, imageData });
/** Puts another of the heads built from a close-up on the picked mesh. */
export const swapHead = (id: string, head: number) => draftAction({ action: "head", id, head });
export const saveDraft = (id: string, pack: string) => draftAction({ action: "save", id, pack });
export const previewMetahuman = (
  id: string,
  input: { preset: string; hair?: string; hairColor?: string; motion?: boolean },
) => draftAction({ action: "metahuman-preview", id, ...input });
export const deleteDraft = (id: string) => draftAction({ action: "delete", id });
/** Starts one of the demo's finished runs over. */
export const replayExample = (id: string) => draftAction({ action: "new", id });
export const takeUrl = (draft: string, take: string, file: "picture" | "scene" | "back") =>
  SHOWCASE
    ? `/library/files/${take}.${file === "scene" ? "glb" : "webp"}`
    : `/api/drafts/${draft}/${take}/${file}`;
export const headUrl = (draft: string, take: string, head: number | "picture") =>
  `/api/drafts/${draft}/${take}/heads/${head}`;
export const referenceUrl = (draft: string) => `/api/drafts/${draft}/reference`;
export const metahumanPreviewUrl = (
  draft: string,
  take: string,
  view: MetahumanPreviewView,
  updatedAt?: number,
) => `/api/drafts/${draft}/${take}/metahuman/${view}${updatedAt ? `?v=${updatedAt}` : ""}`;

export type MotionTake = {
  id: string;
  seed: number;
  /** What looks wrong with it, in a sentence each. */
  warnings: string[];
  saved?: { pack: string; path: string };
};
/** A described motion with every take made of it, until it is deleted. */
export type Motion = {
  id: string;
  prompt: string;
  direction?: ApprovedDirection;
  duration: number;
  loop?: boolean;
  createdAt: number;
  takes: MotionTake[];
  error?: string;
};
const motionAction = (body: Record<string, unknown>) =>
  api<{ motion: Motion }>("/api/motions", body);
export const createMotion = (input: {
  prompt: string;
  duration: number;
  loop: boolean;
  takes: number;
  direction?: ApprovedDirection;
}) => motionAction({ action: "new", ...input });
export const moreMotionTakes = (id: string) => motionAction({ action: "run", id });
export const saveMotionTake = (id: string, take: string, pack: string) =>
  motionAction({ action: "save", id, take, pack });
export const deleteMotion = (id: string) => motionAction({ action: "delete", id });
export const motionTakeUrl = (motion: string, take: string) => `/api/motions/${motion}/${take}`;

export type MeshSnapshot = {
  jobs: MeshJob[];
  drafts: Draft[];
  /** Only in the demo: what it can replay, with the picture each run went on with. */
  examples?: (Pick<Draft, "id" | "kind" | "prompt"> & { picture: string })[];
  /** Ids of drafts whose newest takes are being looked at. */
  checking: string[];
  motions: Motion[];
  /** What a new asset's style starts as. */
  style: string;
  models: Record<"image" | "mesh" | "motion", GenerationModel[]> & {
    /** Only where the app installs it. */
    sound?: GenerationModel[];
  };
  /** Who checks pictures and estimates sizes, the first choice first. */
  checkedBy: string[];
  /** Who plans a set, the first choice first. */
  plannedBy: string[];
  /** Moving the downloaded models to another folder. */
  move: { progress?: string; error?: string };
  setup: string | null;
  loaded: LoadedState;
  triangleLimits: Record<MeshKind, [number, number]>;
  metahuman?: MetahumanOptions;
  /** The animals a creature can be built like, and the body each has. */
  creatureBuilds: Record<string, string>;
  headCounts: number[];
  /** The bodies that can only have one head. */
  oneHeaded: string[];
};

// Generated meshes, motions and sounds are folder files Unreal can import.
export const canAddToProject = (asset: Pick<Asset, "kind" | "metadata">) =>
  typeof asset.metadata.file !== "string" ||
  masterLimits(asset) !== null ||
  (["animation", "sound"].includes(asset.kind) && Boolean(asset.metadata.generated));

export function masterLimits(asset: Pick<Asset, "kind" | "metadata">) {
  const meta = asset.metadata.generated as { kind?: string } | undefined;
  if (asset.kind === "static-mesh" && meta?.kind === "prop") return { min: 5000, max: 75000 };
  if (asset.kind === "skeletal-mesh" && meta?.kind === "character")
    return { min: 30000, max: 120000 };
  if (asset.kind === "skeletal-mesh" && meta?.kind === "creature")
    return { min: 20000, max: 120000 };
  return null;
}

export type MasterResult = {
  available: boolean;
  bytes?: number;
  reused?: boolean;
  delivery?: { triangles: number; requestedTriangles: number; route?: string; warnings?: string[] };
};
type MasterJob = Omit<MeshJob, "results" | "kind"> & {
  results: (MasterResult | { previewRig: "manny" })[];
};
export const startMaster = (
  asset: Asset,
  action: "inspect" | "export" | "purge" | "preview",
  triangles?: number,
  route?: string,
) =>
  api<{ job: MasterJob }>("/api/meshes", {
    action,
    pack: asset.pack,
    path: asset.path,
    triangles,
    route,
  });
export const loadMaster = (id: string, signal: AbortSignal) =>
  api<{ jobs: MasterJob[] }>(`/api/meshes?id=${id}`, undefined, signal);
export const loadMeshJobs = (signal?: AbortSignal) =>
  api<MeshSnapshot>("/api/drafts", undefined, signal);
export const stopMesh = (id: string) => api<{ stopping: true }>("/api/meshes/stop", { id });
export const deleteCustomSound = ({ pack, path }: Pick<Asset, "pack" | "path">) =>
  api<{ deleted: true }>("/api/custom-packs/delete-sound", { pack, path });

export function generatedSound(asset: Asset): GeneratedSound | null {
  const meta = asset.metadata.generated as Partial<GeneratedSound> | undefined;
  if (
    asset.kind !== "sound" ||
    typeof meta?.prompt !== "string" ||
    typeof meta.duration !== "number" ||
    typeof meta.seed !== "number"
  )
    return null;
  return { prompt: meta.prompt, duration: meta.duration, seed: meta.seed };
}

export const generatedMotion = (asset: Pick<Asset, "kind" | "metadata">) =>
  asset.kind === "animation"
    ? ((asset.metadata.generated as { prompt: string; seed: number } | undefined) ?? null)
    : null;

/** What is saved with a generated mesh about how it was made. */
export type GeneratedMesh = {
  kind: MeshKind;
  prompt: string;
  skinOf?: SkinOf & { look: string };
  master?: { id: string };
  style?: string;
  imageOrigin?: "supplied" | "openai" | "local";
  imageModel?: string | null;
  imageSeed?: number;
  model?: string;
  /** A creature's animations by name. */
  clips?: Record<string, { frames: number; metres_per_second: number }>;
  createdAt?: string;
  /** Whose work the animations build on, which has to be named wherever the model is used. */
  credit?: string;
  delivery?: { seed?: number; quality?: MeshQuality; triangles?: number; sourceTriangles?: number };
};
export const generatedMesh = (asset: Pick<Asset, "kind" | "metadata">) =>
  masterLimits(asset) && (asset.metadata.generated as GeneratedMesh);

export const loadCatalog = () => api<Catalog>("/api/packs");
export const loadPackInventory = (scope: PackScope, q: string, signal: AbortSignal) =>
  api<PackInventory>(
    `/api/packs/inventory?${new URLSearchParams({ scope, q })}`,
    undefined,
    signal,
  );
export const savePackPreference = (pack: string, key: keyof PackPreference, value: boolean) =>
  api<{ pack: string; preferences: PackPreference }>("/api/packs/preferences", {
    pack,
    key,
    value,
  });
export const planPackDownload = (pack: string) =>
  api<{ pack: string; downloadBytes: number | null; destination: string; freeBytes: number }>(
    "/api/packs/download/plan",
    { pack },
  );
export const startPackDownload = (pack: string, keep: boolean) =>
  api<{ job: FetchJob }>("/api/packs/download", { pack, keep });
export const removeKeptCopy = (pack: string) =>
  api<{ pack: string; freedBytes: number; pinned: boolean }>("/api/packs/remove", { pack });
export const openPackFolder = (pack: string, kind: "download" | "retained" | "extracted") =>
  api<{ opened: true }>("/api/packs/open-folder", { pack, kind });

export const publishSelection = (assets: { pack: string; path: string }[]) =>
  api("/api/selection", { assets: assets.map(({ pack, path }) => ({ pack, path })) });

export const searchAssets = (
  query: {
    q: string;
    list?: string;
    project?: string;
    onlyProject?: "1";
    group?: string;
    kind: string;
    pack: string;
    packScope?: string;
    skeleton: string;
    composites: string;
    in: string;
    /** Tags of yours, comma-separated; results have every one. */
    tag: string;
    /** Only the assets with these catalog ids, comma-separated. */
    ids: string;
    /** "1" keeps assets with a label in any project. */
    labeled: string;
    offset: number;
    limit?: string;
  },
  signal: AbortSignal,
) => {
  const { tag, ids, ...rest } = query;
  const params = new URLSearchParams({ ...rest, offset: String(query.offset) });
  if (ids) params.set("ids", ids);
  for (const each of tag.split(",").filter(Boolean)) params.append("tag", each);
  if (query.offset === 0) params.set("coverage", "1");
  return api<{ results: Asset[]; nextOffset: number | null; kindCounts?: Record<string, number> }>(
    `/api/search?${params}`,
    undefined,
    signal,
  );
};

/** skeleton: the stored Skeleton value; animations: for an animation, the others on it, from any pack. mesh: for an animation, the skeletal mesh it plays on by default. */
export const loadLinks = (asset: Asset, signal?: AbortSignal) =>
  api<{
    uses: Linked[];
    usedBy: Linked[];
    skeleton: string | null;
    animations: Asset[];
    mesh: Asset | null;
    canDeleteSound: boolean;
    /** The steps a generated mesh was made in, while they are kept. */
    draft?: Draft;
    skins: Asset[];
  }>(
    `/api/links?${new URLSearchParams({ pack: asset.pack, path: asset.path })}`,
    undefined,
    signal,
  );

/** A clip a character can play, or a character that can play a clip. close: made for the other of Epic's mannequins. */
export type FittingAsset = Pick<
  Asset,
  "pack" | "path" | "name" | "kind" | "metadata" | "previews" | "media"
> & {
  close: boolean;
  /** Of an animation: what an agent wrote about it, how long it is and where you filed it. The demo has none of these. */
  caption?: string | null;
  seconds?: number | null;
  category?: string | null;
};
/** rig: the mannequin whose bones it has, null when it has others. */
export type Fitting = { rig: "ue5" | "ue4" | null; fits: FittingAsset[] };
export const loadFitting = (asset: Asset, signal?: AbortSignal) =>
  api<Fitting>(
    `/api/fitting?${new URLSearchParams({ pack: asset.pack, path: asset.path })}`,
    undefined,
    signal,
  );

/** sounds: the closest by how they sound, from any pack; null for a sound not heard yet. */
export const loadSimilar = (asset: Asset) =>
  api<{ sounds: Asset[] | null }>(
    `/api/similar?${new URLSearchParams({ pack: asset.pack, path: asset.path })}`,
  );

export const loadAsset = (pack: string, path: string) =>
  api<Asset>(`/api/asset?${new URLSearchParams({ pack, path })}`);

/** The characters listed first for every animation they fit, as asset keys. */
export const favoriteMeshes = (): string[] =>
  JSON.parse(localStorage.getItem("meshCandidates") ?? "[]");
/** The mesh animations last played on. Every animation tries it, so stepping through them keeps it wherever it fits. */
export const lastMesh = () => localStorage.getItem("animationMesh");
export function selectAnimationMesh(key: string) {
  localStorage.setItem("animationMesh", key);
}
export function setFavoriteMesh(key: string, enabled: boolean) {
  const next = favoriteMeshes().filter((other) => other !== key);
  if (enabled) next.push(key);
  localStorage.setItem("meshCandidates", JSON.stringify(next));
  return next;
}

// Kept per URL with an LRU cap, so stepping back to an asset or one loaded ahead reuses the same scene.
const MAX_SCENES = 200;
const scenes = new Map<string, Promise<Scene>>();
export function refreshedPreview(asset: Asset) {
  scenes.clear();
  return loadAsset(asset.pack, asset.path);
}
// mesh is the asset key of the mesh to play an animation on, when that fits.
export const loadScene = (asset: { pack: string; path: string }, mesh: string | null) => {
  const url = `/api/scene?${new URLSearchParams({ pack: asset.pack, path: asset.path, mesh: mesh ?? "" })}`;
  let scene = scenes.get(url);
  if (scene) {
    scenes.delete(url);
    scenes.set(url, scene);
  } else {
    scene = api<Scene>(url);
    scenes.set(url, scene);
    if (scenes.size > MAX_SCENES) {
      const oldest = scenes.keys().next().value;
      if (oldest) scenes.delete(oldest);
    }
  }
  return scene;
};

let mannequin: Promise<string | null> | undefined;
/** Epic's mannequin model from any pack, null when no pack has one. */
export const loadMannequin = () =>
  (mannequin ??= api<{ model: string | null }>("/api/mannequin").then((r) => r.model));

export const loadPicks = (list: string, signal?: AbortSignal) =>
  api<{ lists: PickList[]; results: Asset[] }>(
    `/api/picks?${new URLSearchParams({ list })}`,
    undefined,
    signal,
  );

/** engine is null when the .uproject file is gone. */
type Project = {
  name: string;
  file: string;
  engine: string | null;
  /** The notes Generate adds to prompts, once any were saved. */
  brief?: Omit<Brief, "id" | "name">;
};
/** canApply: serve was started with what adding needs (stage worker, scratch and cache). */
export type Projects = { projects: Project[]; canApply: boolean };

/** The settings the page can change; the file can hold more. null takes one out. */
type Settings = {
  unrealExe?: string;
  metahumanProject?: string;
  /** Where Unreal projects are made for importing, and where Fab packs are downloaded to. */
  scratch?: string;
  cache?: string;
  meshModels?: string;
  /** Who describes assets, as "provider:model:effort". */
  vision?: string[];
  llms?: { small?: string[]; smart?: string[] };
};
export type SetupPlace = "settings" | "catalog" | "made" | "log";
export type Setup = {
  version: string;
  /** In the Windows app, which can update itself and open folders. */
  desktop: boolean;
  /** When these settings took effect. */
  startedAt: number;
  /** These changes open the server anew. */
  reopens: boolean;
  /** Something is running, and changed settings take effect after it. */
  waiting: boolean;
  settings: Settings;
  /** The one folder Fab packs and Unreal's work go in, unless the settings file has them apart. */
  storage: string | null;
  places: Record<SetupPlace, string>;
};
type SetupAgent = {
  id: string;
  label: string;
  /** The model it is asked for small jobs and for the rest, unless the person says otherwise. */
  small: string;
  smart: string;
  url: string;
  installed: boolean;
  ready: boolean;
  /** Why it isn't ready. */
  problem?: string;
};
export type Computer = {
  card: { name: string; gigabytes: number } | null;
  drives: { path: string; free: number }[];
  ffmpeg: boolean;
  huggingFace: boolean;
  unreal: { path: string; version: string | null }[];
  agents: SetupAgent[];
  suggested: { storage: string; meshModels: string };
};

export const loadSetup = () => api<Setup>("/api/setup");
export const loadComputer = () => api<Computer>("/api/setup/computer");
/** storage sets where Fab packs and Unreal's work go, a folder in it for each. */
export type SettingChanges = { [Key in keyof Settings]: Settings[Key] | null } & {
  storage?: string;
};
/** The models an agent has, as it lists them itself, with the efforts each supports. */
export const loadAgentModels = (agent: string) =>
  api<{ models: { id: string; label: string; efforts: string[] }[] }>(
    `/api/setup/models?${new URLSearchParams({ agent })}`,
  );
export const changeSettings = (changes: SettingChanges) => api<Setup>("/api/setup", changes);
export const pickFolder = () => api<{ folder: string | null }>("/api/setup/pick-folder", {});
export const showPlace = (place: SetupPlace) => api("/api/setup/show", { place });
export const checkForUpdates = () => api("/api/setup/update", {});
export const signInToHuggingFace = (token: string) => api("/api/setup/hugging-face", { token });
export const listFolders = () => api<{ folders: Folder[] }>("/api/folders");

/** found is false when the folder can't be reached, such as a network drive that is offline. */
export type Folder = { path: string; found: boolean };

export const changeFolders = (change: { add: string } | { remove: string }) =>
  api<{ folders: Folder[] }>("/api/folders", change);

export const loadProjects = () => api<Projects>("/api/projects");
export const changeProjects = (
  change:
    | { add: string }
    | { remove: string }
    | { brief: { project: string } & Omit<Brief, "id" | "name" | "revision"> },
) => api<Projects>("/api/projects", change);

/** assets: how many catalog assets the project has; uncataloged: its other Unreal files. */
/** An area, a place in one, an enemy, item, weapon, kind of thing or part of the rest, with how many of its assets are more than a texture or material. */
/** A part of a group has the id `<group>/<part>`, its label reads Cell and its name Prison / Cell. Unplaced: the game defines it, but no area has it. */
export type ProjectGroup = {
  id: string;
  label: string;
  name: string;
  assets: number;
  unplaced?: boolean;
};
/** The revision stays the same as long as the project has the same assets in the same groups. */
export type ProjectScan = {
  revision: string;
  assets: number;
  uncataloged: number;
  groups: ProjectGroup[];
};
/** What the last scan found, without reading the project. */
export const lastProjectScan = (project: string) =>
  api<{ scan?: ProjectScan }>(`/api/projects/scan?${new URLSearchParams({ project })}`);
export const scanProject = (project: string) => api<ProjectScan>("/api/projects/scan", { project });
export const loadAssetGroups = (project: string, { pack, path }: Asset) =>
  api<{ groups: string[] }>(`/api/projects/groups?${new URLSearchParams({ project, pack, path })}`);

/** stays: chosen assets something still uses. packsHold: withUsers would free some of them. */
export type Removal = {
  files: string[];
  bytes: number;
  stays: { name: string; usedBy: string[] }[];
  packsHold: boolean;
  blockers: string[];
};
type RemovalInput = { project: string; assets: Asset[]; withUsers: boolean };
const removalBody = ({ assets, ...input }: RemovalInput) => ({
  ...input,
  assets: assets.map(({ pack, path }) => ({ pack, path })),
});
export const planRemoval = (input: RemovalInput) =>
  api<Removal>("/api/projects/remove/plan", removalBody(input));
/** files: the ones the plan showed. The id undoes it. */
export const removeFromProject = ({ files, ...input }: RemovalInput & { files: string[] }) =>
  api<{ id: string; files: number }>("/api/projects/remove", { ...removalBody(input), files });
export const undoRemoval = (project: string, id: string) =>
  api<{ files: number }>("/api/projects/restore", { project, id });

/** What gets added: a whole pick list, a saved set of clips or one asset. */
export type Nanite = "inherit" | "on" | "off";
export type FetchTarget = { project: string } & (
  | { list: string }
  | { set: string }
  | { pack: string; path: string }
);

export type FetchPlan = {
  engine: string;
  generated?: { kind: string; path: string; to: string; triangles?: number; route?: string }[];
  review?: { token: string; recover?: boolean; nanite?: boolean };
  packs: {
    pack: string;
    title: string | null;
    engineVersion: string | null;
    downloadBytes: number | null;
    indexedPackBytes: number | null;
    picked: string[];
    packages: { package: string; bytes: number }[];
    bytes: number;
  }[];
  conflicts: { package: string; file?: string; packs?: string[] }[];
  blockers: string[];
  /** How many clips of a set the project already has. They stay as they are. */
  present?: number;
};

export type FetchPhase = {
  name:
    | "queued"
    | "starting"
    | "downloading"
    | "dependencies"
    | "exporting"
    | "moving"
    | "copying"
    | "retaining"
    | "rescanning"
    | "importing"
    | "done";
  startedAt: number;
  pack?: string;
  title?: string;
  bytes?: number;
  totalBytes?: number | null;
  bytesPerSecond?: number;
  files?: number;
  folder?: string;
};

export type FetchJob = {
  id: string;
  project?: string;
  download?: string;
  assets: number;
  packs: string[];
  picked: string[];
  source: "cli" | "page";
  state: "queued" | "running" | "stopping" | "done" | "stopped" | "failed";
  startedAt?: number;
  endedAt?: number;
  phases: FetchPhase[];
  progress: string[];
  result?: {
    copied?: { pack: string; files: number; kept: string | null }[];
    imported?: { to: string; nanite?: boolean }[];
    /** Skeletons whose clips the project's characters can play from now on. */
    linked?: string[];
    warning?: string;
  };
  error?: string;
  workspace?: string;
};

export const planFetch = (target: FetchTarget) => api<FetchPlan>("/api/fetch/plan", target);
export const startFetch = (target: FetchTarget & { nanite?: Nanite; update?: string }) =>
  api<{ job: FetchJob }>("/api/fetch", target);
export const stopFetch = (id: string) => api<{ stopping: true }>("/api/fetch/stop", { id });

/** The import as started from the page; status holds the lines its terminal would show, refreshed each second. */
export type ImportJob = {
  state: "running" | "stopping" | "done" | "stopped" | "failed";
  stage: boolean;
  /** It only looks which packs the Fab library has. */
  listing: boolean;
  startedAt: number;
  endedAt?: number;
  error?: string;
  status: string[];
  live?: ImportLive;
  updatedAt?: number;
  fab?: "checking" | "running" | "done" | "partial" | "failed";
};

/** canStage: Fab is connected. describes: an agent was chosen to describe assets. */
export type ImportSnapshot = {
  job: ImportJob | null;
  canStage: boolean;
  describes: boolean;
  log: string[];
};

export type UsageWindow = { name: string; used: number; resetAt: number; at: number };

/** One pack an editor or the catalog works on, and since when it is in this step; an idle editor has only a step. */
type LivePack = {
  id?: string;
  title?: string;
  step: string;
  detail?: string;
  since?: number;
  /** Milliseconds this step still needs at its own pace, once it has one. */
  left?: number;
};

/** The run as values: what each editor and the catalog work on, and the steps after import. */
export type ImportLive = {
  imported: number;
  waiting: number;
  retries: number;
  /** Milliseconds the editors still need, from what each holds and what packs took before, also in earlier runs; failed ones go last and aren't counted. */
  eta: number | null;
  editors: (LivePack & { editor: number })[];
  catalog: LivePack[];
  labeled: number;
  perMinute: number;
  labelsWaiting: number;
  rendered: number;
  renderFailed: number;
  embedded: number;
  /** Whether new assets are being made searchable by meaning right now. */
  embedding: boolean;
  /** The files in folders from outside Fab. */
  folders: { files: number; waiting: number; failed: number };
  lanes: { provider: string; text: string }[];
  quota: Record<string, UsageWindow[]>;
};

/** A Fab pack's place in the import, named by the server; the live run says which ones are working. */
export type PackPhase =
  | "waiting"
  | "interrupted"
  | "retry"
  | "left-out"
  | "imported"
  | "unsupported";

/** A Fab pack in the queue: those in line come first, in the order import takes them. */
export type QueuePack = {
  id: string;
  title: string;
  fabUrl: string;
  phase: PackPhase;
  error: string | null;
  /** Its size when it was last imported, unknown before that. */
  bytes: number | null;
  /** The seconds an editor should need for it while it waits: by its size and assets when known, or else what packs take on average. */
  usual?: number;
  /** It keeps a download or export in scratch, which its next try uses. */
  kept: boolean;
  /** The step it is at, for every pack not imported and importable. */
  stage?: StageProgress;
};

export type ImportQueue = { packs: QueuePack[]; quota: Record<string, UsageWindow[] | null> };

/** An on-demand snapshot of catalog totals, per-pack status and vision quota. */
export type ImportOverview = {
  at: number;
  quota: Record<string, UsageWindow[] | null>;
  summary: { packs: number; imported: number; failed: number; listingOnly: number };
  steps: StepCounts;
  vision: { analyzer: string; pause: { resetAt: number | null; reason: string } | null }[];
  /** Fab packs; state is listing-only, listed (not downloaded), staging, indexed, imported, unavailable (gone from Fab) or crashed (crashed Unreal on export; redo tries again). */
  packs: {
    listingId: string;
    title: string;
    state: string;
    phase: PackPhase;
    error: string | null;
    bytes: number | null;
    assets: number;
    steps: StepCounts;
    /** Where a pack being downloaded and exported is; exported and total once its export has finished an asset. */
    stage?: StageProgress;
  }[];
  folders: (Folder & {
    packs: { pack: string; title: string; assets: number; steps: StepCounts }[];
  })[];
};

export type StageProgress = {
  step: "downloading" | "exporting" | "importing";
  exported?: number;
  total?: number;
};

/** How many assets are in each state, per step. */
export type StepCounts = Record<string, Partial<Record<StepState, number>>>;
export type StepFailure = { step: string; path: string; name: string; error: string };

export const loadImportDetails = () => api<ImportOverview>("/api/import");
/** Does every import step still missing. stage also downloads all waiting Fab packs, packs only those, and list only looks which there are. */
export const startImport = (what: { stage?: boolean; packs?: string[]; list?: boolean }) =>
  api<{ job: ImportJob }>("/api/import/start", what);
export const loadFailures = (pack: string) =>
  api<{ failures: StepFailure[] }>(`/api/import/failures?${new URLSearchParams({ pack })}`);
export const loadImportQueue = () => api<ImportQueue>("/api/import/queue");
/** first puts a pack first in line, retrying it if it failed or was left out; skip leaves it out; discard deletes what it kept. */
export const changePack = (action: "first" | "skip" | "discard", pack: string) =>
  api<{ changed: true }>("/api/import/pack", { action, pack });
/** Moves a waiting pack to index among the waiting packs no editor has. */
export const movePack = (pack: string, index: number) =>
  api<{ changed: true }>("/api/import/pack", { action: "move", pack, index });
export const stopImport = () => api<{ stopped: true }>("/api/import/stop", {});
/** step is an import step or "stage", which downloads and exports packs again; pack limits it to one pack. */
export const redoImportStep = (step: string, pack: string) =>
  api<{ redone: number }>("/api/import/redo", { step, pack });

export const createList = (list: string) => api<{ lists: PickList[] }>("/api/lists", { list });

export type TagChange = { add?: string[]; remove?: string[] };

/** Returns the catalog's tags and the changed assets as they are now. */
export const changeTags = (assets: Asset[], change: TagChange) =>
  api<{ tags: TagCount[]; results: Asset[] }>("/api/tags", {
    assets: assets.map(({ pack, path }) => ({ pack, path })),
    ...change,
  });

/** Paths are looked up within a pack, so each pack is its own request. */
export const addPicks = (list: string, assets: { pack: string; path: string }[]) =>
  Promise.all(
    [...new Set(assets.map(({ pack }) => pack))].map((pack) =>
      api<{ added: number }>("/api/picks", {
        list,
        pack,
        paths: assets.filter((asset) => asset.pack === pack).map(({ path }) => path),
      }),
    ),
  );

/** Sets what each asset is for in a project; an empty label takes it off. Returns like changeTags. */
export const setLabels = (project: string, labels: { asset: Asset; label: string }[]) =>
  api<{ labels: string[]; results: Asset[] }>("/api/labels", {
    project,
    assets: labels.map(({ asset: { pack, path }, label }) => ({ pack, path, label })),
  });

/** Clips that play together, one for each role. A clip can be missing from the catalog by now. */
type AssetRef = { pack: string; path: string };
export type MotionSet = {
  name: string;
  clips: ({ role: string } & AssetRef)[];
  /** Who uses it. A character uses one set at a time. */
  characters: AssetRef[];
};

export const loadMotionSets = () => api<{ sets: MotionSet[] }>("/api/motion-sets");
/** Replaces the set of that name, or the one called was. Without clips and characters the set is gone. */
export const saveMotionSet = (set: MotionSet & { was?: string }) =>
  api<{ sets: MotionSet[] }>("/api/motion-sets", set);
/** Files the clips with these names on every character. null puts them back where their names say. */
export const setClipCategory = (names: string[], category: string | null) =>
  api("/api/clip-categories", { names, category });

/** on: characters with the same value play the same animations. */
export type Character = AssetRef & { name: string; previews: string[]; on: string };
let characters: Promise<Character[]> | undefined;
export const loadCharacters = () =>
  (characters ??= api<{ characters: Character[] }>("/api/characters").then(
    (found) => found.characters,
    (error) => {
      characters = undefined;
      throw error;
    },
  ));
/** The names of animations that look alike, in lowercase, the closest first. */
export const loadSimilarClips = ({ pack, path }: AssetRef, signal: AbortSignal) =>
  api<{ names: string[] }>(
    `/api/similar-clips?${new URLSearchParams({ pack, path })}`,
    undefined,
    signal,
  );

export const setPick = (list: string, asset: Asset, picked: boolean) =>
  api<{ changed: boolean }>("/api/picks", { list, pack: asset.pack, path: asset.path, picked });

export type StorageSummary = {
  scannedAt: string;
  drives: { path: string; freeBytes: number; totalBytes: number }[];
  totalBytes: number;
  safeReclaimableBytes: number;
  optimizableBytes: number;
  tiers: {
    library: {
      bytes: number;
      catalog: { path: string; bytes: number; freelistBytes: number };
      generated: { path: string; bytes: number; files: number };
      masters: {
        path: string;
        bytes: number;
        count: number;
        uncompressedCount: number;
        uncompressedBytes: number;
        estimatedSavingsBytes: number;
      };
      drafts: {
        path: string;
        bytes: number;
        totalCount: number;
        savedCount: number;
        savedBytes: number;
        inProgressCount: number;
      };
      other: { bytes: number };
    };
    caches: {
      bytes: number;
      previews: {
        path: string;
        bytes: number;
        files: number;
        pngCount: number;
        pngBytes: number;
        estimatedPngSavingsBytes: number;
        orphanCount: number;
        orphanBytes: number;
      };
      fabPacks: { path: string | null; bytes: number; files: number };
    };
    models: {
      bytes: number;
      meshModels: { path: string | null; bytes: number; uvCacheBytes: number };
      audioModels: {
        path: string | null;
        bytes: number;
        unusedHfCount: number;
        unusedHfBytes: number;
      };
    };
    temp: {
      bytes: number;
      scratch: {
        path: string | null;
        bytes: number;
        activeBytes: number;
        leakCount: number;
        leakBytes: number;
      };
      metahumanDdc: { path: string | null; bytes: number };
      projectUndo: {
        bytes: number;
        projects: { project: string; path: string; bytes: number; files: number }[];
      };
    };
  };
};

export type StorageCleanTarget =
  | "scratch"
  | "orphans"
  | "ddc"
  | "uv-cache"
  | "unused-hf"
  | "project-undo"
  | "all";
export type StorageCompactTarget = "masters" | "previews" | "db" | "all";
export type BackupTier = "essential" | "with-masters" | "full-generated";

export const loadStorage = (refresh = false) =>
  api<StorageSummary>(refresh ? "/api/storage?refresh=1" : "/api/storage");
export const cleanStorage = (target: StorageCleanTarget, dryRun = false) =>
  api<{ dryRun: boolean; count?: number; freedBytes: number }>("/api/storage/clean", {
    target,
    dryRun,
  });
export const compactStorage = (target: StorageCompactTarget, dryRun = false) =>
  api<{ dryRun: boolean; savedBytes?: number; freedBytes?: number }>("/api/storage/compact", {
    target,
    dryRun,
  });
export const backupStorage = (targetDir: string, tier: BackupTier = "with-masters") =>
  api<{
    target: string;
    tier: BackupTier;
    copiedFiles: number;
    copiedBytes: number;
    skippedFiles: number;
    verified: boolean;
  }>("/api/storage/backup", { targetDir, tier });
export const archiveStorage = (
  target: "saved-drafts" | "old-masters",
  archiveDir: string,
  dryRun = false,
) =>
  api<{
    dryRun: boolean;
    target: string;
    archiveDir: string;
    count: number;
    bytes?: number;
    freedBytes?: number;
  }>("/api/storage/archive", { target, archiveDir, dryRun });
