import { type FittingAsset, assetKey } from "@/api";

/** The categories by kind, in the order they are listed. The names of kinds and categories are what the page shows. */
const KINDS = {
  "Idle and gestures": ["Idle", "Gesture", "Sit"],
  "Walk and run": ["Walk", "Run", "Crouch", "Turn"],
  "Jump and fall": ["Jump", "Fall", "Land", "Flip", "Fly"],
  "Climb and swim": ["Climb", "Ladder", "Ledge", "Vault", "Balance", "Slide and crawl", "Swim"],
  "Attack and defend": ["Attack", "Takedown", "Shoot", "Ability", "Block", "Dodge", "Throw"],
  "Weapon handling": ["Draw weapon", "Reload"],
  "Hit and death": ["Hit", "Knocked back", "Stunned", "Get up", "Death"],
  "Pick up and use": ["Pick up", "Doors and levers", "Eat and drink", "Work"],
  "Not sorted": ["Single poses", "Other"],
} satisfies Record<string, string[]>;
/** Categories you named yourself. */
export const YOURS = "Your categories";
const KIND_OF = new Map(
  Object.entries(KINDS).flatMap(([kind, names]) => names.map((name) => [name, kind] as const)),
);
export const kindOf = (category: string) => KIND_OF.get(category) ?? YOURS;
const ORDER = [...KIND_OF.keys()];

// The words that tell a category, the most telling first: a crouched idle is a crouch, a jump attack an attack.
const TELLS: [category: string, words: RegExp][] = [
  // On their own these are what generated creatures call a fast slither and breathing fire.
  ["Run", /^dash$/],
  ["Ability", /^breath$/],
  ["Gesture", /\b(emote|kiss)/],
  ["Takedown", /\b(neck ?break|finisher|execut|takedown|assassinat|counter victim)/],
  ["Death", /\b(death|die|dead|dying)/],
  ["Stunned", /\b(stun|frozen|dizzy|on fire)/],
  ["Knocked back", /knock|stagger|\bragdoll/],
  ["Get up", /\b(get ?up|stand up)/],
  ["Hit", /\b(hit|damage|hurt|flinch|impact|injured|pain)/],
  ["Ladder", /\bladder/],
  ["Ledge", /\b(ledge|hang)/],
  ["Vault", /\b(vault|mantle|obstacle)/],
  ["Balance", /\b(balance|beam)/],
  ["Slide and crawl", /\b(slid|crawl|prone)/],
  ["Swim", /\bswim/],
  ["Climb", /\b(climb|rope|zip ?line|wall ?run)/],
  ["Dodge", /\b(dodge|roll|evade|dash)/],
  ["Block", /\b(block|parry)/],
  ["Reload", /\breload/],
  ["Draw weapon", /\b(equip|unequip|holster|draw|sheath|unsheath)/],
  ["Throw", /\b(throw|grenade)/],
  [
    "Attack",
    /\b(attack|atk|combo|punch|kick|slash|swing|strike|bite|stab|smash|melee|slam|claw|headbutt|pounce|sting|stomp|swipe|thrust|gore|ram\b|swoop|tail ?whip)/,
  ],
  ["Shoot", /\b(fire|shoot|shot|aim|ironsight|burst)/],
  ["Flip", /\b(flip|backflip|cart ?wheel|handspring|somersault)/],
  ["Fly", /\b(fly|flight|hover|glid|levitat|take ?off)/],
  ["Jump", /\b(jump|leap)/],
  ["Fall", /\bfall/],
  ["Land", /\bland/],
  ["Crouch", /\b(crouch|sneak|stealth)/],
  ["Turn", /\b(turn|rotat|pivot)/],
  ["Walk", /\b(walk|side ?step|strafe|shuffle|march|slither|scuttle)/],
  ["Run", /\b(run|jog|trot|sprint|gallop)/],
  ["Ability", /\b(ability|cast|spell|ultimate|magic|buff|blast|[qer]|[lr]mb)\b/],
  ["Doors and levers", /\b(door|lever|valve|button|gate|open|close)/],
  ["Pick up", /\b(pick|grab|carry|lift|loot)/],
  ["Eat and drink", /\b(eat|drink|smok)/],
  ["Work", /\b(use|interact|craft|phone|typ|work|dig|chop|repair|hammer|read|push|pull)/],
  ["Sit", /\b(sit|seat|sleep|lying)/],
  [
    "Gesture",
    /\b(talk|gesture|danc|wave|taunt|cheer|laugh|clap|salute|hug|celebrat|shrug|explain|bow|scream|yell|shout|threat|howl|roar|rear$)/,
  ],
  ["Idle", /\b(idle|stand|breath|relax|wait|rest|look|pose|lean|guard)/],
];

