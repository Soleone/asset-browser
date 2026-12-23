import { expect, test } from "vite-plus/test";
import { type Asset } from "@/api";
import {
  actionCounts,
  candidates,
  clipsFor,
  inOrder,
  isFree,
  openSet,
  rolesIn,
  uniqueNames,
} from "@/clips";

const clip = (pack: string, name: string) => ({ pack, path: name, name });
const animation = (pack: string, path: string) =>
  ({
    pack,
    path,
    name: path,
    media: [{ role: "animation", file: `${pack}${path}` }],
  }) as unknown as Asset;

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
      { role: "Open door", pack: "own", path: "/Game/Own/MM_Idle.MM_Idle" },
    ],
  };
  expect(openSet(set, clips)).toEqual({
    chosen: {
      Idle: "own/Game/Own/MM_Idle.MM_Idle",
      Stop: "movesstop_92.glb",
      "Open door": "own/Game/Own/MM_Idle.MM_Idle",
    },
    missing: ["Run"],
  });
});

test("preview.groups: a role finds the names packs give it and not those of another direction", () => {
  const clips = [
    "MM_Walk_Fwd",
    "anim_Walk_Bwd_Loop_L",
    "Zombie_KnockBack_Walk",
    "Jog_Left",
    "Jog_Right",
    "Crouch_Walk_Lt_Rifle",
    "anim_Crouch_Fwd_Loop",
    "Crouch_Run_Forward",
    "Crouch_Run_Left",
    "AS_OpenDoor",
  ].map((name) => animation("p", name));
  const names = (role: string) => clipsFor(role, clips).matching.map(({ name }) => name);
  expect(names("Walk")).toEqual(["MM_Walk_Fwd", "Zombie_KnockBack_Walk"]);
  expect(names("Walk back")).toEqual(["anim_Walk_Bwd_Loop_L"]);
  expect(names("Run left")).toEqual(["Jog_Left"]);
  expect(names("Crouch walk")).toEqual(["anim_Crouch_Fwd_Loop"]);
  expect(names("Crouch left")).toEqual(["Crouch_Walk_Lt_Rifle"]);
  expect(names("Open door")).toEqual(["AS_OpenDoor"]);
});

test("preview.suggest: suggestions come from the pack that has the most of a group", () => {
  const clips = [
    animation("one", "Jump"),
    animation("whole", "Hero_Jump"),
    animation("whole", "Hero_Fall"),
  ];
  expect(
    candidates(["Jump", "Fall", "Land"], clips).map(({ role, found }) => [
      role,
      found.map(({ name }) => name),
    ]),
  ).toEqual([
    ["Jump", ["Hero_Jump", "Jump"]],
    ["Fall", ["Hero_Fall"]],
    ["Land", []],
  ]);
});

test("preview.groups: an action is any name the standard and the set don't have yet", () => {
  const chosen = { Idle: "i", "Open door": undefined };
  expect(rolesIn("Actions", chosen)).toEqual(["Open door"]);
  expect(isFree("open door", chosen)).toBe(false);
  expect(isFree("walk left", chosen)).toBe(false);
  expect(isFree("Pull lever", chosen)).toBe(true);
});

test("preview.audition: each group plays in its order, without roles that have no clip or a clip twice in a row", () => {
  const roles = (...args: Parameters<typeof inOrder>) =>
    inOrder(...args)
      .map(({ role }) => role)
      .join(", ");
  expect(roles("Basics", { Idle: "i", Walk: "w", Run: "r", Stop: "s" })).toBe(
    "Idle, Walk, Run, Walk, Stop",
  );
  expect(roles("Basics", { Walk: "w", Run: "r" })).toBe("Run, Walk");
  expect(roles("Basics", { Walk: "w" })).toBe("Walk");
  const chosen = {
    Idle: "i",
    "Walk left": "l",
    "Run back": "b",
    "Crouch idle": "c",
    "Crouch walk": "cw",
    Death: "d",
    "Open door": "o",
  };
  expect(roles("Directions", chosen)).toBe("Idle, Walk left, Idle, Run back");
  expect(roles("Crouch", chosen)).toBe("Idle, Crouch idle, Crouch walk, Crouch idle");
  expect(roles("Reactions", chosen)).toBe("Idle, Death");
  expect(roles("Actions", chosen)).toBe("Idle, Open door");
  expect(roles("Air", chosen)).toBe("");
});
