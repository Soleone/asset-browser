import { resolveDirection, samples } from "../direction.ts";
import { approved } from "../adapters.ts";
import { cases } from "./cases.mjs";

export function inputFor({
  project = "fort",
  medium,
  raw,
  exclude = [],
  override,
  rig = "full-manny",
  frames = 90,
  fps = 30,
}) {
  const library = structuredClone(samples);
  library.Project.active = project;
  const snapshot = resolveDirection(library, medium, raw, exclude);
  if (override !== undefined) snapshot.override = override;
  // A benchmark binding supplied by the test operator, never inferred from a display name.
  const performance = snapshot.layers.some(
    (l) => l.layer === "Persona" && l.id === "veteran" && l.revision === 1,
  )
    ? { personaId: "veteran", revision: 1, posture: "restrained-stationary" }
    : undefined;
  return { snapshot, rig, frames, fps, performance };
}

export function baseline({ snapshot }) {
  return { snapshot, action: null, plan: null };
}

export function evaluate(direct) {
  return cases.map((example) => {
    const input = inputFor(example);
    const before = structuredClone(input);
    const { snapshot, action, plan } = direct(input);
    const { effective } = approved(snapshot);
    const failures = [];
    if (JSON.stringify(before) !== JSON.stringify(input)) failures.push("mutated input");
    if (snapshot.raw !== example.raw || snapshot.medium !== example.medium)
      failures.push("changed request");
    if (example.exact !== undefined && effective !== example.exact) failures.push("not verbatim");
    if (example.override === undefined && !effective.includes(example.raw))
      failures.push("lost subject");
    for (const text of example.keep ?? [])
      if (!effective.toLowerCase().includes(text.toLowerCase())) failures.push(`lost ${text}`);
    for (const text of example.omit ?? [])
      if (effective.toLowerCase().includes(text.toLowerCase())) failures.push(`included ${text}`);
    if (example.action) {
      if (action !== example.action || !plan) failures.push("missing requested plan");
      else if (
        example.profile
          ? plan.quietTurn !== 0.75 || plan.stanceWidth !== 0.36
          : "quietTurn" in plan || "stanceWidth" in plan
      )
        failures.push("wrong posture");
    } else if (action || plan) failures.push("unexpected controls");
    return { id: example.id, medium: example.medium, effective, action, failures };
  });
}

if (import.meta.main) console.log(JSON.stringify(evaluate(baseline), null, 2));
