import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { startProposal } from "@/agent/GenerationCard";
import type { MeshSnapshot } from "@/api";
import { emptyLibrary, saveBrief } from "@/direction";

const model = (id: string, on = true) => ({ id, label: id, note: "", on, installed: true });
const state = {
  style: "painted",
  models: {
    image: [model("openai", false), model("flux3")],
    mesh: [model("trellis2")],
    motion: [],
  },
  triangleLimits: { prop: [5000, 75000], character: [30000, 120000], creature: [20000, 120000] },
} as unknown as MeshSnapshot;
const library = emptyLibrary();
library.Project = saveBrief(library.Project, {
  id: "crypt",
  revision: 0,
  name: "Crypt",
  general: "cold and wet",
  cues: {},
});

const sent = vi.fn();
beforeEach(() => {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === "imageModel" ? "openai" : null),
  });
  vi.stubGlobal("fetch", (url: string, { body }: { body: string }) => {
    sent(url, JSON.parse(body));
    return Promise.resolve({ ok: true, json: () => ({}) });
  });
});
afterEach(() => vi.unstubAllGlobals());

test("agent.generate: a started asset gets the brief, and a model that is on", async () => {
  await startProposal(
    { type: "prop", prompt: "A coffin", size: 2, quality: "draft" },
    library,
    state,
  );
  expect(sent).toHaveBeenLastCalledWith(
    "/api/drafts",
    expect.objectContaining({
      action: "new",
      prompt: "A coffin",
      size: 2,
      quality: "draft",
      triangles: 5000,
      imageModel: "flux3",
      auto: false,
      direction: expect.objectContaining({ effective: "A coffin\nGame: cold and wet" }),
    }),
  );
});

test("agent.generate: a started sound is saved to its pack", async () => {
  const sound = { type: "sound", prompt: "Drips", seconds: 4, pack: "/gen/Crypt" } as const;
  await startProposal(sound, emptyLibrary(), state);
  expect(sent).toHaveBeenLastCalledWith("/api/generate", {
    pack: "/gen/Crypt",
    prompt: "Drips",
    duration: 4,
    takes: 1,
  });
});

test("agent.generate: a creature keeps the body the agent chose", async () => {
  await startProposal({ type: "creature", prompt: "A cave bear", build: "bear" }, library, state);
  expect(sent).toHaveBeenLastCalledWith(
    "/api/drafts",
    expect.objectContaining({ kind: "creature", build: "bear", triangles: 40000 }),
  );
});
