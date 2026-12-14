import { expect, test } from "vite-plus/test";
import { actionCounts, uniqueNames } from "@/clips";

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
