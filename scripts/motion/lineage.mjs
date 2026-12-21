import { steps } from "../../src/drafts.js";

// Offline experiment: follow the saved finish, not today's picks or the editable form.
export function imageHistory(draft, finishId) {
  let id = finishId;
  for (const step of steps.toReversed()) {
    if (!id) return null;
    const matches = draft.takes[step].filter((take) => take.id === id);
    if (matches.length !== 1) return null;
    const [take] = matches;
    if (step !== "image") {
      id = take.from;
      continue;
    }
    if (draft.skinOf || take.model === "supplied") return null;
    const record = take.history;
    if (
      !record ||
      record.image !== id ||
      typeof record.style !== "string" ||
      !record.style.trim() ||
      typeof record.direction?.raw !== "string" ||
      !record.direction.raw.trim() ||
      typeof take.prompt !== "string" ||
      record.direction.effective !== take.prompt ||
      record.direction?.medium !== (draft.kind === "prop" ? "Prop" : "Character")
    )
      return null;
    return structuredClone(record);
  }
  return null;
}
