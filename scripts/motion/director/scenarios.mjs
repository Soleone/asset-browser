// Handwritten responses and simulated review decisions, not inference or user approval.
import { resolveDirection, samples } from "../direction.ts";
import { approved, meshInput } from "../adapters.ts";
import { briefFor, preview } from "./review.mjs";
import { mannyModel } from "../../../web/src/motion.ts";

const knife = "One sheathed utility knife, no wearer.";
const draw = "One close recording of the knife being drawn.";
const beckon = "Use your right hand to beckon someone closer twice";
const both = ["Project", "Persona"];
const scenarios = [
  {
    id: "fort-knife",
    medium: "Prop",
    raw: knife,
    cue: "Blackened steel, salt stains along the leather seam, padded sheath mouth to prevent chatter.",
  },
  {
    id: "station-knife",
    project: "station",
    medium: "Prop",
    raw: knife,
    cue: "Brushed alloy, sealed polymer sheath, padded sheath mouth to prevent chatter.",
  },
  {
    id: "recruit-knife",
    persona: "recruit",
    medium: "Prop",
    raw: knife,
    cue: "Factory-new blackened steel, salt marks on the leather sheath, bright training tag.",
  },
  {
    id: "fort-draw",
    medium: "Sound",
    raw: draw,
    cue: "A muted slide without loose rattles, short diffuse stone reflections.",
  },
  {
    id: "station-draw",
    project: "station",
    medium: "Sound",
    raw: draw,
    cue: "A muted slide without loose rattles, tight metallic reflections.",
  },
  {
    id: "recruit-draw",
    persona: "recruit",
    medium: "Sound",
    raw: draw,
    cue: "An uneven pull with an abrupt release, short diffuse stone reflections.",
  },
  {
    id: "exception",
    medium: "Sound",
    raw: "This time make the knife draw loud and rattling.",
    use: ["Project"],
    cue: "Short diffuse stone reflections.",
  },
  {
    id: "environment",
    medium: "Sound",
    raw: "Distant surf breaking on the rocks, no people.",
    use: ["Project"],
    cue: "Heard through a stone arch with short diffuse reflections.",
  },
  {
    id: "character",
    medium: "Character",
    raw: "A sentry returning from patrol.",
    cue: "Weathered face above a waxed canvas collar, practical kit with tarnished brass fasteners.",
  },
  {
    id: "point",
    medium: "Motion",
    raw: "Point ahead with the right index finger, then open your palm toward me to say stop",
    use: ["Persona"],
    cue: "keeping the shoulder turn small and the elbow bent",
    action: "point-stop",
  },
  {
    id: "beckon",
    medium: "Motion",
    raw: beckon,
    use: ["Persona"],
    cue: "keeping the shoulder turn small and the elbow bent",
    action: "beckon",
  },
  {
    id: "walking",
    medium: "Motion",
    raw: "Walk forward while beckoning twice",
    cue: "balancing against the wind with a small shoulder turn",
  },
  {
    id: "conflict",
    medium: "Motion",
    raw: beckon,
    context: "right arm stays in a sling",
    hold: "Resolve the right-arm conflict before choosing a gesture.",
  },
  { id: "final", medium: "Motion", raw: beckon, override: "Walk away instead" },
  { id: "none", medium: "Sound", raw: "  Wind through reeds  ", persona: "", project: "" },
];

export function scenariosForReview() {
  return scenarios.map(
    ({
      id,
      medium,
      raw,
      project = "fort",
      persona = "veteran",
      use = both,
      cue,
      action = null,
      override,
      context,
      hold,
    }) => {
      const library = structuredClone(samples);
      library.Project.active = project;
      library.Persona.active = persona;
      if (context) {
        const actor = library.Persona.records.find((r) => r.id === persona);
        actor.revision++;
        actor.cues.Motion = context;
      }
      const snapshot = resolveDirection(library, medium, raw, []);
      if (override !== undefined) snapshot.override = override;
      const input = { snapshot };
      if (medium === "Motion") {
        input.target = { model: mannyModel, frames: 90, fps: 30 };
        input.performance = { personaId: "veteran", revision: 1, posture: "restrained-stationary" };
      }
      const brief = briefFor(input);
      const response = !brief
        ? undefined
        : hold
          ? { request: brief.request, hold }
          : { request: brief.request, use: [...use], cue, action };
      const draft = preview(input, response);
      const projected =
        draft.status === "conflict"
          ? null
          : medium === "Prop" || medium === "Character"
            ? meshInput(draft.snapshot, "", "draw").prompt
            : approved(draft.snapshot).effective;
      return { id, input, response, draft, projected };
    },
  );
}

if (import.meta.main)
  console.log(
    JSON.stringify(
      scenariosForReview().map(({ id, input, draft, projected }) => ({
        id,
        medium: input.snapshot.medium,
        raw: input.snapshot.raw,
        baseline: input.snapshot.override ?? input.snapshot.effective,
        handwritten: projected,
        omitted: draft.omitted,
        action: draft.action,
        hold: draft.hold,
      })),
      null,
      2,
    ),
  );
