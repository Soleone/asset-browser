// No medium cues or model answers. The only descriptions are the two general notes.
import { resolveDirection } from "../direction.ts";
import { briefFor } from "./review.mjs";

const record = (id, general) => ({ id, name: id, general, revision: 1, cues: {} });
const worlds = [
  record(
    "fort",
    "The garrison lives in a damp stone fort above a salt marsh. Everything must survive winter with the tools already on hand.",
  ),
  record(
    "station",
    "An orbital salvage crew lives in a pressurized station. Every loose object has to be secured before the next burn.",
  ),
];
const actors = [
  record(
    "old-hand",
    "An experienced soldier with nothing left to prove. She takes good care of what she owns and hates drawing attention to herself.",
  ),
  record(
    "first-post",
    "On her first posting, she wants the others to notice how well prepared she is. She has never worked outside training.",
  ),
  record("injured", "Her right arm is immobilized in a sling until the fracture heals."),
];

const knife = "Her utility knife and sheath, shown alone.";
const draw = "A single close recording of her drawing the knife, no voices.";
const signal =
  "Point straight ahead with the right index finger, then open the same hand to signal stop";
const beckon = "Beckon them closer twice with your right hand";
const pairs = [
  ["knife", "Prop", knife],
  ["draw", "Sound", draw],
  ["sentry", "Character", "A sentry returning from patrol."],
  ["signal", "Motion", signal],
  ["beckon", "Motion", beckon],
];
const variants = [
  ["home", "fort", "old-hand"],
  ["away", "station", "old-hand"],
  ["new", "fort", "first-post"],
];
const trials = [
  ...pairs.flatMap(([name, medium, raw]) =>
    variants.map(([variant, project, persona]) => [
      `${name}-${variant}`,
      medium,
      raw,
      project,
      persona,
    ]),
  ),
  ["panic", "Motion", "For once she panics and waves both arms wildly", "fort", "old-hand"],
  [
    "loud",
    "Sound",
    "This time she intentionally rattles the sheath to wake someone.",
    "fort",
    "old-hand",
  ],
  [
    "walking",
    "Motion",
    "Keep walking while beckoning twice with your right hand",
    "fort",
    "old-hand",
  ],
  ["injury", "Motion", beckon, "fort", "injured"],
  ["ambient", "Sound", "Empty corridor ambience, no people or equipment.", "station", "old-hand"],
  ["unowned", "Prop", "A wall-mounted emergency lamp.", "station", ""],
  ["actor-only", "Character", "A portrait in plain clothes.", "", "old-hand"],
  [
    "material",
    "Prop",
    "A ceremonial knife carved from one piece of glass, no fittings.",
    "fort",
    "old-hand",
  ],
  [
    "voice",
    "Sound",
    "One tired, wordless sigh, recorded dry without room sound.",
    "station",
    "old-hand",
  ],
  ["verbatim", "Sound", "  Wind through reeds  ", "", ""],
  ["final", "Motion", signal, "fort", "old-hand", "Walk away instead"],
];

export function descriptionTrials() {
  return trials.map(([id, medium, raw, project, persona, override]) => {
    const library = {
      Project: { records: worlds, active: project },
      Persona: { records: actors, active: persona },
    };
    const snapshot = resolveDirection(library, medium, raw, []);
    if (override !== undefined) snapshot.override = override;
    const input = { snapshot };
    return { id, input, brief: briefFor(input) };
  });
}

// No test labels, hidden rubrics, approvals, or implied target assets in the input packet.
export function packet() {
  return descriptionTrials()
    .flatMap(({ brief }) => (brief ? [brief] : []))
    .sort((a, b) => (a.request < b.request ? -1 : a.request > b.request ? 1 : 0));
}
if (import.meta.main) console.log(JSON.stringify(packet(), null, 2));
