export type Asset = {
  pack: string;
  path: string;
  name: string;
  kind: string;
  caption: string | null;
  tags: string[];
  analyzer: string | null;
  match?: "direct" | "related";
  metadata: Record<string, unknown>;
  previews: string[];
  media: { role: "model" | "animation" | "texture" | "audio"; file: string; bytes: number }[];
};

/** Texture URLs by map ("baseColor", "normal", "orm") for each material slot name. */
export type Scene = {
  model: string | null;
  animation: string | null;
  /** For an animation: the skeletal meshes it can play on, and the one it does. */
  mesh: string | null;
  meshes: { path: string; name: string }[];
  materials: Record<string, Record<string, string>>;
};

export type Catalog = {
  packs: { pack: string; title: string; assets: number }[];
  kinds: string[];
  lists: PickList[];
};

/** A linked package that is not a catalog asset (a skeleton, a material function) has no kind. */
export type Linked = Asset | { path: string; name: string; kind?: undefined };

export type PickList = { list: string; assets: number };

export const assetKey = (asset: Asset) => `${asset.pack}\n${asset.path}`;

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body ? { method: "POST", body: JSON.stringify(body) } : {});
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json;
}

export const loadCatalog = () => api<Catalog>("/api/packs");

export const searchAssets = (query: { q: string; kind: string; pack: string; offset: number }) =>
  api<{ results: Asset[]; nextOffset: number | null }>(
    `/api/search?${new URLSearchParams({ ...query, offset: String(query.offset) })}`,
  );

export const loadLinks = (asset: Asset) =>
  api<{ uses: Linked[]; usedBy: Linked[] }>(
    `/api/links?${new URLSearchParams({ pack: asset.pack, path: asset.path })}`,
  );

// Kept per URL, so stepping back to an asset, or to one loaded ahead, reuses the same scene.
const scenes = new Map<string, Promise<Scene>>();
export const loadScene = (asset: Asset, mesh: string | null) => {
  const url = `/api/scene?${new URLSearchParams({ pack: asset.pack, path: asset.path, mesh: mesh ?? "" })}`;
  let scene = scenes.get(url);
  if (!scene) scenes.set(url, (scene = api<Scene>(url)));
  return scene;
};

export const loadPicks = (list: string) =>
  api<{ lists: PickList[]; results: Asset[] }>(`/api/picks?${new URLSearchParams({ list })}`);

export const setPick = (list: string, asset: Asset, picked: boolean) =>
  api<{ changed: boolean }>("/api/picks", { list, pack: asset.pack, path: asset.path, picked });