export const DIRECTIONS = {
  FL: "forward left",
  F: "forward",
  FR: "forward right",
  L: "left",
  R: "right",
  BL: "back left",
  B: "back",
  BR: "back right",
} as const;
export type Direction = keyof typeof DIRECTIONS;

/** One file of an animation: a direction it goes, or another version of it. */
export type Version = {
  clip: FittingAsset;
  direction?: Direction;
  /** How it differs from the animation's others besides the direction, such as "start" or "in place". */
  label: string;
};
/** An animation as people think of it: one card for all its directions and versions, which packs ship as a file each. */
export type Move = {
  key: string;
  title: string;
  category: string;
  /** Where its name put it, when that isn't where you filed it. */
  was?: string;
  versions: Version[];
};

const SIDE: Record<string, string> = Object.fromEntries(
  [
    ["F", "fwd forward front"],
    ["B", "bwd backward backwards back"],
    ["L", "left lt lft leftward l"],
    ["R", "right rt rgt rightward r"],
    ["FL", "fl"],
    ["FR", "fr"],
    ["BL", "bl"],
    ["BR", "br"],
  ].flatMap(([direction, words]) => words.split(" ").map((word) => [word, direction])),
);
const PHASE: Record<string, string> = {
  start: "start",
  begin: "start",
  intro: "start",
  enter: "start",
  loop: "loop",
  stop: "stop",
  end: "end",
  outro: "end",
  exit: "end",
  recovery: "end",
  apex: "top",
  rootmotion: "travels",
  rm: "travels",
  root: "travels",
  ip: "in place",
  ipc: "in place",
  inplace: "in place",
  additive: "additive",
  fast: "fast",
  slow: "slow",
  uphill: "uphill",
  downhill: "downhill",
};
// Says how the file was made, not what moves.
const NOISE = new Set(
  "a an anim animation anims animseq sequence seq as am mm msa uta sk skm ue ue4 ue5 manny quinn mannequin cycle montage motion".split(
    " ",
  ),
);
const LIMBS = new Set(["leg", "hand", "arm", "foot"]);

const wordsOf = (name: string) =>
  (name.match(/[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|\d+/g) ?? []).map((word) =>
    word.toLowerCase(),
  );

/** Words most of a pack's clips start with, such as its name, which say nothing about one of them. */
function packWords(names: string[][]) {
  const cut = new Set(NOISE);
  const start = (words: string[]) => words.findIndex((word) => !cut.has(word));
  for (;;) {
    const firsts = names.flatMap((words) => {
      const at = start(words);
      return at >= 0 && at < words.length - 1 ? [words[at]] : [];
    });
    const common = [...new Set(firsts)].find((word) => {
      const count = firsts.filter((first) => first === word).length;
      return (
        count >= 8 &&
        count > firsts.length / 2 &&
        !(word in SIDE) &&
        !TELLS.some(([, tell]) => tell.test(word))
      );
    });
    if (!common) return cut;
    cut.add(common);
  }
}

const capital = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1);

/** Walk_F and Walk_B are directions next to a Walk_L. On their own they are the sixth and the second walk. */
function spellSides(words: string[], pack: Set<string>) {
  const full: Record<string, string> = { f: "forward", b: "back" };
  return words.map((word, i) =>
    word in full && pack.has(words.with(i, "l").join(" ")) ? full[word] : word,
  );
}

