// Offline contract exercise. No network, generator, project access or execution token.
import { createHash } from "node:crypto";
import { mannyModel } from "../../../web/src/motion.ts";
import { approved } from "../adapters.ts";
import { authoredGesture } from "./gestures.mjs";

const fingerprint = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const resolver = "reviewed-notes-1";

// The editor and target are local inputs. Only project/persona cues for this medium
// belong in an interpretation request, not collection IDs, paths or rig information.
export function briefFor({ snapshot, target, performance }) {
  const { medium, raw, layers, override } = snapshot;
  if (
    !["Motion", "Sound", "Prop", "Character"].includes(medium) ||
    typeof raw !== "string" ||
    !raw.trim() ||
    !Array.isArray(layers) ||
    (override !== undefined && typeof override !== "string")
  )
    throw Error("Invalid request");
  if (override !== undefined || !layers.length) return null;
  if (new Set(layers.map((l) => l.layer)).size !== layers.length)
    throw Error("Duplicate context role");
  const local = layers.map(({ layer, id, revision, text }) => {
    if (
      !["Project", "Persona"].includes(layer) ||
      typeof id !== "string" ||
      !id.trim() ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      typeof text !== "string" ||
      !text.trim()
    )
      throw Error("Invalid context revision");
    return { layer, id, revision, text };
  });
  return {
    request: fingerprint({
      resolver,
      medium,
      raw,
      local,
      target: target && orderedFields(target, ["model", "frames", "fps"], "target"),
      performance:
        performance &&
        orderedFields(performance, ["personaId", "revision", "posture"], "performance"),
    }),
    medium,
    raw,
    notes: local.map(({ layer, text }) => ({ layer, text })),
    actions: medium === "Motion" ? ["point-stop", "beckon"] : [],
  };
}

// JSON stores may reorder object properties. Keep the original contract order in the fingerprint.
function orderedFields(value, keys, label) {
  exactFields(value, keys, label);
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}

function exactFields(value, keys, label = "proposal") {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(value, k))
  )
    throw Error(`Unexpected ${label} fields`);
}

/** A suggestion can select notes and describe the result, never provide bone data.
 * The original subject stays verbatim. The reviewer must judge semantic conflicts. */
export function preview(input, response) {
  const brief = briefFor(input);
  const { medium, raw, override } = input.snapshot;
  if (!brief) {
    if (response !== undefined) throw Error("No interpretation requested");
    const snapshot = { medium, raw, layers: [], effective: override ?? raw, resolver };
    if (override !== undefined) snapshot.override = override;
    approved(snapshot);
    return { snapshot, action: null, status: "verbatim" };
  }
  const held = response != null && Object.hasOwn(response, "hold");
  exactFields(response, held ? ["request", "hold"] : ["request", "use", "cue", "action"]);
  if (response.request !== brief.request) throw Error("Stale interpretation");
  if (held) {
    const { hold } = response;
    if (
      typeof hold !== "string" ||
      !hold.trim() ||
      hold.length > 500 ||
      /[\u0000-\u001f]/.test(hold)
    )
      throw Error("Invalid conflict explanation");
    // No snapshot: an unresolved conflict must not look like valid text-only direction.
    return { status: "conflict", hold };
  }
  const { use, cue, action } = response;
  if (
    !Array.isArray(use) ||
    new Set(use).size !== use.length ||
    use.some((role) => !brief.notes.some((n) => n.layer === role))
  )
    throw Error("Unselected context role");
  if (
    typeof cue !== "string" ||
    cue !== cue.trim() ||
    /[\u0000-\u001f]/.test(cue) ||
    Boolean(use.length) !== Boolean(cue)
  )
    throw Error("Invalid derived cue");
  if (action !== null && !brief.actions.includes(action)) throw Error("Unsupported action");
  const layers = input.snapshot.layers
    .filter((l) => use.includes(l.layer))
    .map(({ layer, id, revision, name, text }) => ({ layer, id, revision, name, text }));
  const effective = !cue
    ? raw
    : medium === "Motion"
      ? `${raw.trim().replace(/\.$/, "")}, ${cue}`
      : `${raw}\n${cue}`;
  const snapshot = { medium, raw, layers, effective, resolver };
  approved(snapshot);
  const omitted = brief.notes.map((n) => n.layer).filter((role) => !use.includes(role));
  // The suggestion chooses an existing action. Free text does not edit the recipe.
  const recipe =
    action && supported(input.target) ? authoredGesture(action, snapshot, input.performance) : null;
  const revision = fingerprint({ request: brief.request, snapshot, action, recipe });
  const draft = { snapshot, omitted, action, revision, status: "needs-review" };
  if (action)
    draft.comparison = recipe
      ? {
          assumptions: recipe.assumptions,
          posture: recipe.posture,
          fixedDirection: recipe.plan.direction,
          textOnlyCue: cue,
        }
      : { unavailable: "Unsupported target or timing" };
  return draft;
}

function supported(target) {
  return target?.model === mannyModel && target.frames === 90 && target.fps === 30;
}

// A content fingerprint prevents accidental stale replay, not impersonation. This
// pure comparison must never serve as authentication or an approval endpoint.
export function inspectRecipe(input, response, review) {
  const draft = preview(input, response);
  if (!draft.action || !draft.revision || draft.revision !== review?.revision)
    throw Error("Review this exact direction first");
  const keys = ["revision", "action", "stationary", "side", "target", "posture"];
  if (draft.action === "beckon") keys.push("curls");
  exactFields(review, keys, "review");
  if (
    review.action !== draft.action ||
    review.stationary !== true ||
    review.side !== "right" ||
    review.target !== "ahead" ||
    (draft.action === "beckon" && review.curls !== 2)
  )
    throw Error("Incompatible action assumptions");
  if (!supported(input.target)) throw Error("Unsupported target or timing");
  const result = authoredGesture(draft.action, draft.snapshot, input.performance);
  if (review.posture !== result.posture) throw Error("Review posture separately");
  return result;
}
