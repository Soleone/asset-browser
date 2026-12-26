import { expect, test } from "vite-plus/test";
import type { FittingAsset } from "@/api";
import { byKind, clipIndex, describeVersions, directionsOf, movesOf, searchMoves } from "@/moves";
import { assign, clipsFromPack, emptySlot, setNameFor, slotFor, slotsOf } from "@/slots";

const clip = (name: string, more: Partial<FittingAsset> = {}) =>
  ({
    pack: "Warrior",
    path: `/Game/${name}.${name}`,
    name,
    kind: "animation",
    ...more,
  }) as FittingAsset;
const clips = (...names: string[]) => names.map((name) => clip(name));
const titles = (list: { title: string }[]) => list.map(({ title }) => title);

test("animations.cards: the directions and versions of an animation share a card, named without the pack's own words", () => {
  const walks = ["Forward", "Backward", "Leftward", "Rightward", "Forward_Left"].flatMap((way) =>
    ["IPC", "Rootmotion"].map((how) => `ARPG_Hero_Anim_Walk_${way}_${how}`),
  );
  const [move, ...rest] = movesOf(clips(...walks));
  expect([move.title, move.category, describeVersions(move), rest]).toEqual([
    "Walk",
    "Walk",
    "5 directions",
    [],
  ]);
  expect(move.versions[0].clip.name).toBe("ARPG_Hero_Anim_Walk_Forward_IPC");
  const ways = directionsOf(move, move.versions[0]);
  expect([...ways.keys()].sort()).toEqual(["B", "F", "FL", "L", "R"]);
  expect([...ways.values()].every(({ label }) => label === "In place")).toBe(true);
});

test("animations.cards: a plain walk beside a backward one goes forward, and a leg or a knock back is no direction", () => {
  const [walk] = movesOf(clips("Walk", "Walk_Bwd"));
  expect(walk.versions.map(({ direction }) => direction)).toEqual(["F", "B"]);
  const [kick] = movesOf(clips("Kick_Left_Leg"));
  expect([kick.title, kick.versions[0].direction]).toEqual(["Kick left leg", undefined]);
  expect(movesOf(clips("Knock_Back"))[0].versions[0].direction).toBeUndefined();
});

test("animations.categories: what generated creatures do has a category too", () => {
  const own = "Slither Dash Strike Rear Threat Breath Pounce TakeOff TailWhip".split(" ");
  const found = new Map(movesOf(clips(...own)).map(({ title, category }) => [title, category]));
  expect(
    own.map((name) => found.get(name.replace(/(?<=.)[A-Z]/, (big) => ` ${big.toLowerCase()}`))),
  ).toEqual(["Walk", "Run", "Attack", "Gesture", "Gesture", "Ability", "Attack", "Fly", "Attack"]);
});

test("animations.categories: a name decides the category until you file the clip yourself", () => {
  const moves = movesOf([
    ...clips("Crouch_Idle", "Zombie_Death_1", "Mystery"),
    clip("AO_Center", { seconds: 0.03 }),
    clip("Neck_Break", { category: "Stealth kills" }),
  ]);
  expect(moves.map(({ title, category, was }) => [title, category, was])).toEqual([
    ["Crouch idle", "Crouch", undefined],
    ["Zombie death", "Death", undefined],
    ["Ao center", "Single poses", undefined],
    ["Mystery", "Other", undefined],
    ["Neck break", "Stealth kills", "Takedown"],
  ]);
  expect(byKind(moves).map(({ kind, count }) => [kind, count])).toEqual([
    ["Walk and run", 1],
    ["Hit and death", 1],
    ["Not sorted", 2],
    ["Your categories", 1],
  ]);
});

test("animations.search: words find what packs call it, the closest version leads, and unknown words are named", () => {
  const moves = movesOf([
    ...clips("Crouch_Walk_L", "Crouch_Walk_BL", "Crouch_Walk_F", "Run_L", "Neck_Break"),
    clip("Emote_07", { caption: "A man shrugs angrily." }),
  ]);
  const { found } = searchMoves(moves, "sneak left");
  expect(found.map(({ version }) => version.clip.name)).toEqual(["Crouch_Walk_L"]);
  expect(titles(searchMoves(moves, "angry").found.map(({ move }) => move))).toEqual([]);
  expect(titles(searchMoves(moves, "shrugs").found.map(({ move }) => move))).toEqual(["Emote"]);
  const neck = searchMoves(moves, "passive neckbreak");
  expect([titles(neck.found.map(({ move }) => move)), neck.unknown]).toEqual([
    ["Neck break"],
    ["passive"],
  ]);
  expect(searchMoves(moves, "submarine").found).toEqual([]);
});

