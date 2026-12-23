import { expect, test } from "vite-plus/test";
import { type Asset } from "@/api";
import { actionCounts, openSet, uniqueNames } from "@/clips";

const clip = (pack: string, name: string) => ({ pack, path: name, name });

test("preview.manny: same-named clips show once, the first pack's copy kept", () => {
  const items = [clip("own", "MM_Idle"), clip("fab", "MM_Idle"), clip("fab", "MM_Run_Fwd")];
  expect(uniqueNames(items).map((item) => item.pack + "/" + item.name)).toEqual([
    "own/MM_Idle",
    "fab/MM_Run_Fwd",
  ]);
});

test("preview.manny: action chips count matching clips and skip actions with none", () => {
  const items = [clip("a", "MM_Idle"), clip("a", "Idle_Breathe"), clip("a", "MM_Run_Fwd")];
  expect(actionCounts(items)).toEqual([
    ["Idle", 2],
    ["Run", 1],
  ]);
});

test("preview.sets: a set opens with its own clips, a shipped copy counts, and what is gone is named", () => {
  const animation = (pack: string, path: string) =>
    ({ pack, path, media: [{ role: "animation", file: `${pack}${path}` }] }) as unknown as Asset;
  const clips = [
    animation("own", "/Game/Own/MM_Idle.MM_Idle"),
    animation("moves", "stop_91.glb"),
    animation("moves", "stop_92.glb"),
  ];
  const set = {
    name: "Guard",
    clips: [
      { role: "Idle", pack: "fab", path: "/Game/Fab/MM_Idle.MM_Idle" },
      { role: "Run", pack: "fab", path: "/Game/Fab/MM_Run_Fwd.MM_Run_Fwd" },
      { role: "Stop", pack: "moves", path: "stop_92.glb" },
    ],
  };
  expect(openSet(set, clips)).toEqual({
    chosen: { Idle: "own/Game/Own/MM_Idle.MM_Idle", Stop: "movesstop_92.glb" },
    missing: ["Run"],
  });
});
