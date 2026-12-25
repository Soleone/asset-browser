import { expect, test } from "vite-plus/test";
import type {
  Draft,
  FetchJob,
  GenerationJob,
  ImportJob,
  LoadedState,
  MeshJob,
  MeshSnapshot,
} from "@/api";
import { activity, byModel, isGeneration } from "@/activity";

const draft = (id: string) =>
  ({
    id,
    kind: "prop",
    prompt: id,
    takes: { image: [{ id: "1" }], cutout: [], mesh: [], finish: [] },
    pick: { image: "1", cutout: null, mesh: null, finish: null },
    saved: [],
  }) as unknown as Draft;
const job = (id: string, change: Partial<MeshJob>) =>
  ({
    id,
    prompt: id,
    kind: "prop",
    progress: "",
    state: "done",
    results: [],
    ...change,
  }) as MeshJob;
const snapshot = (jobs: MeshJob[], order: Partial<LoadedState["order"][number]>[] = []) =>
  ({
    jobs,
    drafts: ["urn", "axe"].map(draft),
    motions: [],
    loaded: { order },
  }) as unknown as MeshSnapshot;
const ids = (entries: { id: string }[]) => entries.map(({ id }) => id);

test("generate.activity: the queue is in running order and an asset shows once", () => {
  const { running, queued, finished } = activity(
    snapshot([
      job("last", { draft: "axe", state: "queued", queuedAt: 3 }),
      job("next", { action: "export", state: "queued", queuedAt: 1 }),
      job("now", { draft: "urn", state: "running", startedAt: 5 }),
      job("urn-before", { draft: "urn", endedAt: 4 }),
      job("peek", { action: "inspect", endedAt: 3 }),
      job("gone", { draft: "deleted", endedAt: 2 }),
    ]),
    [
      {
        id: "door",
        prompt: "Door",
        state: "done",
        endedAt: 1,
        results: [],
      } as unknown as GenerationJob,
    ],
    [
      {
        id: "add",
        project: "SoulsLoop",
        picked: ["Crate"],
        packs: [],
        phases: [],
        state: "queued",
      } as unknown as FetchJob,
    ],
  );
  expect([ids(running), ids(queued), ids(finished)]).toEqual([
    ["now"],
    ["next", "last", "add"],
    ["door"],
  ]);
});

test("generate.activity-open: a finished job says what it needs and leads there", () => {
  const { finished } = activity(
    snapshot([
      job("picture", { draft: "urn", endedAt: 2 }),
      job("direct", {
        results: [{ pack: "Props", path: "a.glb" }],
        endedAt: 1,
      } as Partial<MeshJob>),
    ]),
    [],
    [],
  );
  expect(finished.map(({ status, opens }) => [status, opens])).toEqual([
    ["Pick a picture", { tab: "prop", asset: "urn" }],
    ["", { pack: "Props", path: "a.glb" }],
  ]);
});

test("generate.queue: waiting jobs show in the order the server runs them, by the model they share", () => {
  const { queued } = activity(
    snapshot(
      ["one", "two", "three"].map((id, at) =>
        job(id, { action: "export", state: "queued", queuedAt: at }),
      ),
      [
        {
          id: "one",
          model: "kimodo",
          steps: [
            { id: "load", usual: 60 },
            { id: "take", usual: 30 },
          ],
          later: [{ id: "save", usual: 5 }],
        },
        { id: "three", model: "kimodo", steps: [{ id: "take" }], later: [] },
        { id: "two", model: "audio", steps: [{ id: "take", usual: 5 }], later: [] },
      ],
    ),
    [],
    [],
  );
  expect(byModel(queued).map(({ model, entries }) => [model, ids(entries)])).toEqual([
    ["kimodo", ["one", "three"]],
    ["audio", ["two"]],
  ]);
  // Others can go between a job's turns. Nothing after a job that never ran before can say when it starts.
  expect(queued.map(({ ahead, takes }) => [ahead, takes])).toEqual([
    [0, 95],
    [90, undefined],
    [undefined, 5],
  ]);
});

test("generate.activity: imports and model downloads show with their state and open their details", () => {
  const models = {
    image: [{ id: "flux2", label: "FLUX.2", progress: "Downloading 2.4 / 12 GB" }],
    mesh: [{ id: "trellis2", label: "TRELLIS.2", progress: "Waiting for the others" }],
    motion: [],
  };
  const state = {
    ...snapshot([]),
    models,
    move: { progress: "Moving 1 of 2" },
  } as unknown as MeshSnapshot;
  const importJob = {
    state: "running",
    stage: true,
    listing: false,
    startedAt: 10,
    status: [],
    live: {
      imported: 1,
      waiting: 2,
      retries: 0,
      eta: null,
      editors: [{ editor: 1, title: "Medieval Village", step: "Downloading" }],
      catalog: [],
      labeled: 0,
      perMinute: 0,
      labelsWaiting: 0,
      rendered: 0,
      renderFailed: 0,
      embedded: 0,
      embedding: false,
      folders: { files: 0, waiting: 0, failed: 0 },
      lanes: [],
      quota: {},
    },
  } as unknown as ImportJob;

  const { running, queued } = activity(state, [], [], importJob);
  expect(running.map(({ id, status, opens }) => [id, status, opens])).toEqual([
    ["import:10", "Medieval Village: Downloading", "import"],
    ["model:flux2", "Downloading 2.4 / 12 GB", "models"],
    ["model:move", "Moving 1 of 2", "models"],
  ]);
  expect(queued.map(({ id, status, opens }) => [id, status, opens])).toEqual([
    ["model:trellis2", "Waiting for the others", "models"],
  ]);
  expect([...running, ...queued].some(isGeneration)).toBe(false);
});

test("generate.activity-open: finished import and Fab library listing lead to Import", () => {
  const doneImport = {
    state: "done",
    stage: true,
    listing: false,
    startedAt: 1,
    endedAt: 5,
    status: [],
    live: {
      imported: 2,
      waiting: 0,
      retries: 0,
      eta: null,
      editors: [],
      catalog: [],
      labeled: 0,
      perMinute: 0,
      labelsWaiting: 0,
      rendered: 0,
      renderFailed: 0,
      embedded: 0,
      embedding: false,
      folders: { files: 0, waiting: 0, failed: 0 },
      lanes: [],
      quota: {},
    },
  } as unknown as ImportJob;
  const listing = {
    state: "running",
    stage: false,
    listing: true,
    startedAt: 2,
    status: [],
  } as unknown as ImportJob;

  expect(activity(null, [], [], doneImport).finished).toMatchObject([
    { id: "import:1", title: "Import", status: "2 packs imported", opens: "import" },
  ]);
  expect(activity(null, [], [], listing).running).toMatchObject([
    {
      id: "import:2",
      title: "Fab library",
      status: "Looking through your Fab library",
      opens: "import",
    },
  ]);
});
