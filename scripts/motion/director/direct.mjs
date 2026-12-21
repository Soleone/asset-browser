import { approved } from "../adapters.ts";
import { proposeGesture } from "./gestures.mjs";

// Small, inspectable English baseline. Omit an entire conflicting note rather than
// inventing a rewrite that could accidentally reverse a qualifier or negation.
function omission({ medium, raw }, { layer, text }) {
  if (medium === "Sound") {
    const positive = raw.replace(
      /\b(?:not|without|no|never) (?:a |any |too |very )?(?:loud(?:er|ly)?|noisy|footsteps?|handling|voices?|breath|draw|equipment)\b/gi,
      "",
    );
    if (
      layer === "Persona" &&
      /\b(ambien(?:ce|t)|room tone|wind|rain|weather|ocean|thunder)\b/i.test(raw) &&
      !/\b(footsteps?|handling|voice|breath|draw|equipment)\b/i.test(positive)
    )
      return "environment-without-actor";
    if (
      /\b(loud(?:er|ly)?|noisy|deafening|thunderous|clattering)\b/i.test(positive) &&
      /\b(muted|quiet(?:ly)?|hushed|silent|soft(?:ly)?|no rattle)\b/i.test(text)
    )
      return "explicit-volume";
    if (
      /\b(dry (?:recording|sound|mix|audio|foley)|anechoic|without (?:any )?(?:room )?(?:echo|reverb|reflections)|no (?:room )?(?:echo|reverb|reflections))\b/i.test(
        raw,
      ) &&
      /\b(reflections?|echo(?:es)?|reverb(?:eration)?)\b/i.test(text)
    )
      return "explicit-acoustics";
  }
  if (
    medium === "Prop" &&
    /\b(?:entirely|exclusively|solely) (?:made )?(?:of|from)\b|\b(?:glass|wood|plastic|steel|leather|metal|stone)[ -]only\b|\bno (?:metals?|leather|plastic|wood)\b/i.test(
      raw,
    ) &&
    /\b(steel|leather|metal|alloy|polymer|wood|plastic|padded|brass|iron|rubber)\b/i.test(text)
  )
    return "material-constraint";
  if (
    medium === "Motion" &&
    /\b(?:dramatic|exaggerated|broad|big|theatrical|sweeping)\b/i.test(raw) &&
    /\b(?:restrained|economical|subtle|quiet|small)\b/i.test(text)
  )
    return "explicit-amplitude";
  return null;
}

export function direct(input) {
  const source = input.snapshot;
  const { medium, raw, override } = source;
  const omitted = [];
  const layers = [];
  for (const { layer, id, revision, name, text } of source.layers) {
    const reason =
      override !== undefined ? "final-wording-override" : omission(source, { layer, text });
    if (reason) omitted.push({ layer, id, revision, reason });
    else layers.push({ layer, id, revision, name, text });
  }
  const notes = layers.map((l) => l.text);
  const effective =
    override ??
    (!notes.length
      ? raw
      : medium === "Motion"
        ? [raw.trim().replace(/\.$/, ""), ...notes].join(", ")
        : [raw.trim(), ...notes].join("\n"));
  const snapshot = { medium, raw, layers, effective, resolver: "scoped-notes-1" };
  if (override !== undefined) snapshot.override = override;
  approved(snapshot);
  const proposal = proposeGesture({ ...input, snapshot });
  if (
    proposal.plan &&
    notes.some((note) =>
      /\b(?:walk\w*|step\w*|run(?:ning)?|jump\w*|left hand|both hands|kneel\w*)\b/i.test(note),
    )
  ) {
    return {
      snapshot,
      omitted,
      action: null,
      plan: null,
      reason: "context-may-require-different-action",
    };
  }
  return { snapshot, omitted, ...proposal };
}
