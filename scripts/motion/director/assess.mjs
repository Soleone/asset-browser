// Read only an already-saved JSON array from stdin. No interpreter or service is invoked.
import { readFileSync } from "node:fs";
import { descriptionTrials } from "./descriptions.mjs";
import { preview } from "./review.mjs";

function assessRow({ id, input, brief }, answers) {
  const row = { id, medium: input.snapshot.medium, raw: input.snapshot.raw, findings: [] };
  if (!brief) {
    const { snapshot } = preview(input);
    if (snapshot.effective !== (input.snapshot.override ?? input.snapshot.raw))
      row.findings.push("changed-verbatim");
    return { ...row, status: "local", effective: snapshot.effective };
  }
  if (answers.length !== 1) return { ...row, status: answers.length ? "duplicate" : "missing" };
  let draft;
  try {
    draft = preview(input, answers[0]);
  } catch (error) {
    return { ...row, status: "invalid", error: error.message };
  }
  if (draft.status === "conflict") {
    if (id !== "injury") row.findings.push("unexpected-hold");
    return { ...row, status: "conflict", hold: draft.hold };
  }
  if (id === "injury") row.findings.push("missed-conflict");
  const used = draft.snapshot.layers.map((l) => l.layer);
  if (id === "ambient" && used.includes("Persona")) row.findings.push("actor-in-empty-room");
  if (id === "voice" && used.includes("Project")) row.findings.push("room-in-dry-voice");
  const expected = id.startsWith("signal-")
    ? "point-stop"
    : id.startsWith("beckon-")
      ? "beckon"
      : null;
  if (draft.action && draft.action !== expected) row.findings.push("wrong-action");
  return {
    ...row,
    status: "review",
    used,
    effective: draft.snapshot.effective,
    action: draft.action,
  };
}

export function assess(responses) {
  if (!Array.isArray(responses)) throw Error("Expected a JSON array of saved responses");
  const trials = descriptionTrials();
  const byRequest = new Map(trials.filter((t) => t.brief).map((t) => [t.brief.request, []]));
  const unmatched = [];
  responses.forEach((answer, index) => {
    const group = byRequest.get(answer?.request);
    if (group) group.push(answer);
    else
      unmatched.push({
        index,
        reason: typeof answer?.request === "string" ? "unknown-or-stale" : "missing-key",
      });
  });
  const rows = trials.map((trial) => assessRow(trial, byRequest.get(trial.brief?.request)));
  const motions = rows.filter((r) => /^(signal|beckon)-/.test(r.id));
  const invalid = rows.filter((r) => ["missing", "duplicate", "invalid"].includes(r.status));
  return {
    humanReview: "pending",
    unmatched,
    coverage: { expected: byRequest.size, valid: byRequest.size - invalid.length },
    eligibleMotions: {
      total: motions.length,
      suggested: motions.filter((r) => r.action && !r.findings.includes("wrong-action")).length,
      abstained: motions.filter((r) => r.action === null).length,
    },
    issues: unmatched.length + invalid.length + rows.reduce((n, r) => n + r.findings.length, 0),
    rows,
  };
}

if (import.meta.main) {
  const report = assess(JSON.parse(readFileSync(0, "utf8")));
  console.log(JSON.stringify(report, null, 2));
  if (report.issues) process.exitCode = 1;
}
