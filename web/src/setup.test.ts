import { afterEach, expect, test, vi } from "vite-plus/test";
import { agentSettings, applySettings, effortOf } from "@/setup";

afterEach(() => vi.unstubAllGlobals());

const answers = (...list: (object | Error)[]) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      const next = list.shift();
      if (!next || next instanceof Error) throw next ?? new Error("asked too often");
      return { ok: true, json: async () => next };
    }),
  );

test("settings.save: the page waits through the moment nothing answers", async () => {
  const after = { startedAt: 2, waiting: false };
  answers(
    { startedAt: 1, reopens: true },
    { startedAt: 1, waiting: false },
    new TypeError("closed"),
    after,
  );
  expect(await applySettings({ cache: "/packs" }, 0)).toEqual(after);
});

test("settings.save: it doesn't wait for a job that is running", async () => {
  const waiting = { startedAt: 1, waiting: true };
  answers({ startedAt: 1, reopens: true }, waiting);
  expect(await applySettings({ cache: "/packs" }, 0)).toEqual(waiting);
});

test("settings.save: a change that is in effect already needs no waiting", async () => {
  const changed = { startedAt: 1, waiting: true, reopens: false };
  answers(changed);
  expect(await applySettings({ meshModels: "/models" }, 0)).toEqual(changed);
});

test("settings.agent: new models keep how hard the same agent thinks", () => {
  const before = agentSettings("codex", "small", "smart", {
    vision: ["codex:old:low"],
    llms: { smart: ["claude:other:high"] },
  });
  expect(before).toEqual({
    vision: ["codex:small:low"],
    llms: { small: ["codex:small:low"], smart: ["codex:smart:medium"] },
  });
});

test("settings.agent: each model gets the effort chosen for it", () => {
  const before = { vision: ["codex:old:low"] };
  const efforts = { small: "max", smart: "high" };
  expect(agentSettings("codex", "small", "smart", before, efforts)).toEqual({
    vision: ["codex:small:max"],
    llms: { small: ["codex:small:max"], smart: ["codex:smart:high"] },
  });
});

test("settings.agent: another model keeps the effort if it supports it", () => {
  expect(effortOf(["low", "medium", "max"], "max")).toBe("max");
  expect(effortOf(["low", "medium"], "max")).toBe("medium");
  expect(effortOf(["high"], "low")).toBe("high");
  expect(effortOf([], "max")).toBe("medium");
});