function read(words: string[], cut: Set<string>) {
  const start = words.findIndex((word) => !cut.has(word));
  const rest = start < 0 ? words : words.slice(start);
  const base: string[] = [];
  const labels: string[] = [];
  let sides = "";
  rest.forEach((word, i) => {
    const limb = LIMBS.has(rest[i + 1]);
    const knock = word === "back" && rest[i - 1] === "knock";
    const degrees = /^(45|90|135|180|360)$/.test(word);
    if (word in SIDE && !limb && !knock) sides += SIDE[word];
    else if (word in PHASE && i > 0) labels.push(PHASE[word]);
    else if (degrees) labels.push(`${word}°`);
    else if (/^\d+$/.test(word) || (word.length === 1 && base.length))
      labels.push(word.toUpperCase());
    else if (!NOISE.has(word)) base.push(word);
  });
  // "Left_Fwd" and "Fwd_Left" are one direction, "Forward_To_Back" is none.
  const has = (side: string) => sides.includes(side);
  const along = has("F") && has("B") ? "" : has("F") ? "F" : has("B") ? "B" : "";
  const across = has("L") && has("R") ? "" : has("L") ? "L" : has("R") ? "R" : "";
  return {
    title: capital((base.length ? base : rest).join(" ")),
    direction: (along + across || undefined) as Direction | undefined,
    label: capital([...new Set(labels)].join(" ")),
  };
}

function categoryOf(words: string[], seconds: number | null) {
  // Packs ship single frames to blend toward, such as aim offsets.
  if (seconds !== null && seconds < 0.12) return "Single poses";
  const text = words.join(" ");
  return TELLS.find(([, tell]) => tell.test(text))?.[0] ?? "Other";
}

/** Orders animations of a category from "Walk" itself to the most particular walk. */
export function plainestFirst(category: string) {
  const plain = ({ title }: Move) =>
    Number(title.toLowerCase() !== category.toLowerCase()) * 9 +
    title.split(" ").length +
    // On the way into or out of something, so it can't go on by itself.
    Number(/\b(to|transition|turn)\b/i.test(title)) * 9;
  return (a: Move, b: Move) =>
    plain(a) - plain(b) ||
    a.title.localeCompare(b.title, undefined, { numeric: true }) ||
    b.versions.length - a.versions.length;
}

/** The clips a character can play as animations: the files of one that differ in direction or version share a card. */
export function movesOf(clips: FittingAsset[]): Move[] {
  const moves = new Map<string, Move>();
  for (const [pack, own] of Map.groupBy(clips, (clip) => clip.pack)) {
    const spelled = own.map(({ name }) => wordsOf(name));
    const known = new Set(spelled.map((words) => words.join(" ")));
    const names = spelled.map((words) => spellSides(words, known));
    const cut = packWords(names);
    own.forEach((clip, i) => {
      const { title, direction, label } = read(names[i], cut);
      const was = categoryOf(names[i], clip.seconds ?? null);
      const category = clip.category ?? was;
      const key = `${pack}\n${title}\n${category}`;
      const move = moves.get(key) ?? { key, title, category, versions: [] };
      if (category !== was) move.was = was;
      move.versions.push({ clip, direction, label });
      moves.set(key, move);
    });
  }
  const place = (category: string) => ORDER.indexOf(category) + 1 || ORDER.length + 1;
  for (const { versions } of moves.values()) {
    // Next to a backward one, a plain walk is the forward one.
    if (versions.some(({ direction }) => direction === "B"))
      for (const version of versions)
        if (!version.direction && !versions.some((v) => v.direction === "F" && same(v, version)))
          version.direction = "F";
    versions.sort(
      (a, b) =>
        Number(b.direction === "F") - Number(a.direction === "F") ||
        labelPlace(a) - labelPlace(b) ||
        a.label.length - b.label.length ||
        a.clip.name.localeCompare(b.clip.name, undefined, { numeric: true }),
    );
  }
  return [...Map.groupBy(moves.values(), ({ category }) => category)]
    .sort(([a], [b]) => place(a) - place(b) || a.localeCompare(b))
    .flatMap(([category, moves]) => moves.sort(plainestFirst(category)));
}

const FIRST = ["", "In place", "Loop", "Start"];
const labelPlace = ({ label }: Version) => FIRST.indexOf(label) + 1 || FIRST.length + 1;
const same = (a: Version, b: Version) => a.label === b.label;

/** The versions that go another way than this one but are otherwise the same, itself included, by direction. */
export function directionsOf(move: Move, version: Version) {
  const found = new Map<Direction, Version>();
  for (const other of move.versions)
    if (other.direction && same(other, version) && !found.has(other.direction))
      found.set(other.direction, other);
  return found;
}

export const describeVersions = (move: Move) => {
  const directions = new Set(move.versions.flatMap(({ direction }) => direction ?? [])).size;
  if (directions > 2) return `${directions} directions`;
  return move.versions.length > 1 ? `${move.versions.length} versions` : "";
};

