// Authored keyframes: sample, hand shape, shoulder-relative reach and drop.
// Do not stretch these timings or mirror the wrist path without a separate motion trial.
const recipes = {
  "point-stop": {
    direction:
      "Point out the person straight ahead with your right index finger, like you are speaking to someone nearby. Keep a bend in the elbow. Without a second thrust, draw the same hand slightly back and open it upright toward them to say stop. Let it settle without locking the arm.",
    beats: [
      [0, "source", 0.8, 0.13],
      [20, "point", 0.83, 0.13],
      [36, "point", 0.8, 0.14],
      [53, "stop", 0.68, 0.06],
      [79, "stop", 0.65, 0.09],
      [89, "stop", 0.63, 0.12],
    ],
  },
  beckon: {
    direction:
      "Beckon someone closer. Offer the right palm upward, draw the fingers toward yourself twice with a small wrist lift, then soften the hand. No step.",
    beats: [
      [0, "source", 0.7, 0.3],
      [20, "offer", 0.72, 0.33],
      [25, "offer", 0.73, 0.33],
      [36, "draw", 0.62, 0.23],
      [46, "offer", 0.72, 0.32],
      [57, "draw", 0.62, 0.23],
      [69, "offer", 0.7, 0.33],
      [89, "offer", 0.64, 0.41],
    ],
  },
};

// Match the whole request. A keyword found in scenery, a negation or a longer sequence
// must not silently replace the body performance with a stationary recipe.
function recognize(raw) {
  const text = raw
    .trim()
    .toLowerCase()
    .replace(/[ \t]+/g, " ")
    .replace(/[.!]$/, "");
  if (
    /^beckon(?: someone| them)?(?: closer| over)?(?: twice)?(?: with (?:the |your )?right hand)?$/.test(
      text,
    )
  )
    return "beckon";
  if (
    /^point(?:ing)? (?:forward|straight ahead)(?: with (?:the |your )?right hand)?,? (?:and then|then|and) (?:signal(?:ing)? stop|rais(?:e|ing) a hand, showing a flat hand, suggesting stop)$/.test(
      text,
    )
  )
    return "point-stop";
  return null;
}

function textOnly(reason) {
  return { action: null, plan: null, reason };
}

/** Offline proposal only. A rig label is not proof of asset identity or permission to run. */
export function proposeGesture({ snapshot, rig, frames, fps, performance }) {
  if (snapshot.medium !== "Motion") return textOnly("not-motion");
  if (snapshot.override !== undefined) return textOnly("final-wording-override");
  if (rig !== "full-manny" || frames !== 90 || fps !== 30)
    return textOnly("unsupported-target-or-timing");
  const action = recognize(snapshot.raw);
  if (!action) return textOnly("outside-reviewed-vocabulary");
  return authoredGesture(action, snapshot, performance);
}

// Intent may also come from a separately reviewed offline proposal, never from arbitrary keys.
export function authoredGesture(action, snapshot, performance) {
  if (!Object.hasOwn(recipes, action) || typeof action !== "string") throw Error("Unknown gesture");
  const { direction, beats } = recipes[action];
  const persona = snapshot.layers.find((l) => l.layer === "Persona");
  const restrained =
    persona &&
    performance?.posture === "restrained-stationary" &&
    performance.personaId === persona.id &&
    performance.revision === persona.revision;
  return {
    action,
    assumptions: {
      side: "right",
      stationary: true,
      target: "ahead",
      ...(action === "beckon" && { curls: 2 }),
    },
    posture: restrained ? "restrained-stationary" : "source",
    plan: {
      direction,
      target: [0, -1, 0],
      keys: beats.map(([key]) => key),
      primary: { side: "r", poses: beats.map(([, pose]) => pose) },
      wrist: beats.map(([, , reach, drop]) => [reach, drop]),
      ...(restrained && { quietTurn: 0.75, stanceWidth: 0.36 }),
    },
  };
}
