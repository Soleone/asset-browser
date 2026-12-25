import type { Catalog, PackScope } from "@/api";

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
