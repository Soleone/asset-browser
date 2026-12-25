import { expect, test } from "vite-plus/test";
import {
  type Draft,
  type DraftTake,
  type MeshJob,
  type MeshSnapshot,
  metahumanPreviewUrl,
} from "@/api";
import {
  chosenModel,
  draftFailed,
  draftMatches,
  draftState,
  nextStep,
  nextWaiting,
  reachedStep,
  usualSeconds,
} from "@/mesh-jobs";

const draft = (change: Partial<Draft> = {}): Draft => ({
  id: "a",
  kind: "prop",
  prompt: "An urn",
  style: "Dark fantasy",
  createdAt: 0,
  settings: {
    imageModel: "openai",
    takes: 2,
    meshModel: "trellis2",
    quality: "standard",
    triangles: 5000,
  },
  takes: { image: [], cutout: [], mesh: [], finish: [] },
  pick: { image: "1", cutout: null, mesh: null, finish: null },
  saved: [],
  ...change,
});

test("generate.assets: an asset waits for the user unless a step runs or this version is in the pack", () => {
  const done = { image: "1", cutout: "2", mesh: "3", finish: "4" };
  const job = { draft: "a", state: "running" } as MeshJob;
  expect(draftState(draft(), [])).toBe("waiting");
  expect(draftState(draft(), [job])).toBe("working");
  const saved = [{ pack: "Props", path: "urn_1.glb", take: "4" }];
  expect(draftState(draft({ pick: done, saved }), [])).toBe("saved");
  expect(draftState(draft({ pick: { ...done, finish: "5" }, saved }), [])).toBe("waiting");
  expect([reachedStep(draft()), nextStep(draft())]).toEqual(["image", "cutout"]);
});

test("generate.time: the estimate is the middle time of takes by the same model and quality", () => {
  const take = (seconds: number, change: Partial<DraftTake> = {}): DraftTake => ({
    id: String(seconds),
    model: "trellis2",
    quality: "standard",
    seconds,
    ...change,
  });
  const mesh = [
    take(90),
    take(20),
    take(70),
    take(600, { model: "pixal3d" }),
    take(5, { quality: "draft" }),
  ];
  const drafts = [draft({ takes: { image: [], cutout: [], mesh, finish: [] } })];
  expect(usualSeconds(drafts, "mesh", { model: "trellis2", quality: "standard" })).toBe(70);
  expect(usualSeconds([], "mesh", { model: "trellis2", quality: "standard" })).toBeUndefined();
});

test("generate.human-assembly: character drafts carry freeform or metahuman-garment assembly", () => {
  const char = draft({
    kind: "character",
    settings: {
      imageModel: "openai",
      takes: 2,
      meshModel: "trellis2",
      quality: "standard",
      triangles: 30000,
      assembly: "metahuman-garment",
    },
    takes: {
      image: [],
      cutout: [],
      mesh: [],
      finish: [{ id: "f1", assembly: "metahuman-garment" }],
    },
    pick: { image: "1", cutout: "2", mesh: "3", finish: "f1" },
  });
  expect(char.settings.assembly).toBe("metahuman-garment");
  expect(char.takes.finish[0].assembly).toBe("metahuman-garment");
  expect(draftState(char, [])).toBe("waiting");
});

test("generate.metahuman-preview: MH Garment finish takes expose Unreal preview URLs and metadata", () => {
  expect(metahumanPreviewUrl("d1", "f1", "full_front", 1234)).toBe(
    "/api/drafts/d1/f1/metahuman/full_front?v=1234",
  );
  const char = draft({
    kind: "character",
    takes: {
      image: [],
      cutout: [],
      mesh: [],
      finish: [
        {
          id: "f1",
          assembly: "metahuman-garment",
          metahuman: {
            preset: "Celeste",
            hair: "WI_Hair_L_Straight",
            hairColor: "blonde",
            updatedAt: 1234,
            views: { full_front: "finish/f1/metahuman/full_front.png" },
          },
        },
      ],
    },
    pick: { image: "1", cutout: "2", mesh: "3", finish: "f1" },
  });
  expect(char.takes.finish[0].metahuman?.preset).toBe("Celeste");
  expect(char.takes.finish[0].metahuman?.hairColor).toBe("blonde");
});

test("generate.models: without an earlier choice a model on this machine draws, not OpenAI", () => {
  const offered = (...ids: string[]) =>
    ({ image: ids.map((id) => ({ id, on: true })), mesh: [] }) as unknown as MeshSnapshot["models"];
  expect(chosenModel(offered("openai", "flux2"), "image", null).id).toBe("flux2");
  expect(chosenModel(offered("openai", "flux2"), "image", "openai").id).toBe("openai");
  expect(chosenModel(offered("openai"), "image", null).id).toBe("openai");
});

test("generate.find: every word has to be in the description, in any order", () => {
  expect(draftMatches(draft({ prompt: "Iron Key: small" }), "key iron")).toBe(true);
  expect(draftMatches(draft({ prompt: "Iron Key: small" }), "key gold")).toBe(false);
  expect(draftMatches(draft(), "")).toBe(true);
});

test("generate.retry: an error or a rejected game mesh counts as failed, until something works on it", () => {
  const finish = [{ id: "4", review: { ok: false, reason: "a hole" } }];
  const rejected = draft({
    takes: { image: [], cutout: [], mesh: [], finish },
    pick: { image: "1", cutout: "2", mesh: "3", finish: "4" },
  });
  const stopped = draft({ error: { step: "mesh", message: "out of memory" } });
  expect([rejected, stopped, draft()].map((one) => draftFailed(one, "waiting"))).toEqual([
    true,
    true,
    false,
  ]);
  expect(draftFailed(stopped, "working")).toBe(false);
});

test("generate.next: goes on to the next asset of the kind that waits, round to the start of the list", () => {
  const drafts = [
    draft({ id: "first" }),
    draft({ id: "open" }),
    draft({ id: "busy" }),
    draft({ id: "goblin", kind: "character" }),
  ];
  const jobs = [{ draft: "busy", state: "running" } as MeshJob];
  expect(nextWaiting(drafts[1], { drafts, jobs })?.id).toBe("first");
  expect(nextWaiting(drafts[3], { drafts, jobs })).toBeUndefined();
});
