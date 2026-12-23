import { expect, test } from "vite-plus/test";
import { type Draft, type DraftTake, type MeshJob, type Motion, metahumanPreviewUrl } from "@/api";
import { draftState, nextStep, reachedStep, usualMotionSeconds, usualSeconds } from "@/mesh-jobs";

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

test("generate.motion-progress: each phase takes its middle time, and generating counts by take", () => {
  const motion = (seconds?: Motion["seconds"]) => ({ seconds }) as Motion;
  const motions = [
    motion({ load: 100, take: 10, fit: 40 }),
    motion(),
    motion({ load: 60, take: 30, fit: 20 }),
    motion({ load: 80, take: 12, fit: 30 }),
  ];
  expect(usualMotionSeconds(motions, 3)).toEqual({ load: 80, generate: 36, fit: 30 });
  expect(usualMotionSeconds([motion()], 3)).toBeUndefined();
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
