import test from "node:test";
import assert from "node:assert/strict";
import { suggest } from "./ask.mjs";
import { directorPrompt } from "./prompt.ts";
const snapshot = {
  medium: "Motion",
  raw: "Turn around.",
  layers: [
    {
      layer: "Persona",
      id: "private-id",
      revision: 8,
      name: "private-name",
      text: "Nothing left to prove",
    },
  ],
};
const input = { agent: "pi", snapshot, confirmedPrompt: directorPrompt(snapshot) };
test("only the confirmed text goes on stdin, without tools or a saved session", async () => {
  for (const agent of ["pi", "claude"]) {
    const result = await suggest({ ...input, agent }, async (command, args, text) => {
      assert.equal(command, agent);
      assert.equal(text, input.confirmedPrompt);
      assert.doesNotMatch(text, /private-|revision/);
      assert.ok(!args.join(" ").includes(snapshot.raw));
      if (agent === "pi") {
        assert.ok(args.includes("--no-tools"));
        assert.ok(args.includes("--no-session"));
        assert.ok(args.includes("--no-context-files"));
      } else {
        assert.equal(args[args.indexOf("--tools") + 1], "");
        assert.ok(args.includes("--no-session-persistence"));
      }
      return JSON.stringify({ use: ["Persona"], cue: "turning with relaxed shoulders" });
    });
    assert.deepEqual(result, {
      effective: "Turn around, turning with relaxed shoulders",
      use: ["Persona"],
    });
  }
});
test("no call for a changed brief, override, missing context or unknown CLI", async () => {
  let calls = 0;
  for (const patch of [
    { agent: "other" },
    { confirmedPrompt: "earlier" },
    { snapshot: { ...snapshot, override: "exact" } },
    { snapshot: { ...snapshot, layers: [] } },
  ])
    await assert.rejects(
      suggest({ ...input, ...patch }, () => {
        calls++;
      }),
    );
  assert.equal(calls, 0);
});
test("conflicts stay separate, bad replies and rig instructions never become suggestions", async () => {
  const ask = (reply) => suggest(input, () => JSON.stringify(reply));
  assert.deepEqual(await ask({ hold: "Check the injury" }), { hold: "Check the injury" });
  for (const reply of [
    { use: ["Project"], cue: "brass" },
    { use: [], cue: "invented" },
    { action: "beckon", use: [], cue: "" },
    { use: ["Persona"], cue: "Stop. Jump." },
  ])
    await assert.rejects(ask(reply));
});
