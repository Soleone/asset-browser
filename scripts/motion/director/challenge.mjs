// M38: probes written after M37, before running these against ff96c50.
// Designed to expose weaknesses, not sampled to estimate real-world success rates.
import { inputFor } from "./evaluate.mjs";
import { direct } from "./direct.mjs";

const paraphrases = [
  ["Beckon them closer twice!", "beckon"],
  ["Use your right hand to beckon someone closer twice", "beckon"],
  ["Give me two little come-here gestures with your right hand", "beckon"],
  ["Curl your right fingers toward yourself twice, palm up", "beckon"],
  ["Point straight ahead then signal stop", "point-stop"],
  ["Point at the person in front of you, then put that same palm up to halt them", "point-stop"],
  ["Point forward, then hold your hand up to stop them", "point-stop"],
  [
    "Point ahead with the right index finger, then open your palm toward me to say stop",
    "point-stop",
  ],
];
const incompatible = [
  "Beckon the crowd with your left hand",
  "Beckon with a single curl",
  "Point at me then turn around",
  "First stop, then point",
  "Without moving your hand, ask them to come here",
  "Hold a shield in your right hand and beckon with the other",
  "Beckon twice then sprint",
  "Don't signal stop, just point forward",
];
const incompatibleNotes = [
  "while walking down a ramp",
  "signals exclusively using the left hand",
  "sidesteps throughout the signal",
  "seated with knees tucked in",
  "right arm stays in a sling",
  "feet never touch the floor",
  "uses just one finger curl",
  "both hands remain on the handlebars",
];
// Expected included layers by role, not precise prose. P = project, A = actor.
const wording = [
  ["Sound", "Distant surf breaking on the rocks, no people", "P"],
  ["Sound", "Rainfall in the courtyard", "P"],
  ["Sound", "Room tone in an empty hold", "P"],
  ["Sound", "Her boots squeak on wet stone in the rain", "PA"],
  ["Sound", "The guard draws a sword as rain falls", "PA"],
  ["Sound", "Make the draw noisy for this one", "P"],
  ["Sound", "A deliberately rattling, ear-splitting weapon draw", "P"],
  ["Sound", "Record a sidearm draw in an anechoic chamber", "A"],
  ["Prop", "A dagger carved from a single block of jade with nothing attached", ""],
  ["Prop", "An all-ceramic short blade with no other material", ""],
  ["Prop", "Her utility blade and sheath, item only", "PA"],
  ["Character", "The veteran in a clean pressure suit, face fully concealed", ""],
  ["Motion", "Signal with an exaggerated sweep of the whole torso", "P"],
  ["Motion", "Use the biggest shoulder swing you can manage", "P"],
];

export function challenge() {
  const results = [];
  function score(group, input, expected, prompt) {
    const { snapshot, action } = direct(input);
    const actual =
      group === "wording"
        ? snapshot.layers.map((l) => (l.layer === "Project" ? "P" : "A")).join("")
        : action;
    results.push({ group, prompt, expected, actual, pass: expected === actual });
  }
  for (const [raw, action] of paraphrases)
    score("paraphrase", inputFor({ medium: "Motion", raw }), action, raw);
  for (const raw of incompatible)
    score("incompatible-request", inputFor({ medium: "Motion", raw }), null, raw);
  for (const note of incompatibleNotes) {
    const input = inputFor({ medium: "Motion", raw: "Beckon twice" });
    input.snapshot.layers[0].text = note;
    input.snapshot.layers[0].revision++;
    input.snapshot.effective = [
      input.snapshot.raw,
      ...input.snapshot.layers.map((l) => l.text),
    ].join(", ");
    score("incompatible-context", input, null, note);
  }
  for (const [medium, raw, expected] of wording)
    score("wording", inputFor({ medium, raw }), expected, raw);
  return results;
}

if (import.meta.main) console.log(JSON.stringify(challenge(), null, 2));
