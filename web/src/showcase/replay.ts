import {
  type Draft,
  type DraftStep,
  type MeshJob,
  type MeshKind,
  type MeshSnapshot,
  draftSteps,
} from "../api";

/** One finished run of the app, as scripts/export-showcase.mjs writes it. Takes are named after their files. */
export type ReplayRun = {
  id: string;
  kind: MeshKind;
  prompt: string;
  style: string;
  /** Already finished when the demo opens. The others wait for a visitor to start them. */
  made?: boolean;
  saved: { pack: string; path: string };
  takes: Draft["takes"];
};

const paces: Record<DraftStep, { name: string; seconds: number }> = {
  image: { name: "Drawing 4 pictures", seconds: 3 },
  cutout: { name: "Removing the background", seconds: 1.5 },
  mesh: { name: "Building the mesh", seconds: 5 },
  finish: { name: "Making the game mesh", seconds: 4 },
};
const picture = (run: ReplayRun) => run.takes.cutout[0].from!;

type Replay = {
  run: ReplayRun;
  /** The last step a visitor has seen, none while the first one is drawn. */
  reached: DraftStep | null;
  picked: string;
  createdAt: number;
  job?: { step: DraftStep; startedAt: number };
};

/** Plays finished runs back a step at a time, in seconds instead of minutes. */
export function createReplay(runs: ReplayRun[]) {
  const replays = new Map<string, Replay>(
    runs
      .filter(({ made }) => made)
      .map((run) => [run.id, { run, reached: "finish", picked: picture(run), createdAt: 0 }]),
  );
  const settle = () => {
    for (const replay of replays.values()) {
      const { job } = replay;
      if (!job || Date.now() < job.startedAt + paces[job.step].seconds * 1000) continue;
      replay.reached = job.step;
      delete replay.job;
    }
  };

  function draftOf({ run, reached, picked, createdAt }: Replay): Draft {
    const has = (step: DraftStep) =>
      reached !== null && draftSteps.indexOf(step) <= draftSteps.indexOf(reached);
    const each = <T>(make: (step: DraftStep) => T) =>
      Object.fromEntries(draftSteps.map((step) => [step, make(step)])) as Record<DraftStep, T>;
    const finished = run.takes.finish[0];
    return {
      id: run.id,
      kind: run.kind,
      prompt: run.prompt,
      style: run.style,
      createdAt,
      settings: {
        imageModel: "flux2",
        takes: run.takes.image.length,
        meshModel: "trellis2",
        quality: "standard",
        triangles: finished.triangles!,
      },
      takes: each((step) =>
        has(step)
          ? run.takes[step].map((take) => ({
              ...take,
              picture: step === "mesh" ? undefined : take.id,
              scene: step === "mesh" || step === "finish" ? take.id : undefined,
            }))
          : [],
      ),
      pick: each((step) => (!has(step) ? null : step === "image" ? picked : run.takes[step][0].id)),
      saved: has("finish") ? [{ ...run.saved, take: finished.id }] : [],
    };
  }

  const jobOf = ({ run, job, createdAt }: Replay): MeshJob[] => {
    if (!job) return [];
    const { name, seconds } = paces[job.step];
    const { step, startedAt } = job;
    return [
      {
        id: run.id,
        action: "draft",
        kind: run.kind,
        prompt: run.prompt,
        draft: run.id,
        step,
        state: "running",
        progress: name,
        queuedAt: createdAt,
        startedAt,
        steps: [{ id: step, name, usual: seconds, startedAt }],
        results: [],
      },
    ];
  };

  const start = (replay: Replay, step: DraftStep) => {
    replay.job = { step, startedAt: Date.now() };
  };

  return {
    snapshot: (): MeshSnapshot => {
      settle();
      const shown = [...replays.values()].sort((a, b) => b.createdAt - a.createdAt);
      const model = { note: "", on: true, installed: true };
      return {
        drafts: shown.map(draftOf),
        jobs: shown.flatMap(jobOf),
        examples: runs.map((run) => ({
          id: run.id,
          kind: run.kind,
          prompt: run.prompt,
          picture: picture(run),
        })),
        checking: [],
        motions: [],
        style: runs[0]?.style ?? "",
        models: {
          image: [{ ...model, id: "flux2", label: "FLUX.2 klein" }],
          mesh: [{ ...model, id: "trellis2", label: "TRELLIS.2" }],
          motion: [],
        },
        checkedBy: [],
        plannedBy: [],
        move: {},
        setup: null,
        loaded: {
          working: false,
          keepMinutes: null,
          grouped: false,
          order: [],
          loadSeconds: {},
          savesSeconds: 0,
          sound: false,
        },
        triangleLimits: { prop: [0, 0], character: [0, 0], creature: [0, 0] },
        creatureBuilds: {},
        headCounts: [],
        oneHeaded: [],
      };
    },
    act: ({ action, id, take }: Record<string, unknown>) => {
      settle();
      const run = runs.find((entry) => entry.id === id);
      if (!run) throw new Error("Unavailable in the demo.");
      const replay = replays.get(run.id);
      if (action === "new" && !replay) {
        const next = { run, reached: null, picked: picture(run), createdAt: Date.now() };
        replays.set(run.id, next);
        start(next, "image");
      } else if (action === "pick" && replay) {
        replay.picked = take as string;
      } else if (action === "run" && replay?.reached && !replay.job) {
        const next = draftSteps[draftSteps.indexOf(replay.reached) + 1];
        if (next) start(replay, next);
      } else throw new Error("Unavailable in the demo.");
      return { draft: draftOf(replays.get(run.id)!) };
    },
  };
}
