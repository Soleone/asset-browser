import { expect, test, vi } from "vite-plus/test";
import {
  assetCopyPath,
  canAddToProject,
  masterLimits,
  startFetch,
  uploadedReference,
  packSource,
  favoriteMeshes,
  setFavoriteMesh,
} from "@/api";

test("browse.pack-source: generated packs take precedence over registered folder roots", () => {
  const catalog = { generatedRoot: "D:/Generated", folderRoots: ["D:/Generated", "D:/Music"] };
  expect(packSource(catalog, "D:/Generated/Undead")).toBe("Generated");
  expect(packSource(catalog, "D:/Music/Generated")).toBe("Folders");
  expect(packSource(catalog, "D:/Music")).toBe("Folders");
  expect(packSource(catalog, "fab-id")).toBe("Fab");
});

test("preview.favorite: a character is listed once and gone when unmarked", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  try {
    setFavoriteMesh("A", true);
    setFavoriteMesh("B", true);
    setFavoriteMesh("B", true);
    expect(favoriteMeshes()).toEqual(["A", "B"]);
    setFavoriteMesh("B", false);
    expect(favoriteMeshes()).toEqual(["A"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("browse.update: offer Add for generated files but not ordinary folder meshes", () => {
  const file = "assets/chest.glb";
  expect(canAddToProject({ kind: "static-mesh", metadata: { file } })).toBe(false);
  expect(
    canAddToProject({ kind: "static-mesh", metadata: { file, generated: { kind: "prop" } } }),
  ).toBe(true);
  expect(
    canAddToProject({
      kind: "skeletal-mesh",
      metadata: { file, generated: { kind: "character" } },
    }),
  ).toBe(true);
});

test("browse.add-motion: a saved motion can be added, a clip from an ordinary folder cannot", () => {
  const file = "assets/walk.glb";
  expect(canAddToProject({ kind: "animation", metadata: { file } })).toBe(false);
  expect(
    canAddToProject({ kind: "animation", metadata: { file, generated: { kind: "motion" } } }),
  ).toBe(true);
});

test("browse.add-sound: a generated sound can be added, one from an ordinary folder cannot", () => {
  const file = "sounds/bell.wav";
  expect(canAddToProject({ kind: "sound", metadata: { file } })).toBe(false);
  expect(
    canAddToProject({ kind: "sound", metadata: { file, generated: { prompt: "A bell" } } }),
  ).toBe(true);
});

test("browse.update: normal adds never send approval; updates send the reviewed token", async () => {
  const bodies: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({ job: {} });
  });
  try {
    const target = { project: "Trial", pack: "Props", path: "chest.glb" };
    await startFetch(target);
    await startFetch({ ...target, update: "reviewed" });
    expect(bodies).toEqual([target, { ...target, update: "reviewed" }]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("generate.creature: a saved creature can be exported and added to a project", () => {
  const creature = {
    kind: "skeletal-mesh",
    metadata: { file: "a.glb", generated: { kind: "creature" } },
  };
  expect(masterLimits(creature)).toEqual({ min: 10000, max: 40000 });
  expect(canAddToProject(creature)).toBe(true);
});

test("generate.master: limit targets by generated kind and leave normal assets alone", () => {
  expect(
    masterLimits({ kind: "skeletal-mesh", metadata: { generated: { kind: "character" } } }),
  ).toEqual({ min: 30000, max: 120000 });
  expect(masterLimits({ kind: "static-mesh", metadata: { generated: { kind: "prop" } } })).toEqual({
    min: 5000,
    max: 75000,
  });
  expect(masterLimits({ kind: "static-mesh", metadata: {} })).toBeNull();
});

test("generate.reference: preserve PNG bytes and reject a renamed file", () => {
  const png = "iVBORw0KGgoAAAANSUhEUg==";
  expect(uploadedReference(`data:image/png;base64,${png}`)).toBe(png);
  expect(() => uploadedReference("data:image/png;base64,SGVsbG8=")).toThrow(/PNG/);
});

test("browse.copy-path: folder assets copy the full original file path", () => {
  const file = "D:\\Sound Library\\audio\\ui-audio\\click.ogg";
  expect(assetCopyPath({ path: "click.ogg", metadata: { file } })).toBe(file);
});

test("browse.copy-path: Unreal assets keep their object path", () => {
  const path = "/Game/Props/SM_Chair.SM_Chair";
  expect(assetCopyPath({ path, metadata: {} })).toBe(path);
});