/** Categories with their number of animations, by kind. A kind without any is left out. */
export function byKind(moves: Move[]) {
  const counts = new Map<string, number>();
  for (const { category } of moves) counts.set(category, (counts.get(category) ?? 0) + 1);
  return [...Map.groupBy(counts, ([category]) => kindOf(category))].map(([kind, categories]) => ({
    kind,
    count: categories.reduce((sum, [, count]) => sum + count, 0),
    categories: categories.map(([category, count]) => ({ category, count })),
  }));
}

// What people type for what packs write.
const ALSO: Record<string, string> = {
  sneak: "crouch stealth",
  die: "death dead dying",
  hurt: "hit damage injured",
  kill: "takedown execute stab",
  sword: "slash swing melee",
  punch: "melee unarmed",
  sprint: "run",
  jog: "run",
  strafe: "left right",
  shoot: "fire shot",
  gun: "rifle pistol fire shoot",
  talk: "gesture explain",
  forward: "fwd",
  backward: "bwd back",
  roll: "dodge evade",
  dodge: "evade roll",
  flip: "backflip somersault",
};

const starts = (text: string, word: string) => text.includes(` ${word}`);

/**
 * The animations every word fits, the closest first, each with the version that fits best. Names count more than what
 * an agent wrote about the clip, and a word also finds others packs use for it. Words nothing has are left out and named.
 */
export function searchMoves(moves: Move[], query: string) {
  const texts = moves.flatMap((move) =>
    move.versions.map((version) => {
      const { clip, direction, label } = version;
      const toward = direction ? DIRECTIONS[direction] : "";
      const words = [move.title, move.category, ...wordsOf(clip.name), label, toward].join(" ");
      return {
        move,
        version,
        name: ` ${words}`.toLowerCase(),
        joined: wordsOf(clip.name).join(""),
        caption: ` ${clip.caption ?? ""}`.toLowerCase(),
        // Of two that fit, the plainer one: fewer words, and left before back left.
        detail: move.title.split(" ").length / 100 + toward.split(" ").length / 10,
      };
    }),
  );
  const points = (text: (typeof texts)[number], word: string) => {
    const stem = word.length > 5 ? word.replace(/(?:ing|s)$/, "") : word;
    if (starts(text.name, stem)) return 4;
    if (ALSO[stem]?.split(" ").some((other) => starts(text.name, other))) return 3;
    // Written together, as in neckbreak.
    if (stem.length > 4 && text.joined.includes(stem)) return 3;
    return starts(text.caption, stem) ? 1 : 0;
  };
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const known = words.filter((word) => texts.some((text) => points(text, word)));
  const best = new Map<Move, { move: Move; version: Version; score: number }>();
  if (known.length)
    for (const text of texts) {
      const each = known.map((word) => points(text, word));
      if (each.includes(0)) continue;
      const score = each.reduce<number>((sum, some) => sum + some, 0) - text.detail;
      if (score > (best.get(text.move)?.score ?? 0))
        best.set(text.move, { move: text.move, version: text.version, score });
    }
  return {
    found: [...best.values()].sort((a, b) => b.score - a.score),
    unknown: words.filter((word) => !known.includes(word)),
  };
}

/** Where to find each clip: its animation and version, by key and by name for a copy another pack ships. */
export function clipIndex(moves: Move[]) {
  const index = new Map<string, { move: Move; version: Version }>();
  for (const move of moves)
    for (const version of move.versions) {
      index.set(assetKey(version.clip), { move, version });
      index.set(version.clip.name.toLowerCase(), { move, version });
    }
  return (clip: { pack: string; path: string }) =>
    index.get(assetKey(clip)) ??
    index.get(clip.path.split("/").at(-1)!.split(".")[0].toLowerCase());
}

/** Others of the category this one was in that are likely wrong there too: they share its title, or two words in a row. */
export function namedLike({ key, title, category }: Move, moves: Move[]) {
  const words = title.toLowerCase().split(" ");
  const pairs = words.slice(1).map((word, i) => ` ${words[i]} ${word} `);
  return moves.filter(
    (other) =>
      other.key !== key &&
      other.category === category &&
      (other.title === title ||
        pairs.some((pair) => ` ${other.title.toLowerCase()} `.includes(pair))),
  );
}
