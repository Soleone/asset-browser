import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { Asset, Catalog, Character, Fitting, PickList, ProjectScan, Scene } from "../api";
import { type ShowcaseAsset, type ShowcaseProject, createShowcase } from "./catalog";

const row = (
  pack: string,
  name: string,
  kind: string,
  prompt: string,
  rig: "ue5" | null = null,
): ShowcaseAsset => {
  const role = { sound: "audio" as const, animation: "animation" as const }[kind] ?? "model";
  return {
    pack: `generated/${pack}`,
    path: `${name}.glb`,
    name,
    kind,
    rig,
    metadata: { generated: { prompt } },
    facts: [],
    text: name,
    previews: [`files/${name}.webp`],
    media: [{ role, file: `files/${name}.glb`, bytes: 1 }],
  };
};
const rows = [
  row("Beasts", "red-dragon_1", "skeletal-mesh", "a horned red dragon"),
  row("Kit", "knight_1", "skeletal-mesh", "a knight in plate armor", "ue5"),
  row("Kit", "witch_1", "skeletal-mesh", "an old woman in a green robe", "ue5"),
  row("Kit", "oak-chest_1", "static-mesh", "a wooden chest, closed"),
  row("Kit", "throne_1", "static-mesh", "a throne for a dragon"),
  row("Movement", "walk_1", "animation", "a person walks forward", "ue5"),
  row("Sounds", "bat_1", "sound", "a bat screeches"),
];

const project: ShowcaseProject = {
  name: "Game",
  groups: [
    { id: "area.keep", label: "Keep", name: "Keep", assets: [1, 3] },
    { id: "area.keep/hall", label: "Hall", name: "Keep / Hall", assets: [3] },
    { id: "enemy", label: "Enemies", name: "Enemies", assets: [1] },
  ],
  labels: { 1: "First boss" },
};

const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
  });
});
const open = (assets = rows) => {
  const request = createShowcase(assets, [], project, "/library/");
  const search = (query: Record<string, string> = {}) =>
    request(`/api/search?${new URLSearchParams(query)}`) as {
      results: Asset[];
      nextOffset: number | null;
      kindCounts: Record<string, number>;
    };
  return {
    request,
    search,
    names: (query: Record<string, string>) => search(query).results.map(({ name }) => name),
  };
};
const at = ({ pack, path }: { pack: string; path: string }) => new URLSearchParams({ pack, path });

test("showcase.first-run: the packs count as generated and every file comes from the library", () => {
  const { request, search } = open();
  const catalog = request("/api/packs") as Catalog;
  expect(catalog.packs.map(({ title, assets }) => [title, assets])).toEqual([
    ["Beasts", 1],
    ["Kit", 4],
    ["Movement", 1],
    ["Sounds", 1],
  ]);
  expect(catalog.packs.every(({ pack }) => pack.startsWith(`${catalog.generatedRoot}/`))).toBe(
    true,
  );
  for (const { media, previews } of search().results)
    expect([...previews, media[0].file].every((file) => file.startsWith("/library/files/"))).toBe(
      true,
    );
});

test("showcase.search: words, plurals, phrases and filters work, with names first", () => {
  const { names, search } = open();
  expect(names({ q: "dragon" })).toEqual(["red-dragon_1", "throne_1"]);
  expect(names({ q: "knights" })).toEqual(["knight_1"]);
  expect(names({ q: '"plate armor"' })).toEqual(["knight_1"]);
  expect(names({ q: '"armor plate"' })).toEqual([]);
  expect(names({ q: "wood", in: "name" })).toEqual([]);
  expect(names({ pack: "generated/Kit", kind: "-skeletal-mesh" })).toEqual([
    "oak-chest_1",
    "throne_1",
  ]);
  expect(names({ skeleton: "ue5-mannequin" })).toEqual(["knight_1", "witch_1", "walk_1"]);
  expect(search({ kind: "sound" }).kindCounts["static-mesh"]).toBe(2);
});

test("showcase.search: a long result comes in pages", () => {
  const { search } = open(
    Array.from({ length: 70 }, (_, i) => row("Kit", `crate_${i}`, "static-mesh", "a crate")),
  );
  expect(search().nextOffset).toBe(60);
  expect(search({ offset: "60" })).toMatchObject({ nextOffset: null });
  expect(search({ offset: "60" }).results).toHaveLength(10);
});

