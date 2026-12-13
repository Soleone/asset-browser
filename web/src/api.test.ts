import { expect, test, vi } from "vite-plus/test";
import { assetCopyPath, canAddToProject, masterLimits, startFetch, uploadedReference } from "@/api";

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