const roles = (list: { role: string }[]) => list.map(({ role }) => role).sort();

test("animations.assign: an animation with directions fills them all, a single direction only its own", () => {
  const moves = movesOf([
    ...clips("Walk_F", "Walk_B", "Walk_L", "Walk_R", "Walk_FL"),
    clip("Limp_Walk", { pack: "Zombies" }),
    clip("Walk_Bwd", { pack: "Zombies" }),
  ]);
  const at = (pack: string, title: string) =>
    moves.find((move) => move.title === title && move.versions[0].clip.pack === pack)!;
  const walk = at("Warrior", "Walk");
  const whole = assign([{ role: "Idle", pack: "A", path: "idle" }], "Walk", walk, walk.versions[0]);
  expect(roles(whole)).toEqual([
    "Idle",
    "Walk",
    "Walk back",
    "Walk forward left",
    "Walk left",
    "Walk right",
  ]);
  const back = at("Zombies", "Walk");
  const mixed = assign(whole, "Walk", back, back.versions[0]);
  expect(mixed.find(({ role }) => role === "Walk back")?.pack).toBe("Zombies");
  expect(mixed).toHaveLength(whole.length);
  const limp = at("Zombies", "Limp walk");
  expect(roles(assign(whole, "Walk", limp, limp.versions[0]))).toEqual(["Idle", "Walk"]);
  expect(roles(emptySlot(whole, "Walk"))).toEqual(["Idle"]);
});

test("animations.slots: directions share their slot, other roles follow, and an animal is asked for what it can do", () => {
  const set = ["Idle", "Walk", "Walk back", "Crouch left", "Stop", "Open door"].map((role) => ({
    role,
    pack: "A",
    path: role,
  }));
  const shape = slotsOf(set, movesOf(clips("Bite_Attack"))).map(({ name, clips }) => [
    name,
    clips.length,
  ]);
  expect(shape).toEqual([
    ["Idle", 1],
    ["Walk", 2],
    ["Crouch walk", 1],
    ["Attack", 0],
    ["Stop", 1],
    ["Open door", 1],
  ]);
  const [sneak, idle] = movesOf(clips("Crouch_Idle", "Sneak_F"));
  expect([slotFor(idle), slotFor(sneak)]).toEqual(["Crouch idle", "Crouch walk"]);
});

test("animations.fill: a pack fills the slots with the plainest it has", () => {
  const moves = movesOf([
    ...clips("Idle", "Idle_Long", "Idle_To_Walk", "Walk_F", "Walk_B", "Walk_L", "Combo_Attack"),
    clip("Run", { pack: "Other" }),
  ]);
  expect(clipsFromPack(moves, "Warrior").map(({ role, path }) => [role, path])).toEqual([
    ["Idle", "/Game/Idle.Idle"],
    ["Walk", "/Game/Walk_F.Walk_F"],
    ["Walk back", "/Game/Walk_B.Walk_B"],
    ["Walk left", "/Game/Walk_L.Walk_L"],
    ["Attack", "/Game/Combo_Attack.Combo_Attack"],
  ]);
});

test("animations.sets: a character's first set is named after it, and a set's clip is found in another pack's copy", () => {
  expect(
    ["town-guard-a-human-watchman_1", "SK_BARGHEST", "SKM_Viking_Full_06"].map(setNameFor),
  ).toEqual(["Town guard", "Barghest", "Viking full"]);
  const find = clipIndex(movesOf(clips("MM_Idle", "MM_Walk")));
  expect(find({ pack: "Fab", path: "/Game/Fab/MM_Idle.MM_Idle" })?.version.clip.name).toBe(
    "MM_Idle",
  );
  expect(find({ pack: "Fab", path: "/Game/Fab/Gone.Gone" })).toBeUndefined();
});