test("showcase.inspect: clips play on every character, and on the chosen one", () => {
  const { request, search } = open();
  const [clip] = search({ kind: "animation" }).results;
  const { fits } = request(`/api/fitting?${at(clip)}`) as Fitting;
  expect(fits.map(({ name }) => name)).toEqual(["knight_1", "witch_1"]);
  const scene = (mesh: string) =>
    request(`/api/scene?${at(clip)}&${new URLSearchParams({ mesh })}`) as Scene;
  expect(scene("").mesh?.name).toBe("knight_1");
  expect(scene(`${fits[1].pack}\n${fits[1].path}`)).toMatchObject({
    model: "/library/files/witch_1.glb",
    animation: "/library/files/walk_1.glb",
  });
  const { characters } = request("/api/characters") as { characters: Character[] };
  expect(characters.map(({ name }) => name)).toEqual(["knight_1", "witch_1"]);
  const [dragon] = search({ q: "dragon" }).results;
  expect(request(`/api/fitting?${at(dragon)}`)).toEqual({ rig: null, fits: [] });
});

test("showcase.inspect: a creature plays the animations in its own file", () => {
  const made = { kind: "creature", clips: { Idle: {}, Walk: {} } };
  const { request, search } = open([{ ...rows[0], metadata: { generated: made } }]);
  const { fits } = request(`/api/fitting?${at(search().results[0])}`) as Fitting;
  expect(fits.map(({ name }) => name)).toEqual(["Idle", "Walk"]);
  const model = "/library/files/red-dragon_1.glb";
  expect(request(`/api/scene?${at(fits[1])}`)).toMatchObject({ model, clip: "Walk" });
  const { characters } = request("/api/characters") as { characters: Character[] };
  expect(characters.map(({ name }) => name)).toEqual(["red-dragon_1"]);
});

test("showcase.lists: stars and lists last in this browser and filter the grid", () => {
  const { request } = open();
  request("/api/picks", { list: "favorites", ...rowAt(3), picked: true });
  request("/api/lists", { list: "crypt" });
  const added = { list: "crypt", pack: "generated/Kit", paths: ["knight_1.glb", "witch_1.glb"] };
  expect(request("/api/picks", added)).toMatchObject({ added: 2 });
  expect(request("/api/picks", added)).toMatchObject({ added: 0 });

  const again = open();
  const { lists } = again.request("/api/picks?list=crypt") as { lists: PickList[] };
  expect(lists).toEqual([
    { list: "favorites", assets: 1 },
    { list: "crypt", assets: 2 },
  ]);
  expect(again.names({ list: "favorites" })).toEqual(["oak-chest_1"]);
  again.request("/api/picks", { list: "favorites", ...rowAt(3), picked: false });
  expect(again.names({ list: "favorites" })).toEqual([]);
});
const rowAt = (i: number) => ({ pack: rows[i].pack, path: rows[i].path });

test("showcase.project: the sample game has places, an inventory and labels to browse by", () => {
  const { request, search, names } = open();
  const { scan } = request("/api/projects/scan?project=Game") as { scan: ProjectScan };
  expect([scan.assets, scan.groups.map(({ assets }) => assets)]).toEqual([2, [2, 1, 1]]);
  expect(names({ project: "Game", onlyProject: "1" })).toEqual(["knight_1", "oak-chest_1"]);
  expect(names({ project: "Game", onlyProject: "1", group: "area.keep/hall" })).toEqual([
    "oak-chest_1",
  ]);
  expect(search({ project: "Game" }).results.filter(({ inProject }) => inProject)).toHaveLength(2);
  expect(request(`/api/projects/groups?${at(rowAt(1))}`)).toEqual({
    groups: ["area.keep", "enemy"],
  });

  expect(names({ labeled: "1" })).toEqual(["knight_1"]);
  request("/api/labels", { project: "Game", assets: [{ ...rowAt(3), label: "Holds a key" }] });
  request("/api/labels", { project: "Game", assets: [{ ...rowAt(1), label: "" }] });
  expect(search({ labeled: "1" }).results.map(({ labels }) => labels[0].label)).toEqual([
    "Holds a key",
  ]);
});

test("showcase.isolated: what needs a computer behind it is not answered", () => {
  const { request } = open();
  expect(() => request("/api/setup")).toThrow("Unavailable in the demo");
  expect(() => request("/api/import/start", {})).toThrow("Unavailable in the demo");
});
