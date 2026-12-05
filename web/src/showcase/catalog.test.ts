import { expect, test } from "vite-plus/test";
import type { Asset, Catalog, Scene } from "../api";
import { showcaseRequest } from "./catalog";

const search = (query: Record<string, string> = {}) =>
  (showcaseRequest(`/api/search?${new URLSearchParams(query)}`) as { results: Asset[] }).results;
const names = (query: Record<string, string>) => search(query).map((asset) => asset.name);
const reference = ({ pack, path }: Asset) => new URLSearchParams({ pack, path });

test("showcase.first-run: both fictional packs open with bundled mesh and texture previews", () => {
  const catalog = showcaseRequest("/api/packs") as Catalog;
  const assets = search();
  expect(catalog.packs.map(({ title }) => title)).toEqual(["Harbor Workshop", "Old Town Market"]);
  expect(catalog.packs.reduce((total, pack) => total + pack.assets, 0)).toBe(assets.length);
  expect(catalog.kinds).toEqual(["static-mesh", "texture"]);
  expect(new Set(assets.map(({ path }) => path)).size).toBe(assets.length);
  for (const asset of assets) {
    expect(asset.path).toMatch(/^\/Game\/Showcase\//);
    expect(asset.previews[0]).toBeTruthy();
    expect(asset.media[0].file).toBeTruthy();
    expect(asset.analyzer).toBeNull();
  }
});

test("showcase.search: prefix, phrase, selected fields and kind/pack filters work on the sample records", () => {
  expect(names({ q: "brass", pack: "market" })).toEqual(["SM_Counter_Scale"]);
  expect(names({ q: '"flared rim"' })).toEqual(["SM_Terracotta_Jar"]);
  expect(names({ q: '"rim flared"' })).toEqual([]);
  expect(names({ q: "terracot", kind: "-static-mesh", in: "name" })).toEqual([
    "T_Terracotta_Pavers",
  ]);
  expect(names({ q: "vessel", in: "name" })).toEqual([]);
  expect(names({ q: "vessel", in: "tags" })).toHaveLength(3);
  expect(names({ q: "vessel", in: "meaning" })).toEqual([]);
  expect(names({ q: "no such asset" })).toEqual([]);
});

test("browse.in: one or several selected fields restrict text search", () => {
  expect(names({ q: "vessel", in: "name" })).toEqual([]);
  expect(names({ q: "vessel", in: "name,tags" })).toEqual(names({ q: "vessel", in: "tags" }));
  expect(names({ q: "vessel", in: "name,tags" })).toHaveLength(3);
});

test("browse.filter: one pack or kind narrows results and clearing includes both", () => {
  const all = search();
  for (const key of ["pack", "kind"] as const) {
    const first = all[0][key];
    expect(search({ [key]: first })).toEqual(all.filter((asset) => asset[key] === first));
    expect(search({ [key]: [...new Set(all.map((asset) => asset[key]))].join(",") })).toEqual(all);
    expect(search({ [key]: "" })).toEqual(all);
  }
});

test("showcase.inspect: stable references resolve to real bundled viewer media", () => {
  const [asset] = search({ q: "signal" });
  expect(showcaseRequest(`/api/asset?${reference(asset)}`)).toMatchObject({
    name: asset.name,
    path: asset.path,
  });
  const scene = showcaseRequest(`/api/scene?${reference(asset)}`) as Scene;
  expect(scene.model).toBe(asset.media[0].file);
  expect(() => showcaseRequest("/api/asset?pack=missing&path=%2FGame%2FUnknown")).toThrow(
    "Example asset not found",
  );
});

test("showcase.isolated: local requests and writes are not served by the sample catalog", () => {
  expect(() => showcaseRequest("/api/projects")).toThrow("Unavailable in the showcase");
  expect(() => showcaseRequest("/api/picks", { list: "favorites" })).toThrow("read-only");
});
