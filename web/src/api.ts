export type Asset = {
  pack: string;
  path: string;
  name: string;
  kind: string;
  caption: string | null;
  tags: string[];
  analyzer: string | null;
  match?: "direct" | "related";
  metadata: Record<string, string | undefined>;
  previews: string[];
};

export type Catalog = {
  packs: { pack: string; title: string; assets: number }[];
  kinds: string[];
  lists: PickList[];
};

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

export const loadPicks = (list: string) =>
  api<{ lists: PickList[]; results: Asset[] }>(`/api/picks?${new URLSearchParams({ list })}`);

export const setPick = (list: string, asset: Asset, picked: boolean) =>
  api<{ changed: boolean }>("/api/picks", { list, pack: asset.pack, path: asset.path, picked });
